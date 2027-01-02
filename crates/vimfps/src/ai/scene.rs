//! The match as a picture: from an eye on the field, as wide as one likes, or
//! from above. The shapes and colours are those of the browser's plain look
//! (web/js/render.js). Near by, what is in sight is marked and named as orders
//! name it (#7, B3, T2). How near that is the host says: farther off a picture
//! only shows what there is, and finding it is up to whoever looks.

use super::canvas::{Across, Corner, Depth, Haze, Image, Raster, Rgb, hex, mix, width};
use super::field::{Field, bearing_of, heading, point};
use std::cell::OnceCell;
use std::f32::consts::{FRAC_PI_2, FRAC_PI_4, PI, TAU};
use vimfps_core::ClientId;
use vimfps_core::map::{BoxKind, Map, PickupKind};
use vimfps_core::math::{Aabb, Vec3, wrap_angle};
use vimfps_core::protocol::{PickupState, RingState, TankState};
use vimfps_core::sim::GRAVITY;
use vimfps_core::weapons::Gun;

// The plain look.
const SKY: Rgb = hex(0x8ec5f5);
const HAZE: Haze = Haze {
    colour: SKY,
    from: 70.0,
    to: 230.0,
};
const LOW: u32 = 0x5e9b3e;
const MID: u32 = 0x7fb24f;
const HIGH: u32 = 0xb6b27a;
const OUTER: u32 = 0x5f9a40;
const LEAVES: u32 = 0x2f7a35;
const TANK: u32 = 0x5b6b3a;
const DARK: u32 = 0x2c3122;
const KRAFT: u32 = 0xc4a77b;
const SKIN: u32 = 0xf0c9a0;
const TRACER: Rgb = hex(0xfff2a8);
const WHITE: Rgb = hex(0xffffff);
const RED: Rgb = hex(0xff3030);
const ORANGE: Rgb = hex(0xffb030);

fn colour(kind: BoxKind) -> u32 {
    match kind {
        BoxKind::Wall => 0xd9d0b8,
        BoxKind::Roof => 0x9a5a3a,
        BoxKind::Rock => 0x8b8d90,
        BoxKind::Cover => 0xb9a774,
        BoxKind::Crate => 0x9c7240,
        BoxKind::Trunk => 0x6b4a2b,
        BoxKind::Fence => 0x6f7a80,
    }
}

/// Nearer than this nothing is seen (m).
const NEAR: f32 = 0.06;

// ------------------------------------------------------------ light

/// A colour as light: what comes of it in the sun adds up only there.
type Light = [f32; 3];

fn light(c: u32) -> Light {
    hex(c).map(|v| {
        let v = v / 255.0;
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    })
}

fn shown(l: Light) -> Rgb {
    // (Asked for every point of a map: worked out once, finely enough.)
    static STEPS: std::sync::OnceLock<Vec<f32>> = std::sync::OnceLock::new();
    const N: usize = 4096;
    let steps = STEPS.get_or_init(|| {
        let on_screen = |v: f32| {
            if v <= 0.003_130_8 {
                v * 12.92
            } else {
                1.055 * v.powf(1.0 / 2.4) - 0.055
            }
        };
        (0..=N)
            .map(|i| 255.0 * on_screen(i as f32 / N as f32))
            .collect()
    });
    l.map(|v| steps[((v * N as f32 + 0.5) as usize).min(N)])
}

/// How a surface facing `n` looks: light from the sky, off the ground, and
/// from the sun.
fn lit(c: Light, n: Vec3) -> Rgb {
    let up = n.y * 0.5 + 0.5;
    let sun = n.dot(Vec3::new(60.0, 100.0, 30.0).normalize()).max(0.0) * 1.6;
    let (sky, ground) = (light(0xdff0ff), light(0x6b8a4a));
    shown(std::array::from_fn(|i| {
        c[i] * ((ground[i] + (sky[i] - ground[i]) * up) * 1.6 + sun) / PI
    }))
}

/// Everybody has a colour of their own.
fn own_colour(id: ClientId) -> Light {
    const HUES: [f32; 10] = [0.0, 0.58, 0.12, 0.33, 0.8, 0.5, 0.05, 0.68, 0.22, 0.9];
    let h = HUES[id as usize % 10] * 6.0;
    let c = 0.65;
    let x = c * (1.0 - (h % 2.0 - 1.0).abs());
    let (r, g, b) = match h as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    [r, g, b].map(|v| v + 0.5 - c / 2.0)
}

// ------------------------------------------------------------ the field

/// A triangle that stays where it is, its light worked out once.
struct Face {
    p: [Vec3; 3],
    n: Vec3,
    c: [[u8; 3]; 3],
}

/// What stands on one part of the field.
struct Tile {
    room: Aabb,
    faces: Vec<Face>,
}

/// The field, ready to be drawn.
pub struct Model {
    tiles: Vec<Tile>,
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    Vec3::new(
        a.y * b.z - a.z * b.y,
        a.z * b.x - a.x * b.z,
        a.x * b.y - a.y * b.x,
    )
}

/// The six sides of a box: its corners, going round so that it is seen from
/// outside, and which way it faces.
fn sides(lo: Vec3, hi: Vec3) -> [([Vec3; 4], Vec3); 6] {
    let v = |x: bool, y: bool, z: bool| {
        Vec3::new(
            if x { hi.x } else { lo.x },
            if y { hi.y } else { lo.y },
            if z { hi.z } else { lo.z },
        )
    };
    let (o, i) = (false, true);
    [
        (
            [v(o, i, o), v(o, i, i), v(i, i, i), v(i, i, o)],
            Vec3::new(0.0, 1.0, 0.0),
        ),
        (
            [v(o, o, o), v(i, o, o), v(i, o, i), v(o, o, i)],
            Vec3::new(0.0, -1.0, 0.0),
        ),
        (
            [v(i, o, o), v(i, i, o), v(i, i, i), v(i, o, i)],
            Vec3::new(1.0, 0.0, 0.0),
        ),
        (
            [v(o, o, o), v(o, o, i), v(o, i, i), v(o, i, o)],
            Vec3::new(-1.0, 0.0, 0.0),
        ),
        (
            [v(o, o, i), v(i, o, i), v(i, i, i), v(o, i, i)],
            Vec3::new(0.0, 0.0, 1.0),
        ),
        (
            [v(o, o, o), v(o, i, o), v(i, i, o), v(i, o, o)],
            Vec3::new(0.0, 0.0, -1.0),
        ),
    ]
}

/// The colour of the ground by its height (before the light).
fn ground(y: f32) -> Light {
    let t = (y / 9.0).clamp(0.0, 1.0) * 2.0;
    if t < 1.0 {
        mix(light(LOW), light(MID), t)
    } else {
        mix(light(MID), light(HIGH), t - 1.0)
    }
}

impl Model {
    pub fn new(map: &Map) -> Model {
        const TILE: f32 = 50.0;
        let n = (map.half * 2.0 / TILE).ceil().max(1.0) as usize;
        let mut tiles: Vec<Vec<Face>> = (0..n * n + 1).map(|_| Vec::new()).collect();
        let tile = |x: f32, z: f32| {
            let k = |v: f32| (((v + map.half) / TILE).max(0.0) as usize).min(n - 1);
            k(z) * n + k(x)
        };
        let face = |p: [Vec3; 3], n: Vec3, c: [Rgb; 3]| Face {
            p,
            n,
            c: c.map(|c| c.map(|v| v as u8)),
        };

        // The ground: a corner for every height known, every other one a
        // little darker.
        let g = map.grid;
        if g >= 2 && map.heights.len() >= g * g {
            let h = |i: usize, j: usize| map.heights[j.min(g - 1) * g + i.min(g - 1)];
            let at = |i: usize, j: usize| {
                let on = |k: usize| k as f32 * map.cell - map.half;
                Vec3::new(on(i), h(i, j), on(j))
            };
            let hue = |i: usize, j: usize| {
                let across = h(i + 1, j) - h(i.saturating_sub(1), j);
                let down = h(i, j + 1) - h(i, j.saturating_sub(1));
                let up = Vec3::new(-across, map.cell * 2.0, -down).normalize();
                let dim = if (i + j) % 2 == 1 { 1.0 } else { 0.95 };
                lit(ground(h(i, j)).map(|v| v * dim), up)
            };
            for j in 0..g - 1 {
                for i in 0..g - 1 {
                    let (a, b, c, d) = ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j));
                    for t in [[a, b, d], [b, c, d]] {
                        let p = t.map(|(i, j)| at(i, j));
                        let n = cross(p[1] - p[0], p[2] - p[0]).normalize();
                        let c = t.map(|(i, j)| hue(i, j));
                        tiles[tile(p[0].x, p[0].z)].push(face(p, n, c));
                    }
                }
            }
        }

        for s in &map.solids {
            let (lo, mut hi) = (s.aabb.min, s.aabb.max);
            let (cx, cz) = ((lo.x + hi.x) / 2.0, (lo.z + hi.z) / 2.0);
            if s.kind == BoxKind::Trunk
                && let Some(t) = map
                    .trees
                    .iter()
                    .find(|t| (t[0] - cx).abs() < 0.01 && (t[1] - cz).abs() < 0.01)
            {
                // It ends inside its crown.
                hi.y =
                    hi.y.min(t[3] + 5.0 - 5.0 * 0.45 / (t[2] * (PI / 7.0).cos()));
            }
            // (The long ones around the field are in a part of their own.)
            let long = hi.x - lo.x > TILE || hi.z - lo.z > TILE;
            let into = if long { n * n } else { tile(cx, cz) };
            let hangs = lo.y > map.height(cx, cz) + 0.3;
            let c = light(colour(s.kind));
            for (q, n) in sides(lo, hi) {
                if n.y < 0.0 && !hangs {
                    continue;
                }
                let c = [lit(c, n); 3];
                tiles[into].push(face([q[0], q[1], q[2]], n, c));
                tiles[into].push(face([q[0], q[2], q[3]], n, c));
            }
        }

        // The crowns of the trees: cones of seven sides.
        for t in &map.trees {
            let [x, z, r, base] = *t;
            let into = tile(x, z);
            let green = light(LEAVES);
            let rim = |k: usize| {
                let a = k as f32 / 7.0 * TAU;
                Vec3::new(x + a.sin() * r, base, z + a.cos() * r)
            };
            let out = |k: f32| {
                let a = k / 7.0 * TAU;
                Vec3::new(a.sin() / r, 0.2, a.cos() / r).normalize()
            };
            let (tip, middle) = (Vec3::new(x, base + 5.0, z), Vec3::new(x, base, z));
            let down = Vec3::new(0.0, -1.0, 0.0);
            for k in 0..7 {
                let p = [rim(k), rim(k + 1), tip];
                let n = cross(p[1] - p[0], p[2] - p[0]).normalize();
                let k = k as f32;
                let c = [k, k + 1.0, k + 0.5].map(|k| lit(green, out(k)));
                tiles[into].push(face(p, n, c));
                tiles[into].push(face([p[1], p[0], middle], down, [lit(green, down); 3]));
            }
        }

        // Beyond the fence.
        let (h, far) = (map.half, map.half + 200.0);
        let up = Vec3::new(0.0, 1.0, 0.0);
        for (x0, z0, x1, z1) in [
            (-far, -far, far, -h),
            (-far, h, far, far),
            (-far, -h, -h, h),
            (h, -h, far, h),
        ] {
            let at = |x, z| Vec3::new(x, -0.05, z);
            let c = [lit(light(OUTER), up); 3];
            let q = [at(x0, z0), at(x0, z1), at(x1, z1), at(x1, z0)];
            tiles[n * n].push(face([q[0], q[1], q[2]], up, c));
            tiles[n * n].push(face([q[0], q[2], q[3]], up, c));
        }

        let tiles = tiles
            .into_iter()
            .filter(|f| !f.is_empty())
            .map(|faces| {
                let mut lo = faces[0].p[0];
                let mut hi = lo;
                for p in faces.iter().flat_map(|f| f.p) {
                    lo = Vec3::new(lo.x.min(p.x), lo.y.min(p.y), lo.z.min(p.z));
                    hi = Vec3::new(hi.x.max(p.x), hi.y.max(p.y), hi.z.max(p.z));
                }
                Tile {
                    room: Aabb::new(lo, hi),
                    faces,
                }
            })
            .collect();
        Model { tiles }
    }
}

// ------------------------------------------------------------ a moment

/// Someone on the field.
#[derive(Debug, Clone)]
pub struct Figure {
    pub id: ClientId,
    pub at: Vec3,
    pub yaw: f32,
    pub pitch: f32,
    pub sneak: bool,
    pub ads: bool,
    pub gun: Option<Gun>,
    pub tank: Option<u32>,
    pub hp: Option<f32>,
    pub seen: bool,
    /// In sight, and near enough to be marked: a mark and a name go over them.
    pub known: bool,
}

/// What is written at the edge of a picture.
#[derive(Debug, Clone, Default)]
pub struct Status {
    pub hp: f32,
    pub gun: String,
    pub score: String,
}

/// A shot on its way.
#[derive(Debug, Clone, Copy)]
pub struct Streak {
    pub at: f64,
    pub by: ClientId,
    pub from: Vec3,
    pub to: Vec3,
    pub vel: Vec3,
    /// A tank's.
    pub shell: bool,
}

/// As much of a bullet's way is seen at a time (s).
const STREAK: f32 = 0.015;

impl Streak {
    /// How long it takes to where it lands (s).
    fn flight(&self) -> f32 {
        let d = self.to - self.from;
        let t = if self.vel.length_xz() > 1.0 {
            d.length_xz() / self.vel.length_xz()
        } else {
            d.length() / self.vel.length().max(1.0)
        };
        t.max(0.03)
    }

    pub fn flying(&self, now: f64) -> bool {
        now - self.at < self.flight() as f64
    }

    /// Where it is so long after the shot.
    fn after(&self, t: f32) -> Vec3 {
        let t = t.clamp(0.0, self.flight());
        self.from + self.vel * t + Vec3::new(0.0, -0.5 * GRAVITY * t * t, 0.0)
    }
}

/// All there is to draw at one moment.
#[derive(Debug, Clone)]
pub struct Moment {
    pub now: f64,
    /// Seconds left in the match.
    pub left: f32,
    /// The eye, where it looks, and how much nearer the sights bring things.
    pub eye: Vec3,
    pub yaw: f32,
    pub pitch: f32,
    pub near: f32,
    /// Whose eye it is, and the tank they sit in.
    pub own: ClientId,
    pub own_tank: Option<u32>,
    pub alive: bool,
    pub status: Option<Status>,
    pub people: Vec<Figure>,
    pub tanks: Vec<TankState>,
    pub grenades: Vec<Vec3>,
    pub items: std::sync::Arc<Vec<PickupState>>,
    pub streaks: Vec<Streak>,
    /// Explosions: where, and how long ago.
    pub blasts: Vec<(Vec3, f32)>,
    pub ring: Option<RingState>,
    /// Shots (true) and running steps heard just now (as near as there are
    /// hints), for the compass: from
    /// where.
    pub heard: Vec<(Vec3, bool)>,
}

/// Something named in a picture, and where in it.
#[derive(Debug, Clone, PartialEq)]
pub struct Tag {
    pub text: String,
    pub x: i32,
    pub y: i32,
}

// ------------------------------------------------------------ the eye

/// Where one looks from. `f`: points on the screen for a metre across, a
/// metre ahead.
#[derive(Clone, Copy)]
struct Eye {
    at: Vec3,
    right: Vec3,
    up: Vec3,
    ahead: Vec3,
    f: f32,
    w: f32,
    h: f32,
}

impl Eye {
    fn new(at: Vec3, yaw: f32, pitch: f32, f: f32, w: usize, h: usize) -> Eye {
        let ahead = Vec3::from_angles(yaw, pitch);
        let right = Vec3::new(yaw.cos(), 0.0, -yaw.sin());
        Eye {
            at,
            right,
            up: cross(right, ahead),
            ahead,
            f,
            w: w as f32,
            h: h as f32,
        }
    }

    /// To the right, up and ahead of the eye.
    fn view(&self, p: Vec3) -> Vec3 {
        let d = p - self.at;
        Vec3::new(d.dot(self.right), d.dot(self.up), d.dot(self.ahead))
    }

    fn on_screen(&self, v: Vec3) -> [f32; 2] {
        [
            self.w / 2.0 + v.x / v.z * self.f,
            self.h / 2.0 - v.y / v.z * self.f,
        ]
    }

    /// Whether all of these are off the same side of the screen.
    fn outside(&self, v: &[Vec3]) -> bool {
        let (tx, ty) = (self.w / 2.0 / self.f, self.h / 2.0 / self.f);
        v.iter().all(|v| v.z < NEAR)
            || v.iter().all(|v| v.x > v.z * tx)
            || v.iter().all(|v| v.x < -v.z * tx)
            || v.iter().all(|v| v.y > v.z * ty)
            || v.iter().all(|v| v.y < -v.z * ty)
    }
}

/// Something that turns: its own right, up and back, and where it stands.
#[derive(Clone, Copy)]
struct Stand {
    at: Vec3,
    right: Vec3,
    up: Vec3,
    back: Vec3,
}

impl Stand {
    fn new(at: Vec3, yaw: f32, pitch: f32) -> Stand {
        let ahead = Vec3::from_angles(yaw, pitch);
        let right = Vec3::new(yaw.cos(), 0.0, -yaw.sin());
        Stand {
            at,
            right,
            up: cross(right, ahead),
            back: -ahead,
        }
    }

    fn turn(&self, v: Vec3) -> Vec3 {
        self.right * v.x + self.up * v.y + self.back * v.z
    }

    fn place(&self, v: Vec3) -> Vec3 {
        self.at + self.turn(v)
    }
}

struct Painter {
    eye: Eye,
    r: Raster,
}

impl Painter {
    fn face(&mut self, p: [Vec3; 3], c: [Rgb; 3], solid: f32) {
        let v = p.map(|p| self.eye.view(p));
        if self.eye.outside(&v) {
            return;
        }
        let corner = |v: Vec3, c: Rgb| {
            let [x, y] = self.eye.on_screen(v);
            Corner {
                x,
                y,
                q: 1.0 / v.z,
                c,
            }
        };
        if v.iter().all(|v| v.z >= NEAR) {
            let t = std::array::from_fn(|i| corner(v[i], c[i]));
            self.r.triangle(t, solid);
            return;
        }
        // Part of it is behind the eye: only what is in front of it.
        let mut cut: Vec<Corner> = Vec::with_capacity(4);
        for i in 0..3 {
            let k = (i + 1) % 3;
            if v[i].z >= NEAR {
                cut.push(corner(v[i], c[i]));
            }
            if (v[i].z >= NEAR) != (v[k].z >= NEAR) {
                let t = (NEAR - v[i].z) / (v[k].z - v[i].z);
                let mut at = v[i] + (v[k] - v[i]) * t;
                at.z = NEAR;
                cut.push(corner(at, mix(c[i], c[k], t)));
            }
        }
        for i in 1..cut.len().saturating_sub(1) {
            self.r.triangle([cut[0], cut[i], cut[i + 1]], solid);
        }
    }

    /// The field, and nothing else on it.
    fn field(&mut self, model: &Model) {
        let at = self.eye.at;
        // The near ones first: what they hide need not be painted.
        let mut tiles: Vec<(f32, &Tile)> = model
            .tiles
            .iter()
            .map(|t| {
                let (lo, hi) = (t.room.min, t.room.max);
                let long = hi.x - lo.x > 100.0;
                let mid = (lo + hi) * 0.5 - at;
                let far = if long { f32::MAX } else { mid.length_xz() };
                (far, t)
            })
            .filter(|(_, t)| t.room.distance_xz(at) <= HAZE.to)
            .collect();
        tiles.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (_, t) in tiles {
            let (lo, hi) = (t.room.min, t.room.max);
            let ends: [Vec3; 8] = std::array::from_fn(|i| {
                self.eye.view(Vec3::new(
                    if i & 1 == 0 { lo.x } else { hi.x },
                    if i & 2 == 0 { lo.y } else { hi.y },
                    if i & 4 == 0 { lo.z } else { hi.z },
                ))
            });
            if self.eye.outside(&ends) {
                continue;
            }
            for f in &t.faces {
                if f.n.dot(f.p[0] - at) < 0.0 {
                    self.face(f.p, f.c.map(|c| c.map(f32::from)), 1.0);
                }
            }
        }
    }

    /// A box on something that turns.
    fn block(&mut self, on: &Stand, middle: [f32; 3], size: [f32; 3], c: Light) {
        let m = Vec3::new(middle[0], middle[1], middle[2]);
        let s = Vec3::new(size[0], size[1], size[2]) * 0.5;
        for (q, n) in sides(m - s, m + s) {
            let n = on.turn(n);
            let q = q.map(|p| on.place(p));
            if n.dot(q[0] - self.eye.at) < 0.0 {
                let c = [lit(c, n); 3];
                self.face([q[0], q[1], q[2]], c, 1.0);
                self.face([q[0], q[2], q[3]], c, 1.0);
            }
        }
    }

    /// A ball. `solid` less than 1: of light.
    fn ball(&mut self, at: Vec3, r: f32, c: Light, solid: f32) {
        // (As round as it needs to be from here.)
        let size = r / at.distance(self.eye.at).max(0.1) * self.eye.f;
        let (around, down) = if size > 24.0 {
            (16, 10)
        } else if size > 5.0 {
            (10, 6)
        } else {
            (6, 4)
        };
        let dir = |i: usize, j: usize| {
            let (a, b) = (
                i as f32 / around as f32 * TAU,
                j as f32 / down as f32 * PI - FRAC_PI_2,
            );
            Vec3::new(b.cos() * a.sin(), b.sin(), b.cos() * a.cos())
        };
        for j in 0..down {
            for i in 0..around {
                let n = [dir(i, j), dir(i + 1, j), dir(i + 1, j + 1), dir(i, j + 1)];
                let p = n.map(|n| at + n * r);
                let out = (n[0] + n[2]) * 0.5;
                if out.dot(at + out * r - self.eye.at) > 0.0 {
                    continue;
                }
                let c = n.map(|n| if solid < 1.0 { shown(c) } else { lit(c, n) });
                self.face([p[0], p[1], p[2]], [c[0], c[1], c[2]], solid);
                self.face([p[0], p[2], p[3]], [c[0], c[2], c[3]], solid);
            }
        }
    }

    /// A line of light, about as wide on the screen wherever it is.
    fn streak(&mut self, a: Vec3, b: Vec3, wide: f32, c: Rgb, solid: f32) {
        let (mut p, mut q) = (self.eye.view(a), self.eye.view(b));
        if p.z < NEAR && q.z < NEAR {
            return;
        }
        if p.z < NEAR {
            p = p + (q - p) * ((NEAR - p.z) / (q.z - p.z));
        } else if q.z < NEAR {
            q = q + (p - q) * ((NEAR - q.z) / (p.z - q.z));
        }
        let (s, e) = (self.eye.on_screen(p), self.eye.on_screen(q));
        let (dx, dy) = (e[0] - s[0], e[1] - s[1]);
        let k = wide / 2.0 / dx.hypot(dy).max(1e-3);
        let corner = |at: [f32; 2], z: f32, side: f32| Corner {
            x: at[0] - dy * k * side,
            y: at[1] + dx * k * side,
            q: 1.0 / z.max(NEAR),
            c,
        };
        let t = [
            corner(s, p.z, 1.0),
            corner(s, p.z, -1.0),
            corner(e, q.z, -1.0),
            corner(e, q.z, 1.0),
        ];
        self.r.triangle([t[0], t[1], t[2]], solid);
        self.r.triangle([t[0], t[2], t[3]], solid);
    }

    fn person(&mut self, f: &Figure) {
        let on = Stand::new(f.at, f.yaw, 0.0);
        let (tall, middle, head, hands) = if f.sneak {
            (1.0, 0.5, 1.22, 0.85)
        } else {
            (1.45, 0.725, 1.67, 1.25)
        };
        self.block(&on, [0.0, middle, 0.0], [0.62, tall, 0.4], own_colour(f.id));
        self.ball(f.at + Vec3::new(0.0, head, 0.0), 0.25, light(SKIN), 1.0);
        if let Some(g) = f.gun {
            let long = match g {
                Gun::Ar => 0.62,
                Gun::Smg => 0.44,
                Gun::Sg => 0.6,
                Gun::Sr => 0.78,
            };
            let side = if f.ads { 0.12 } else { 0.25 };
            self.block(
                &on,
                [side, hands, -0.05 - long / 2.0],
                [0.07, 0.08, long],
                light(KRAFT),
            );
        }
    }

    fn tank(&mut self, t: &TankState, own: bool) {
        let at = Vec3::new(t.x, t.y, t.z);
        let (body, dark) = (light(TANK), light(DARK));
        let turret = Stand::new(at, t.aim, 0.0);
        if !own {
            let hull = Stand::new(at, t.yaw, 0.0);
            self.block(&hull, [0.0, 0.95, 0.0], [2.6, 0.9, 4.2], body);
            self.block(&hull, [-1.45, 0.45, 0.0], [0.7, 0.9, 4.5], dark);
            self.block(&hull, [1.45, 0.45, 0.0], [0.7, 0.9, 4.5], dark);
            self.block(&hull, [0.0, 0.75, -2.3], [2.6, 0.35, 0.9], body);
            self.block(&turret, [0.0, 1.75, 0.1], [2.0, 0.7, 2.3], body);
            self.block(&turret, [0.45, 2.2, 0.5], [0.7, 0.2, 0.7], dark);
        }
        // (From inside, only the gun is in view.)
        let gun = Stand::new(turret.place(Vec3::new(0.0, 1.8, -0.9)), t.aim, t.pitch);
        self.block(&gun, [0.0, 0.0, -1.6], [0.23, 0.23, 3.2], dark);
        self.block(&gun, [0.0, 0.0, -3.2], [0.34, 0.34, 0.4], dark);
    }

    fn item(&mut self, k: &PickupState, y: f32) {
        // (Each turned its own way.)
        let on = Stand::new(Vec3::new(k.x, y, k.z), k.id as f32 * 2.4, 0.0);
        let boxed = |c| ([0.0, 0.25, 0.0], [0.5, 0.35, 0.5], light(c));
        let (m, s, c) = match k.kind {
            PickupKind::Medkit => boxed(0xd83a3a),
            PickupKind::Grenade => boxed(0x3f7d2c),
            PickupKind::Ammo => boxed(0xc9a227),
            PickupKind::Smg => ([0.0, 0.05, 0.0], [0.16, 0.08, 0.62], light(KRAFT)),
            PickupKind::Sr => ([0.0, 0.05, 0.0], [0.16, 0.08, 1.1], light(KRAFT)),
            _ => ([0.0, 0.05, 0.0], [0.16, 0.08, 0.88], light(KRAFT)),
        };
        self.block(&on, m, s, c);
    }

    /// The ring: a wall of light around the circle.
    fn ring(&mut self, r: &RingState) {
        const PARTS: usize = 96;
        let at = |k: usize, y: f32| {
            let a = k as f32 / PARTS as f32 * TAU;
            Vec3::new(r.x + a.cos() * r.r, y, r.z + a.sin() * r.r)
        };
        let c = [hex(0xff5a2a); 3];
        // (Fainter when none of it is near: it would only dull the sky.)
        let e = self.eye.at;
        let far = ((e.x - r.x).hypot(e.z - r.z) - r.r).abs();
        let solid = 0.3 - 0.22 * ((far - 25.0) / 75.0).clamp(0.0, 1.0);
        for k in 0..PARTS {
            let p = [
                at(k, -50.0),
                at(k + 1, -50.0),
                at(k + 1, 110.0),
                at(k, 110.0),
            ];
            self.face([p[0], p[1], p[2]], c, solid);
            self.face([p[0], p[2], p[3]], c, solid);
        }
    }

    /// Where the gun in one's own hands is: to the right and up of the eye.
    /// (Aimed, lower than it would be: it is not to cover whom it is aimed at.)
    fn grip(ads: bool) -> (f32, f32) {
        if ads { (0.0, -0.17) } else { (0.2, -0.17) }
    }

    /// The gun in one's own hands.
    fn hands(&mut self, gun: Gun, ads: bool, fired: bool) {
        // (In front of everything, and never inside a wall. As large as on
        // the screen of a player, whatever this picture's width.)
        self.r.in_front();
        self.eye.f = self.eye.h / 2.0 / 40f32.to_radians().tan();
        let e = self.eye;
        let on = Stand {
            at: e.at,
            right: e.right,
            up: e.up,
            back: -e.ahead,
        };
        let long = match gun {
            Gun::Ar => 0.46,
            Gun::Smg => 0.34,
            Gun::Sg => 0.44,
            Gun::Sr => 0.56,
        };
        let (x, y) = Painter::grip(ads);
        let (kraft, wood) = (light(KRAFT), light(0x9a7f57));
        self.block(&on, [x, y, -0.2 - long / 2.0], [0.042, 0.042, long], kraft);
        self.block(&on, [x, y - 0.035, -0.26], [0.034, 0.05, 0.14], wood);
        if gun == Gun::Sr {
            self.block(
                &on,
                [x, y + 0.045, -0.3],
                [0.034, 0.034, 0.17],
                light(0x111316),
            );
        }
        if fired {
            let at = on.place(Vec3::new(x, y, -0.24 - long));
            let r = if ads { 0.025 } else { 0.05 };
            self.ball(at, r, light(0xffd36b), 0.9);
        }
    }

    /// Everything there is at that moment.
    fn draw(&mut self, field: &Field, m: &Moment) {
        self.field(field.model());
        for f in &m.people {
            if f.id != m.own && f.tank.is_none() {
                self.person(f);
            }
        }
        for t in &m.tanks {
            self.tank(t, m.own_tank == Some(t.id));
        }
        for k in m.items.iter() {
            let at = Vec3::new(k.x, self.eye.at.y, k.z);
            if at.distance(self.eye.at) < 90.0 {
                self.item(k, field.map.height(k.x, k.z));
            }
        }
        for g in &m.grenades {
            self.ball(*g + Vec3::new(0.0, 0.06, 0.0), 0.12, light(0x2f4a1e), 1.0);
        }
        let wide = self.eye.w / 640.0;
        let ads = m.people.iter().any(|f| f.id == m.own && f.ads);
        // (As players see them: a short piece of its way, where the bullet is
        // just now. Nothing shows who has fired it.)
        for s in &m.streaks {
            let t = (m.now - s.at) as f32;
            let to = s.after(t);
            if s.shell {
                self.ball(to, 0.22, light(0xffd36b), 1.0);
                continue;
            }
            let mut from = s.after(t - STREAK);
            if s.by == m.own && t < STREAK {
                // Out of the gun, not out of the eye.
                let (x, y) = Painter::grip(ads);
                from = from + self.eye.right * x + self.eye.up * y + self.eye.ahead * 0.7;
            }
            self.streak(from, to, wide * 1.6, TRACER, 0.75);
        }
        for (at, ago) in &m.blasts {
            let t = (ago / 0.5).clamp(0.0, 1.0);
            let c = light(0xffa040);
            self.ball(*at, 1.5 + 5.0 * t, c, 0.65 * (1.0 - t * 0.8));
        }
        if let Some(r) = &m.ring {
            self.ring(r);
        }
    }
}

// ------------------------------------------------------------ words

/// Names written over a picture, each where nothing is written yet.
struct Labels {
    taken: Vec<[f32; 4]>,
    tall: f32,
}

impl Labels {
    fn new(tall: f32) -> Labels {
        Labels {
            taken: Vec::new(),
            tall,
        }
    }

    /// Writes `s` over the point (x, y), higher up where there is no room.
    fn over(&mut self, img: &mut Image, x: f32, y: f32, s: &str, c: Rgb) {
        let (w, h) = (width(s, self.tall) + self.tall, self.tall * 1.9);
        for k in 0..6 {
            let y = y - h * k as f32;
            let b = [x - w / 2.0, y - h / 2.0, x + w / 2.0, y + h / 2.0];
            let hit = |o: &[f32; 4]| b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3];
            if !self.taken.iter().any(hit) {
                self.taken.push(b);
                img.plate(x, y, self.tall, s, c);
                return;
            }
        }
    }
}

pub fn item_word(k: PickupKind) -> &'static str {
    match k {
        PickupKind::Medkit => "medkit",
        PickupKind::Ammo => "ammo",
        PickupKind::Grenade => "grenade",
        PickupKind::Ar => "AR",
        PickupKind::Smg => "SMG",
        PickupKind::Sg => "SG",
        PickupKind::Sr => "SR",
    }
}

/// "#7 bot-3": a name goes with it where the letters have it.
fn who(id: ClientId, names: &dyn Fn(ClientId) -> String) -> String {
    let name = names(id);
    if name.is_empty() || !name.is_ascii() || name.len() > 14 {
        format!("#{id}")
    } else {
        format!("#{id} {name}")
    }
}

/// Up to so wide a picture is flat, as through a window (degrees). Wider it is
/// bent, so that all of it is as near as its middle; and all the way round
/// comes in two halves, what is ahead above what is behind.
pub const FLAT: f32 = 100.0;
pub const HALF: f32 = 180.0;

/// From where a picture looks, which way, and how wide.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct View {
    pub at: Vec3,
    pub yaw: f32,
    pub pitch: f32,
    /// From side to side (degrees).
    pub fov: f32,
    pub w: usize,
    pub h: usize,
}

impl View {
    pub fn new(at: Vec3, yaw: f32, pitch: f32, fov: f32, (w, h): (usize, usize)) -> View {
        let fov = if fov > HALF + 0.5 { 360.0 } else { fov };
        View {
            at,
            yaw,
            // (A bent one looks level.)
            pitch: if fov > FLAT { 0.0 } else { pitch },
            fov,
            w,
            h,
        }
    }

    fn flat(&self) -> bool {
        self.fov <= FLAT
    }

    /// How many halves it comes in, and how high each is.
    fn rows(&self) -> (usize, f32) {
        let n = if self.fov > HALF { 2 } else { 1 };
        (n, self.h as f32 / n as f32)
    }

    /// Points for a metre across, a metre ahead.
    pub fn per(&self) -> f32 {
        if self.flat() {
            self.w as f32 / 2.0 / (self.fov / 2.0).to_radians().tan()
        } else {
            (self.w * self.rows().0) as f32 / self.fov.to_radians()
        }
    }

    fn eye(&self) -> Eye {
        Eye::new(self.at, self.yaw, self.pitch, self.per(), self.w, self.h)
    }

    /// Where something is in the picture, and how far ahead. None: outside.
    pub fn place(&self, at: Vec3) -> Option<([f32; 2], f32)> {
        let high = self.rows().1;
        let mut there = self.places(at).into_iter().enumerate();
        there.find_map(|(row, p)| {
            let (s, far) = p?;
            let top = high * row as f32;
            let inside = (0.0..self.w as f32).contains(&s[0]) && (top..top + high).contains(&s[1]);
            inside.then_some((s, far))
        })
    }

    /// The same for each half of it, and also when it is outside: a part of it
    /// may reach into the picture.
    pub fn places(&self, at: Vec3) -> [Option<([f32; 2], f32)>; 2] {
        let eye = self.eye();
        let v = eye.view(at);
        if self.flat() {
            return [(v.z > 0.3).then(|| (eye.on_screen(v), v.z)), None];
        }
        let (rows, high) = self.rows();
        let (per, far) = (self.per(), v.x.hypot(v.z));
        std::array::from_fn(|row| {
            let a = wrap_angle(v.x.atan2(v.z) - row as f32 * PI);
            let s = [
                self.w as f32 / 2.0 + a * per,
                high * (row as f32 + 0.5) - v.y / far * per,
            ];
            (row < rows && far > 0.3).then_some((s, far))
        })
    }

    /// Which way a point of the picture is.
    pub fn ray(&self, [x, y]: [f32; 2]) -> Vec3 {
        let (eye, per) = (self.eye(), self.per());
        let x = (x - self.w as f32 / 2.0) / per;
        if self.flat() {
            let y = (self.h as f32 / 2.0 - y) / per;
            return (eye.ahead + eye.right * x + eye.up * y).normalize();
        }
        let (rows, high) = self.rows();
        let row = ((y / high).max(0.0) as usize).min(rows - 1) as f32;
        let d = Vec3::from_angles(self.yaw - row * PI - x, 0.0);
        Vec3::new(d.x, (high * (row + 0.5) - y) / per, d.z).normalize()
    }

    /// Where along the compass a bearing (degrees) is: which half, and how far
    /// from the left. None: outside.
    fn along(&self, deg: f32) -> Option<(usize, f32)> {
        let off = wrap_angle((deg - bearing_of(self.yaw)).to_radians());
        let mid = self.w as f32 / 2.0;
        if self.flat() {
            let in_it = off.abs() < (self.fov / 2.0).to_radians();
            return in_it.then(|| (0, mid + off.tan() * self.per()));
        }
        if self.fov > HALF && off.abs() > FRAC_PI_2 {
            return Some((1, mid + wrap_angle(off - PI) * self.per()));
        }
        (off.abs() < (self.fov / 2.0).to_radians()).then(|| (0, mid + off * self.per()))
    }
}

/// How a picture is to be taken.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Shot {
    pub view: View,
    /// It looks where the body does: the gun in its hands is in it.
    pub own: bool,
    pub words: Words,
    /// What is so near (m) has its name.
    pub hints: f32,
}

/// What is written over a picture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Words {
    #[cfg_attr(not(test), allow(dead_code))]
    None,
    /// People, and how one is.
    Names,
    /// Things and the compass, too.
    All,
}

/// How wide one looks oneself: what the picture from above shows as in front
/// (degrees).
pub const WIDE: f32 = 90.0;

/// Whether something at a point of a picture, so far ahead, is in plain view.
type Clear = Box<dyn Fn([f32; 2], f32) -> bool>;

/// The same on one painted screen: `q`, one over the distances on it, `w` to
/// a row.
fn in_view(q: &[f32], w: usize, x: f32, y: f32, z: f32) -> bool {
    let row = (y.max(0.0) as usize).min(q.len() / w - 1);
    q[row * w + (x.max(0.0) as usize).min(w - 1)] <= 1.0 / (z - 0.6).max(0.1)
}

/// What there is to see, with nothing written over it.
fn paint(field: &Field, m: &Moment, v: &View, own: bool) -> (Image, Clear) {
    let per = v.per();
    if v.flat() {
        let eye = Eye::new(v.at, v.yaw, v.pitch, per * 2.0, v.w * 2, v.h * 2);
        let mut p = Painter {
            eye,
            r: Raster::new(v.w * 2, v.h * 2, HAZE),
        };
        p.draw(field, m);
        if own
            && m.alive
            && m.own_tank.is_none()
            && let Some(g) = m.people.iter().find(|f| f.id == m.own)
            && let Some(gun) = g.gun
        {
            let fired = m
                .streaks
                .iter()
                .any(|s| s.by == m.own && m.now - s.at < 0.05);
            p.hands(gun, g.ads, fired);
        }
        // (How far away all is but for the gun in the hands, which hides
        // nothing.)
        let (half, depth) = p.r.develop();
        let clear =
            move |s: [f32; 2], z: f32| in_view(&depth.q, depth.w, s[0] * 2.0, s[1] * 2.0, z);
        return (half.image(), Box::new(clear));
    }
    // Pieces, each a flat picture 45 degrees wide at most, bent into one.
    let (rows, high) = v.rows();
    let span = v.fov.to_radians() / rows as f32;
    let n = (span / FRAC_PI_4 - 0.01).ceil() as usize;
    let step = span / n as f32;
    let middle = move |k: usize| (k as f32 + 0.5) * step - span / 2.0;
    let f = per * 1.1;
    let side = (f * 2.0 * (step / 2.0).tan()).ceil() as usize + 2;
    let tall = (high * 1.1 / (step / 2.0).cos()).ceil() as usize + 4;
    // Which piece has a point, and where in it.
    let mid = v.w as f32 / 2.0;
    let part = move |x: f32| {
        let a = (x - mid) / per;
        let k = (((a + span / 2.0) / step).max(0.0) as usize).min(n - 1);
        (k, a - middle(k))
    };
    let mut img = Image::new(v.w, v.h, SKY);
    let row_of = |y: usize| ((y as f32 / high) as usize).min(rows - 1);
    let eye = |i: usize| {
        let yaw = v.yaw - (i / n) as f32 * PI - middle(i % n);
        Eye::new(v.at, yaw, 0.0, f * 2.0, side * 2, tall * 2)
    };
    let mut p = Painter {
        eye: eye(0),
        r: Raster::new(side * 2, tall * 2, HAZE),
    };
    let depths: Vec<Depth> = (0..rows * n)
        .map(|i| {
            p.eye = eye(i);
            p.draw(field, m);
            let (half, depth) = p.r.develop();
            // The columns that are on this one, and where.
            let (mut first, mut on) = (v.w, Across::default());
            for x in 0..v.w {
                let (k, off) = part(x as f32 + 0.5);
                if k == i % n {
                    first = first.min(x);
                    let sx = side as f32 / 2.0 + off.tan() * f;
                    half.across(&mut on, sx - 0.5, off.cos());
                }
            }
            for y in (0..v.h).filter(|y| row_of(*y) == i / n) {
                let t = (high * ((i / n) as f32 + 0.5) - y as f32 - 0.5) / per;
                let to = &mut img.px[y * v.w + first..][..on.len()];
                half.row(&on, tall as f32 / 2.0, t, f, to);
            }
            depth
        })
        .collect();
    let clear = move |s: [f32; 2], far: f32| {
        let (k, off) = part(s[0]);
        let row = ((s[1] / high).max(0.0) as usize).min(rows - 1);
        let t = (high * (row as f32 + 0.5) - s[1]) / per;
        let x = side as f32 / 2.0 + off.tan() * f;
        let y = tall as f32 / 2.0 - t / off.cos() * f;
        let q = &depths[row * n + k].q;
        in_view(q, side * 2, x * 2.0, y * 2.0, far * off.cos())
    };
    (img, Box::new(clear))
}

/// Who is to be seen in a picture as it is painted, where in it, and how much
/// of them (of 30 points all over them).
#[cfg(test)]
pub fn shown_in(field: &Field, m: &Moment, v: &View) -> Vec<(ClientId, [f32; 2], usize)> {
    let (_, clear) = paint(field, m, v, false);
    let mut out = Vec::new();
    for f in m.people.iter().filter(|f| f.id != m.own) {
        let d = f.at - m.eye;
        let side = Vec3::new(-d.z, 0.0, d.x).normalize();
        let (tall, wide) = match (f.tank, f.sneak) {
            (Some(_), _) => (2.2, 1.3),
            (_, true) => (1.4, 0.25),
            _ => (1.85, 0.25),
        };
        let mut seen: Vec<[f32; 2]> = Vec::new();
        for k in 0..30 {
            let up = 0.08 + (tall - 0.1) * (k / 3) as f32 / 9.0;
            let off = side * (wide * ((k % 3) as f32 - 1.0));
            if let Some((s, z)) = v.place(f.at + off + Vec3::new(0.0, up, 0.0))
                && clear(s, z)
            {
                seen.push(s);
            }
        }
        if !seen.is_empty() {
            out.push((f.id, seen[seen.len() / 2], seen.len()));
        }
    }
    out
}

/// What one sees: the picture, and what is named in it.
pub fn look(
    field: &Field,
    m: &Moment,
    shot: &Shot,
    names: &dyn Fn(ClientId) -> String,
) -> (Image, Vec<Tag>) {
    let v = &shot.view;
    let (mut img, clear) = paint(field, m, v, shot.own);
    let mut tags = Vec::new();
    if shot.words == Words::None {
        return (img, tags);
    }
    let (w, h) = (v.w as f32, v.h as f32);
    let tall = (h.min(w * 0.55) / 45.0).max(8.0);
    let mut labels = Labels::new(tall);
    let all = shot.words == Words::All;
    if all {
        // (Nothing is written over the compass.)
        let (rows, high) = v.rows();
        for k in 0..rows {
            let top = high * k as f32;
            labels.taken.push([0.0, top, w, top + tall * 2.1]);
        }
    }
    write_names(
        field,
        m,
        shot,
        names,
        &mut img,
        &mut labels,
        &mut tags,
        &clear,
    );
    if all {
        compass(&mut img, v, m, tall);
    }
    if v.flat() && (shot.own || v.fov < 60.0) {
        let (cx, cy, r) = (w / 2.0, h / 2.0, tall * 0.7);
        for (dx, dy) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)] {
            let a = [cx + dx * r * 0.45, cy + dy * r * 0.45];
            img.line(a, [cx + dx * r, cy + dy * r], tall * 0.16, WHITE, 0.9);
        }
    }
    if let Some(s) = &m.status {
        let left = format!("HP {:.0}  {}", s.hp, s.gun);
        let y = h - tall * 1.2;
        img.plate(width(&left, tall) / 2.0 + tall, y, tall, &left, WHITE);
        let x = w - width(&s.score, tall) / 2.0 - tall;
        img.plate(x, y, tall, &s.score, WHITE);
    }
    (img, tags)
}

/// Marks and names over the players near by, and names over tanks, items and
/// houses there.
#[allow(clippy::too_many_arguments)]
fn write_names(
    field: &Field,
    m: &Moment,
    shot: &Shot,
    names: &dyn Fn(ClientId) -> String,
    img: &mut Image,
    labels: &mut Labels,
    tags: &mut Vec<Tag>,
    clear: &Clear,
) {
    let (v, tall) = (&shot.view, labels.tall);
    let far = |at: Vec3| (at - m.eye).length_xz().round();
    let up = |at: Vec3, y: f32| at + Vec3::new(0.0, y, 0.0);
    let mut tag = |text: String, s: [f32; 2]| {
        tags.push(Tag {
            text,
            x: s[0].round() as i32,
            y: s[1].round() as i32,
        });
    };
    let mut seen: Vec<&Figure> = m
        .people
        .iter()
        .filter(|f| f.seen && f.id != m.own)
        .collect();
    seen.sort_by(|a, b| far(a.at).total_cmp(&far(b.at)));
    // (No name goes over somebody, marked or not.)
    let mut marked = Vec::new();
    for f in seen {
        let (head, chest) = match (f.tank, f.sneak) {
            (Some(_), _) => (3.0, 1.5),
            (_, true) => (1.6, 0.8),
            _ => (2.05, 1.2),
        };
        let (Some((s, _)), Some((c, _))) = (v.place(up(f.at, head)), v.place(up(f.at, chest)))
        else {
            continue;
        };
        let half = ((c[1] - s[1]) * 0.5).max(2.0);
        labels
            .taken
            .push([c[0] - half, s[1], c[0] + half, c[1] * 2.0 - s[1]]);
        if f.known && marked.len() < 24 {
            marked.push((f, s, c));
        }
    }
    for (f, s, c) in marked {
        let (x, y, r) = (s[0], s[1] - tall * 0.2, tall * 0.55);
        let mark = [[x - r, y - r * 1.5], [x + r, y - r * 1.5], [x, y]];
        img.shape(&mark, RED, 1.0);
        let mut text = who(f.id, names);
        if f.tank.is_some() {
            text += " in a tank";
        }
        if let Some(hp) = f.hp {
            text = format!("{text} HP {hp:.0}");
        }
        let y = y - r * 1.5 - tall * 1.1;
        labels.over(img, x, y, &format!("{text} {}m", far(f.at)), WHITE);
        tag(format!("{text} {} m", far(f.at)), c);
    }
    if shot.words != Words::All {
        return;
    }
    let near = |at: Vec3, most: f32| far(at) <= most.min(shot.hints);
    for t in &m.tanks {
        let at = Vec3::new(t.x, t.y, t.z);
        if m.own_tank == Some(t.id) || !near(at, f32::MAX) {
            continue;
        }
        if let Some((s, z)) = v.place(up(at, 3.0))
            && clear(s, z)
        {
            let driven = if t.driver.is_some() { "driven " } else { "" };
            let text = format!("T{} {driven}{}m", t.id + 1, far(at));
            labels.over(img, s[0], s[1], &text, ORANGE);
            let c = v.place(up(at, 1.4)).map_or(s, |c| c.0);
            tag(format!("T{} ({driven}tank) {} m", t.id + 1, far(at)), c);
        }
    }
    let mut items: Vec<_> = m
        .items
        .iter()
        .map(|k| (k, field.ground(k.x, k.z)))
        .filter(|(_, at)| near(*at, 45.0))
        .collect();
    items.sort_by(|a, b| far(a.1).total_cmp(&far(b.1)));
    for (k, at) in items.into_iter().take(10) {
        if let Some((s, z)) = v.place(up(at, 0.45))
            && clear(s, z)
        {
            let text = format!("{} {}m", item_word(k.kind), far(at));
            labels.over(img, s[0], s[1] - tall * 1.4, &text, hex(0xa8e6ff));
            tag(format!("{} {} m", item_word(k.kind), far(at)), s);
        }
    }
    for b in field.places().iter().filter(|b| near(b.pos, 130.0)) {
        let high = if b.size.is_some() { 4.6 } else { 0.5 };
        if let Some((s, z)) = v.place(up(b.pos, high))
            && far(b.pos) > 8.0
            && clear(s, z - b.size.map_or(0.0, |(w, d)| w.max(d) / 2.0))
        {
            labels.over(img, s[0], s[1], &b.name, hex(0xffe9a0));
            tag(format!("{} {} m", b.name, far(b.pos)), s);
        }
    }
}

/// Along the top (of each half): which way is what in the picture, and from
/// where something was heard, as players have it on their screens.
fn compass(img: &mut Image, v: &View, m: &Moment, tall: f32) {
    let w = img.w as f32;
    let (rows, high) = v.rows();
    for k in 0..rows {
        img.rect(0.0, high * k as f32, w, tall * 2.1, hex(0x101418), 0.45);
    }
    let every = if v.fov <= 40.0 { 5 } else { 15 };
    for k in 0..360 / every {
        let deg = (k * every) as f32;
        let Some((row, x)) = v.along(deg) else {
            continue;
        };
        let top = high * row as f32;
        let main = k * every % 45 == 0;
        let s = if main {
            point(deg).to_string()
        } else {
            format!("{deg:.0}")
        };
        let c = if main { WHITE } else { hex(0xb8c4cc) };
        let long = width(&s, tall * 0.85);
        let left = (x - long / 2.0).clamp(1.0, w - long - 1.0);
        img.text(left, top + tall * 0.35, tall * 0.85, &s, c);
        img.line(
            [x, top + tall * 1.55],
            [x, top + tall * 2.0],
            tall * 0.12,
            c,
            1.0,
        );
    }
    for (at, shot) in &m.heard {
        let c = if *shot { RED } else { ORANGE };
        let deg = super::field::bearing(*at - m.eye);
        let y = tall * 1.75;
        if let Some((row, x)) = v.along(deg) {
            img.disc(x, high * row as f32 + y, tall * 0.38, c, 1.0);
        } else {
            // (Outside: at the end nearer to it.)
            let right = wrap_angle((deg - bearing_of(v.yaw)).to_radians()) > 0.0;
            let (x, d) = if right { (w - 2.0, -1.0) } else { (2.0, 1.0) };
            let r = tall * 0.6;
            img.shape(
                &[[x, y], [x + d * r, y - r * 0.7], [x + d * r, y + r * 0.7]],
                c,
                1.0,
            );
        }
    }
    let (x, r) = (w / 2.0, tall * 0.45);
    let tip = tall * 2.1;
    img.shape(
        &[[x - r, tip + r * 1.6], [x + r, tip + r * 1.6], [x, tip]],
        WHITE,
        1.0,
    );
    if rows > 1 {
        img.line([0.0, high], [w, high], 2.0, hex(0x101418), 1.0);
    }
}

/// Something to put on the picture from above.
#[derive(Debug, Clone)]
pub struct Pin {
    pub at: Vec3,
    pub text: String,
    pub how: How,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum How {
    /// In sight, looking that way.
    Seen(f32),
    /// Was there.
    Gone,
    /// Only heard.
    Heard,
}

/// Where there is a line on it, `r` metres each way from `mid`: every so many
/// metres, the numbers that `go` takes.
fn lines(mid: f32, r: f32) -> impl Iterator<Item = f32> {
    let step = [5.0, 10.0, 20.0, 25.0, 50.0]
        .into_iter()
        .find(|v| r * 2.0 / v <= 11.0)
        .unwrap_or(50.0);
    let from = ((mid - r) / step).ceil() as i32;
    let end = ((mid + r) / step).floor() as i32;
    (from..=end).map(move |k| k as f32 * step)
}

/// What never changes of the field from above: the ground, what stands on it,
/// and lines every so many metres.
pub fn still(map: &Map, mid: Vec3, r: f32, size: usize) -> Image {
    let s = size as f32;
    let per = s / (r * 2.0);
    let to = |x: f32, z: f32| [(x - mid.x + r) * per, (z - mid.z + r) * per];
    let mut img = Image::new(size, size, hex(0x39424a));
    // The ground in steps of 1.5 m (as `map` gives heights), a little lighter
    // toward the north-west and darker away from it, so that hills stand out.
    let sun = Vec3::new(-1.0, 1.6, -1.0).normalize();
    const STEP: f32 = 1.5;
    const TONES: usize = 6;
    let paint: Vec<[u8; 3]> = (0..12 * TONES)
        .map(|i| {
            let hue = ground((i / TONES) as f32 * STEP);
            let k = 0.7 + 0.42 * (i % TONES) as f32 / (TONES - 1) as f32;
            shown(hue.map(|v| v * k)).map(|v| v as u8)
        })
        .collect();
    // (What goes for a whole column or row is worked out once; `Map::height`
    // three times for each point takes most of the time.)
    let d = 1.5;
    let across: Vec<f32> = (0..size)
        .map(|i| mid.x - r + (i as f32 + 0.5) / per)
        .collect();
    let on = |x: &f32| x.abs() <= map.half;
    let first = across.iter().position(on).unwrap_or(0);
    let columns: Vec<f32> = across.into_iter().filter(on).collect();
    // The heights along the lines of samples, at every column and a step on.
    // (A field of which none are known is flat.)
    let known = map.has_ground();
    let sample = |v: f32| if known { map.sample(v) } else { (0, 0.0) };
    let heights: Vec<OnceCell<[Vec<f32>; 2]>> = vec![OnceCell::new(); map.grid.max(2)];
    let line = |row: usize| {
        let at = |x: f32| {
            let (i, k) = sample(x);
            if known { map.height_on(row, i, k) } else { 0.0 }
        };
        let all = |d: f32| columns.iter().map(|x| at(x + d)).collect();
        heights[row].get_or_init(|| [all(0.0), all(d)])
    };
    for (j, to) in img.px.chunks_exact_mut(size).enumerate() {
        let z = mid.z - r + (j as f32 + 0.5) / per;
        if z.abs() > map.half {
            continue;
        }
        let ((here, k), (next, l)) = (sample(z), sample(z + d));
        let ([a, a_on], [b, b_on]) = (line(here), line(here + 1));
        let ([c, _], [e, _]) = (line(next), line(next + 1));
        for (i, px) in to[first..][..columns.len()].iter_mut().enumerate() {
            let y = a[i] + (b[i] - a[i]) * k;
            let east = a_on[i] + (b_on[i] - a_on[i]) * k;
            let south = c[i] + (e[i] - c[i]) * l;
            let slope = Vec3::new(y - east, d * 0.6, y - south).normalize();
            // (Level ground is in the middle.)
            let tone = (slope.dot(sun) * 1.35 - 0.6) * TONES as f32;
            let tone = (tone.max(0.0) as usize).min(TONES - 1);
            let high = ((y / STEP).max(0.0) as usize).min(11);
            *px = paint[high * TONES + tone];
        }
    }
    let near = |lo: Vec3, hi: Vec3| {
        hi.x > mid.x - r && lo.x < mid.x + r && hi.z > mid.z - r && lo.z < mid.z + r
    };
    // Houses are open: their floors, and then the walls.
    for floors in [true, false] {
        for b in &map.solids {
            let (lo, hi) = (b.aabb.min, b.aabb.max);
            if (b.kind == BoxKind::Roof) != floors || !near(lo, hi) {
                continue;
            }
            let [x, y] = to(lo.x, lo.z);
            let (w, h) = ((hi.x - lo.x) * per, (hi.z - lo.z) * per);
            let floor = map.height((lo.x + hi.x) / 2.0, (lo.z + hi.z) / 2.0);
            match b.kind {
                BoxKind::Roof => img.rect(x, y, w, h, hex(0xe8dfc8), 0.8),
                BoxKind::Wall => {
                    // (Over a window: nothing to walk into.) A wall one can
                    // shoot over, a window, is lighter.
                    if lo.y > floor + 1.5 {
                        continue;
                    }
                    let c = if hi.y < floor + 1.5 {
                        0xb79a62
                    } else {
                        0x4a3526
                    };
                    img.rect(x, y, w, h, hex(c), 1.0);
                }
                k => {
                    let edge = (per * 0.12).clamp(1.0, 3.0);
                    img.rect(
                        x - edge,
                        y - edge,
                        w + edge * 2.0,
                        h + edge * 2.0,
                        hex(0x23282c),
                        0.75,
                    );
                    img.rect(x, y, w, h, hex(colour(k)), 1.0);
                }
            }
        }
    }
    for t in &map.trees {
        let [x, y] = to(t[0], t[1]);
        if (-30.0..s + 30.0).contains(&x) && (-30.0..s + 30.0).contains(&y) {
            img.disc(x, y, t[2] * per, hex(0x1f5c27), 0.45);
        }
    }
    for v in lines(mid.x, r) {
        let x = to(v, 0.0)[0];
        img.line([x, 0.0], [x, s], 1.0, WHITE, 0.28);
    }
    for v in lines(mid.z, r) {
        let y = to(0.0, v)[1];
        img.line([0.0, y], [s, y], 1.0, WHITE, 0.28);
    }
    img
}

/// The field from above, north up: `r` metres each way around `mid`.
/// `me`: where one stands and looks.
pub fn above(
    field: &Field,
    m: &Moment,
    mid: Vec3,
    r: f32,
    size: usize,
    me: Option<(Vec3, f32)>,
    pins: &[Pin],
) -> Image {
    let s = size as f32;
    let per = s / (r * 2.0);
    let to = |x: f32, z: f32| [(x - mid.x + r) * per, (z - mid.z + r) * per];
    let mut img = field.seen_from_above(mid, r, size).as_ref().clone();
    let tall = (s / 75.0).max(8.0);
    if let Some(g) = &m.ring {
        let [x, y] = to(g.x, g.z);
        let rad = g.r * per;
        for j in 0..size {
            for i in 0..size {
                let (dx, dy) = (i as f32 + 0.5 - x, j as f32 + 0.5 - y);
                if dx * dx + dy * dy > rad * rad {
                    let p = &mut img.px[j * size + i];
                    *p = mix(p.map(f32::from), hex(0xff5a2a), 0.4).map(|v| v as u8);
                }
            }
        }
        img.circle(x, y, rad, tall * 0.3, hex(0xff5a2a), 1.0);
        let [x, y] = to(g.nx, g.nz);
        img.circle(x, y, g.nr * per, tall * 0.2, WHITE, 0.95);
    }
    let mut labels = Labels::new(tall);
    // (Room for the N at the top.)
    labels
        .taken
        .push([s / 2.0 - tall * 1.5, 0.0, s / 2.0 + tall * 1.5, tall * 2.2]);
    let inside = |p: [f32; 2]| p.iter().all(|v| (0.0..s).contains(v));
    for b in field.places() {
        let p = to(b.pos.x, b.pos.z);
        if inside(p) {
            // (By the north wall of a house: in the middle lies a gun.)
            let up = b.size.map_or(0.0, |s| s.1 / 2.0 * per - tall * 1.6);
            labels.over(&mut img, p[0], p[1] - up.max(0.0), &b.name, hex(0xffe9a0));
        }
    }
    for k in m.items.iter() {
        let p = to(k.x, k.z);
        if !inside(p) {
            continue;
        }
        let c = match k.kind {
            PickupKind::Medkit => 0xe83a3a,
            PickupKind::Grenade => 0x3f7d2c,
            PickupKind::Ammo => 0xe0b52a,
            _ => 0x2f6fd6,
        };
        img.disc(p[0], p[1], tall * 0.42, WHITE, 1.0);
        img.disc(p[0], p[1], tall * 0.3, hex(c), 1.0);
        if r <= 65.0 {
            let small = tall * 0.72;
            let s = item_word(k.kind);
            img.plate(p[0], p[1] + tall * 1.1, small, s, hex(0xa8e6ff));
        }
    }
    for t in &m.tanks {
        let p = to(t.x, t.z);
        if inside(p) {
            let turn = |a: f32, l: f32, side: f32| {
                let d = Vec3::from_angles(a, 0.0);
                [
                    p[0] + (d.x * l - d.z * side) * per.max(3.0),
                    p[1] + (d.z * l + d.x * side) * per.max(3.0),
                ]
            };
            let hull = [(2.3, 1.7), (2.3, -1.7), (-2.3, -1.7), (-2.3, 1.7)]
                .map(|(l, w)| turn(t.yaw, l, w));
            img.shape(&hull, hex(0x2c3122), 1.0);
            img.line(p, turn(t.aim, 4.0, 0.0), tall * 0.3, hex(0xd9e0b0), 1.0);
            let text = format!("T{}", t.id + 1);
            labels.over(&mut img, p[0], p[1] - tall * 1.8, &text, ORANGE);
        }
    }
    let arrow = |img: &mut Image, p: [f32; 2], yaw: f32, l: f32, c: Rgb| {
        let d = Vec3::from_angles(yaw, 0.0);
        let at = |ahead: f32, side: f32| {
            [
                p[0] + (d.x * ahead - d.z * side) * l,
                p[1] + (d.z * ahead + d.x * side) * l,
            ]
        };
        img.shape(
            &[at(1.35, 0.0), at(-0.95, 1.0), at(-0.95, -1.0)],
            hex(0x101418),
            1.0,
        );
        img.shape(&[at(1.0, 0.0), at(-0.7, 0.72), at(-0.7, -0.72)], c, 1.0);
    };
    if let Some((at, yaw)) = me {
        // What one has in front of oneself.
        let p = to(at.x, at.z);
        for side in [-1.0, 1.0] {
            let d = heading(bearing_of(yaw) + side * WIDE / 2.0) * (r * 0.5);
            let q = to(at.x + d.x, at.z + d.z);
            img.line(p, q, tall * 0.12, WHITE, 0.7);
        }
    }
    for pin in pins {
        let p = to(pin.at.x, pin.at.z);
        if !inside(p) {
            continue;
        }
        match pin.how {
            How::Seen(yaw) => arrow(&mut img, p, yaw, tall * 0.85, RED),
            How::Gone => img.circle(p[0], p[1], tall * 0.6, tall * 0.22, RED, 1.0),
            How::Heard => img.circle(p[0], p[1], tall * 0.6, tall * 0.22, ORANGE, 1.0),
        }
        if pin.text.is_empty() {
            continue;
        }
        let c = if pin.how == How::Heard { ORANGE } else { WHITE };
        labels.over(&mut img, p[0], p[1] - tall * 1.9, &pin.text, c);
    }
    if let Some((at, yaw)) = me {
        arrow(&mut img, to(at.x, at.z), yaw, tall * 1.05, hex(0x40d0ff));
    }
    // The numbers, along two edges.
    let small = tall * 0.8;
    for v in lines(mid.x, r) {
        let x = to(v, 0.0)[0];
        img.plate(x, s - small, small, &(v as i32).to_string(), WHITE);
    }
    for v in lines(mid.z, r) {
        let y = to(0.0, v)[1];
        if y < s - small * 3.0 {
            img.plate(small * 1.6, y, small, &(-v as i32).to_string(), WHITE);
        }
    }
    img.plate(s / 2.0, tall, tall, "N", WHITE);
    img
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn nobody(_: ClientId) -> String {
        String::new()
    }

    pub fn moment(eye: Vec3, yaw: f32) -> Moment {
        Moment {
            now: 0.0,
            left: 0.0,
            eye,
            yaw,
            pitch: 0.0,
            near: 1.0,
            own: 1,
            own_tank: None,
            alive: true,
            status: None,
            people: Vec::new(),
            tanks: Vec::new(),
            grenades: Vec::new(),
            items: Arc::new(Vec::new()),
            streaks: Vec::new(),
            blasts: Vec::new(),
            ring: None,
            heard: Vec::new(),
        }
    }

    fn figure(id: ClientId, at: Vec3) -> Figure {
        Figure {
            id,
            at,
            yaw: PI,
            pitch: 0.0,
            sneak: false,
            ads: false,
            gun: Some(Gun::Ar),
            tank: None,
            hp: None,
            seen: true,
            known: true,
        }
    }

    /// A flat field with one wall across the view, 10 m to the north.
    fn walled() -> Field {
        let mut map = Map::firing_range();
        map.solids.clear();
        map.targets.clear();
        map.labels.clear();
        map.pickups.clear();
        map.tanks.clear();
        map.solids.push(vimfps_core::map::Solid {
            kind: BoxKind::Wall,
            aabb: Aabb::ground(-20.0, -10.0, 30.0, 0.5, 6.0),
        });
        map.changed();
        Field::new(map)
    }

    /// 90 degrees wide, looking where the moment does, and nothing written.
    fn plain(m: &Moment) -> Shot {
        Shot {
            view: View::new(m.eye, m.yaw, m.pitch, 90.0, (320, 180)),
            own: true,
            words: Words::None,
            hints: f32::MAX,
        }
    }

    #[test]
    fn a_wall_hides_who_is_behind_it() {
        let f = walled();
        let bare = moment(Vec3::new(0.0, 1.6, 0.0), 0.0);
        let with = |x: f32| {
            let mut m = bare.clone();
            m.people = vec![figure(7, Vec3::new(x, 0.0, -20.0))];
            look(&f, &m, &plain(&m), &nobody).0
        };
        let empty = look(&f, &bare, &plain(&bare), &nobody).0;
        // Behind the wall (it stands to the left): not a trace.
        assert_eq!(with(-12.0), empty);
        // To the right of it: in the right half of the picture, a person
        // 1.9 m high at 20 m, 160 points to the metre at one metre.
        let there = with(8.0);
        let spots: Vec<(usize, usize)> = (0..180 * 320)
            .filter(|i| there.px[*i] != empty.px[*i])
            .map(|i| (i % 320, i / 320))
            .collect();
        assert!((50..160).contains(&spots.len()), "{}", spots.len());
        let x = spots.iter().map(|s| s.0).sum::<usize>() / spots.len();
        assert!((160 + 64 - 3..=160 + 64 + 3).contains(&x), "{x}");
    }

    #[test]
    fn names_are_for_those_in_sight() {
        let f = walled();
        let mut m = moment(Vec3::new(0.0, 1.6, 0.0), 0.0);
        m.people = vec![
            figure(7, Vec3::new(8.0, 0.0, -20.0)),
            Figure {
                seen: false,
                known: false,
                ..figure(8, Vec3::new(-12.0, 0.0, -20.0))
            },
            // Behind one's back.
            figure(9, Vec3::new(0.0, 0.0, 15.0)),
        ];
        let shot = Shot {
            words: Words::All,
            ..plain(&m)
        };
        let name = |id: ClientId| {
            if id == 7 {
                "bot-3".into()
            } else {
                "いがりん".to_string()
            }
        };
        let (_, tags) = look(&f, &m, &shot, &name);
        assert_eq!(tags.len(), 1, "{tags:?}");
        assert_eq!(tags[0].text, "#7 bot-3 22 m");
        assert!((tags[0].x - 224).abs() <= 1, "{tags:?}");
        // All the way round, the one behind is there too, in the middle of the
        // lower half; and a name without letters for it goes as its number.
        let wide = Shot {
            view: View::new(m.eye, m.yaw, 0.0, 360.0, (720, 400)),
            ..shot
        };
        let (img, tags) = look(&f, &m, &wide, &name);
        assert_eq!((img.w, img.h), (720, 400));
        let mut all: Vec<&str> = tags.iter().map(|t| t.text.as_str()).collect();
        all.sort();
        assert_eq!(all, ["#7 bot-3 22 m", "#9 15 m"]);
        let back = tags.iter().find(|t| t.text.starts_with("#9")).unwrap();
        assert!((back.x - 360).abs() < 3 && back.y > 200, "{back:?}");
        // To the right by 21.8 degrees: four points to the degree.
        let ahead = tags.iter().find(|t| t.text.starts_with("#7")).unwrap();
        assert!(
            (ahead.x - 360 - 87).abs() <= 2 && ahead.y < 200,
            "{ahead:?}"
        );
    }

    #[test]
    fn a_bullet_shows_where_it_is_not_who_fired_it() {
        let f = Field::new(Map::firing_range());
        let eye = f.ground(0.0, 0.0) + Vec3::new(0.0, 1.6, 0.0);
        let mut m = moment(eye, 0.0);
        m.now = 5.0;
        let ahead = |d: f32, side: f32| eye + Vec3::new(side, -0.3, -d);
        let shot = Shot {
            view: View::new(eye, 0.0, 0.0, 90.0, (640, 360)),
            own: false,
            words: Words::None,
            hints: 250.0,
        };
        let bare = look(&f, &m, &shot, &|_| String::new()).0;
        let (from, to) = (ahead(30.0, -20.0), ahead(30.0, 25.0));
        let vel = (to - from).normalize() * 880.0;
        m.streaks = vec![Streak {
            at: m.now - 0.03,
            by: 7,
            from,
            to,
            vel,
            shell: false,
        }];
        let now = look(&f, &m, &shot, &|_| String::new()).0;
        let changed: Vec<f32> = (0..now.px.len())
            .filter(|i| now.px[*i] != bare.px[*i])
            .map(|i| (i % now.w) as f32)
            .collect();
        // Between where it was 15 ms ago and where it is.
        let x = |t: f32| shot.view.place(from + vel * t).unwrap().0[0];
        let (a, b) = (x(0.015), x(0.03));
        assert!(changed.len() > 20 && changed.iter().all(|x| (a - 3.0..b + 3.0).contains(x)));
        // It is gone once it is there.
        assert!(m.streaks[0].flying(m.now) && !m.streaks[0].flying(m.now + 0.03));
    }

    #[test]
    fn a_point_of_a_picture_is_a_way_to_look() {
        let at = Vec3::new(3.0, 1.6, -7.0);
        for (fov, size) in [
            (60.0, (640, 360)),
            (90.0, (640, 360)),
            (150.0, (900, 300)),
            (360.0, (900, 400)),
        ] {
            for yaw in [0.0f32, 1.0, -2.5] {
                let v = View::new(at, yaw, 0.1, fov, size);
                let mut inside = 0;
                for k in 0..72 {
                    let d = Vec3::from_angles(k as f32 * 0.0873, 0.05) * 40.0;
                    let Some((s, _)) = v.place(at + d) else {
                        continue;
                    };
                    inside += 1;
                    assert!(v.ray(s).dot(d.normalize()) > 0.99999, "{fov} {yaw} {k}");
                }
                let share = inside as f32 / 72.0 * 360.0;
                assert!((share - fov).abs() < 11.0, "{fov}: {share}");
            }
        }
    }

    #[test]
    fn a_name_is_written_where_the_thing_is() {
        // Look somewhere else, and nearer: the tag stays on the person.
        let f = walled();
        let mut m = moment(Vec3::new(0.0, 1.6, 0.0), 1.0);
        let at = Vec3::new(8.0, 0.0, -20.0);
        m.people = vec![figure(7, at)];
        let d = at + Vec3::new(0.0, 1.2, 0.0) - m.eye;
        let look = ((-d.x).atan2(-d.z), d.y.atan2(d.length_xz()));
        let shot = Shot {
            view: View::new(m.eye, look.0, look.1, 28.0, (320, 180)),
            own: false,
            words: Words::All,
            hints: 25.0,
        };
        let (_, tags) = look_at(&f, &m, &shot);
        assert_eq!((tags[0].x, tags[0].y), (160, 90));
        // One in a tank is no easy prey: that is said.
        m.people[0].tank = Some(0);
        m.tanks = vec![TankState {
            id: 0,
            driver: Some(7),
            x: at.x,
            y: at.y,
            z: at.z,
            yaw: 0.0,
            aim: 0.0,
            pitch: 0.0,
            hp: 500.0,
            reload: -1.0,
        }];
        let (marked, tags) = look_at(&f, &m, &shot);
        let all: Vec<&str> = tags.iter().map(|t| t.text.as_str()).collect();
        assert_eq!(all, ["#7 in a tank 22 m", "T1 (driven tank) 22 m"]);
        // Farther off than there are hints nothing is written over anything:
        // it is there to be seen, and that is all.
        m.people[0].known = false;
        let far = Shot {
            hints: 20.0,
            ..shot
        };
        let (bare, tags) = look_at(&f, &m, &far);
        assert!(tags.is_empty(), "{tags:?}");
        assert!(marked != bare);
        let nothing = Shot {
            words: Words::None,
            ..far
        };
        let (empty, _) = look_at(&f, &m, &nothing);
        // (But for the compass along the top, and the cross in the middle.)
        let rows = |i: &Image| i.px[320 * 30..320 * 80].to_vec();
        assert_eq!(rows(&bare), rows(&empty));
    }

    fn look_at(f: &Field, m: &Moment, shot: &Shot) -> (Image, Vec<Tag>) {
        super::look(f, m, shot, &nobody)
    }

    /// Pictures to look at: SKETCHES=folder cargo test --release -p vimfps
    /// sketches -- --ignored --nocapture
    #[test]
    #[ignore = "writes files"]
    fn sketches() {
        let Ok(dir) = std::env::var("SKETCHES") else {
            return;
        };
        let f = Field::new(Map::generate(2026));
        let mut m = moment(Vec3::ZERO, 0.0);
        let b = f.place("B3").unwrap().clone();
        let at = f.ground(b.pos.x + 24.0, b.pos.z + 26.0);
        m.eye = at + Vec3::new(0.0, 1.6, 0.0);
        m.yaw = {
            let d = b.pos - at;
            (-d.x).atan2(-d.z)
        };
        let side = |x: f32, z: f32| f.ground(at.x + x, at.z + z);
        m.people = vec![
            figure(1, at),
            figure(7, side(-8.0, -14.0)),
            figure(4, side(-24.0, -9.0)),
            Figure {
                sneak: true,
                ..figure(12, side(-3.0, -22.0))
            },
            figure(5, side(9.0, 12.0)),
        ];
        m.tanks = vec![TankState {
            id: 1,
            x: at.x - 18.0,
            y: f.map.height(at.x - 18.0, at.z - 4.0),
            z: at.z - 4.0,
            yaw: 1.0,
            aim: 2.0,
            pitch: 0.1,
            hp: 400.0,
            driver: None,
            reload: -1.0,
        }];
        let lying = f.map.pickups.iter().enumerate().map(|(i, p)| PickupState {
            id: i as u32,
            kind: p.kind,
            x: p.pos.x,
            z: p.pos.z,
        });
        m.items = Arc::new(lying.collect());
        m.status = Some(Status {
            hp: 74.0,
            gun: "AR 21/75  medkit 1  grenade 1".into(),
            score: "3 kills 1 deaths  6:42".into(),
        });
        m.ring = Some(RingState {
            x: at.x - 40.0,
            z: at.z - 30.0,
            r: 90.0,
            nx: at.x - 55.0,
            nz: at.z - 30.0,
            nr: 45.0,
            t: 20.0,
            shrinking: false,
            dps: 2.0,
            stage: 2,
        });
        let (from, to) = (
            side(-8.0, -14.0) + Vec3::new(0.2, 1.3, 0.4),
            at + Vec3::new(3.0, 0.5, 12.0),
        );
        m.streaks = vec![Streak {
            at: m.now - 0.02,
            by: 7,
            from,
            to,
            vel: (to - from).normalize() * 880.0,
            shell: false,
        }];
        let name = |id: ClientId| format!("bot-{id}");
        m.heard = vec![(side(-30.0, -20.0), true), (side(10.0, 14.0), false)];
        let shot = |fov: f32, size| Shot {
            view: View::new(m.eye, m.yaw, m.pitch, fov, size),
            own: true,
            words: Words::All,
            hints: 30.0,
        };
        let pins = [
            Pin {
                at: side(-8.0, -14.0),
                text: "#7 bot-7".into(),
                how: How::Seen(PI),
            },
            Pin {
                at: side(-24.0, 15.0),
                text: "#4 8s ago".into(),
                how: How::Gone,
            },
            Pin {
                at: side(30.0, 6.0),
                text: "SMG fire 3s ago".into(),
                how: How::Heard,
            },
        ];
        let me = Some((at, m.yaw));
        f.model();
        for (n, go) in [
            ("eyes", 0),
            ("wide", 1),
            ("round", 2),
            ("above", 3),
            ("whole", 4),
        ] {
            let t = std::time::Instant::now();
            let img = match go {
                0 => look(&f, &m, &shot(90.0, (1280, 720)), &name).0,
                1 => look(&f, &m, &shot(140.0, (1536, 600)), &name).0,
                2 => look(&f, &m, &shot(360.0, (1536, 720)), &name).0,
                3 => above(&f, &m, at, 50.0, 900, me, &pins),
                _ => above(&f, &m, Vec3::ZERO, 200.0, 900, me, &pins),
            };
            let drawn = t.elapsed();
            let png = super::super::canvas::png(&img, 100_000);
            println!("{n}: {drawn:?}, {} KB, {:?}", png.len() / 1024, t.elapsed());
            std::fs::write(format!("{dir}/{n}.png"), png).unwrap();
        }
    }

    /// One bare picture from a given spot, to hold against the browser's:
    /// SPOT=seed,x,z,yaw,pitch SKETCHES=folder cargo test ... one_spot
    #[test]
    #[ignore = "writes a file"]
    fn one_spot() {
        let (Ok(dir), Ok(spot)) = (std::env::var("SKETCHES"), std::env::var("SPOT")) else {
            return;
        };
        let v: Vec<f32> = spot.split(',').map(|v| v.parse().unwrap()).collect();
        let f = Field::new(Map::generate(v[0] as u64));
        let mut m = moment(f.ground(v[1], v[2]) + Vec3::new(0.0, 1.6, 0.0), v[3]);
        m.pitch = v[4];
        let shot = Shot {
            view: View::new(m.eye, m.yaw, m.pitch, 90.0, (960, 540)),
            ..plain(&m)
        };
        let (img, _) = look(&f, &m, &shot, &nobody);
        std::fs::write(
            format!("{dir}/spot.png"),
            super::super::canvas::png(&img, 100_000),
        )
        .unwrap();
    }

    #[test]
    fn the_whole_field_can_be_drawn_from_anywhere() {
        let f = Field::new(Map::generate(2026));
        let ring = RingState {
            x: 10.0,
            z: -20.0,
            r: 60.0,
            nx: 5.0,
            nz: 0.0,
            nr: 30.0,
            t: 20.0,
            shrinking: false,
            dps: 2.0,
            stage: 2,
        };
        for (k, s) in f.map.spawns.iter().enumerate().step_by(12) {
            let mut m = moment(*s + Vec3::new(0.0, 1.6, 0.0), k as f32);
            m.pitch = [-1.3, 0.0, 1.3][k % 3];
            m.ring = Some(ring.clone());
            m.blasts = vec![(*s, 0.2)];
            m.grenades = vec![*s];
            m.streaks = vec![Streak {
                at: m.now,
                by: 1,
                from: m.eye,
                to: m.eye + Vec3::from_angles(k as f32, 0.0) * 50.0,
                vel: Vec3::from_angles(k as f32, 0.0) * [880.0, 0.0][k % 2],
                shell: k % 3 == 0,
            }];
            m.people = vec![figure(1, *s), figure(2, *s + Vec3::new(1.0, 0.0, 1.0))];
            m.tanks = vec![TankState {
                id: 0,
                x: s.x + 3.0,
                y: s.y,
                z: s.z,
                yaw: 1.0,
                aim: 2.0,
                pitch: 0.1,
                hp: 400.0,
                driver: None,
                reload: -1.0,
            }];
            let shot = Shot {
                words: Words::All,
                ..plain(&m)
            };
            let (img, _) = look(&f, &m, &shot, &nobody);
            let sky = img.px.iter().filter(|p| **p == [0x8e, 0xc5, 0xf5]).count();
            assert!(sky < img.px.len(), "nothing drawn");
            let pins = [Pin {
                at: *s,
                text: "#2".into(),
                how: How::Gone,
            }];
            above(&f, &m, *s, 50.0, 200, Some((*s, 0.3)), &pins);
        }
    }
}
