//! The body of an AI player: its hands (how soon it reacts, how fast it
//! turns, how steadily it aims) and its feet (the way to a place, round what
//! stands between).

use super::field::Field;
use vimfps_core::ClientId;
use vimfps_core::math::{Vec3, wrap_angle};
use vimfps_core::nav::{BUDGET, NavGrid};
use vimfps_core::protocol::TankState;
use vimfps_core::rng::Rng;
use vimfps_core::sim::{GRAVITY, TANK_RADIUS, throw_speed};
use vimfps_core::weapons::{GRENADE_FUSE, Gun};

/// How good the hands are. The levels are a bot's 1..=5; what an AI player
/// makes of them (where to be, whom to take on, with what) is the AI's.
#[derive(Debug, Clone, Copy)]
pub struct Hands {
    /// Seconds before it fires at someone new (plus distance / 250).
    pub react: f32,
    /// How fast it turns (rad/s).
    pub turn: f32,
    /// How far off it aims, right after turning to someone and once it has
    /// settled (rad), and how long settling takes (s).
    pub rough: f32,
    pub fine: f32,
    pub settle: f32,
    /// Aims ahead of moving targets and over the bullet's drop.
    pub lead: bool,
}

pub fn hands(level: u8) -> Hands {
    let h = |react, turn, rough, fine, settle, lead| Hands {
        react,
        turn,
        rough,
        fine,
        settle,
        lead,
    };
    match level.clamp(1, 5) {
        1 => h(0.9, 1.6, 0.075, 0.035, 1.4, false),
        2 => h(0.6, 2.2, 0.050, 0.022, 1.2, false),
        3 => h(0.4, 3.0, 0.034, 0.014, 1.0, true),
        4 => h(0.28, 4.2, 0.022, 0.008, 0.8, true),
        _ => h(0.18, 6.0, 0.012, 0.003, 0.6, true),
    }
}

impl Hands {
    /// How far off a fight is aimed on the whole (rad): it is over before the
    /// aim has settled.
    pub fn usual(&self) -> f32 {
        (self.rough + self.fine) / 2.0
    }

    /// About how long it takes to kill someone unhurt with a gun (s): by how
    /// much of what it fires lands on a body that far away, aimed `off` (rad).
    pub fn time_to_kill(&self, gun: Gun, dist: f32, off: f32) -> f32 {
        let st = gun.stats();
        let d = dist.max(1.0);
        // From the hip up close, down the sights beyond.
        let scatter = if d < hip_range(gun) {
            st.spread_hip * 1.3
        } else {
            st.spread_scope
        };
        let off = off + scatter.to_radians();
        let body = 4.0 * (0.33 / d) * (0.75 / d);
        let lands = (body / (std::f32::consts::PI * off * off)).min(1.0);
        let one = gun.damage_at(d, false) * st.pellets as f32 * lands;
        ((100.0 / one).max(1.0) - 1.0) * st.interval
    }
}

/// Nearer than this a gun is fired from the hip, walking (m).
pub fn hip_range(gun: Gun) -> f32 {
    match gun {
        Gun::Sg => 9.0,
        Gun::Smg => 8.0,
        Gun::Ar => 5.5,
        Gun::Sr => 0.0,
    }
}

/// Aiming at someone: off by a little, less the longer it lasts.
#[derive(Debug, Clone, Default)]
pub struct Aim {
    pub on: Option<ClientId>,
    /// Until it reacts.
    pub wait: f32,
    /// How far off it is now (rad), and which way (of length up to 1).
    pub size: f32,
    way: (f32, f32),
    next: (f32, f32),
    turn: f32,
}

impl Aim {
    /// One moment more of aiming at `id` (`dist` metres away, crossing the
    /// view at `across` rad/s). How far to aim off: (yaw, pitch).
    pub fn at(
        &mut self,
        id: ClientId,
        dist: f32,
        across: f32,
        h: &Hands,
        rng: &mut Rng,
        dt: f32,
    ) -> (f32, f32) {
        if self.on != Some(id) {
            self.on = Some(id);
            self.wait = h.react + dist / 250.0;
            self.size = h.rough;
            self.turn = 0.0;
        }
        self.wait -= dt;
        // It settles, less well on someone who crosses the view.
        let floor = h.fine * (1.0 + (across.abs() * 2.0).min(3.0));
        self.size += (floor - self.size) * (1.0 - (-dt / h.settle).exp());
        self.turn -= dt;
        if self.turn <= 0.0 {
            self.turn = 0.35;
            self.next = loop {
                let p = (rng.range(-1.0, 1.0), rng.range(-1.0, 1.0));
                if p.0.hypot(p.1) <= 1.0 {
                    break p;
                }
            };
        }
        let k = (dt / 0.12).min(1.0);
        self.way.0 += (self.next.0 - self.way.0) * k;
        self.way.1 += (self.next.1 - self.way.1) * k;
        (self.way.0 * self.size, self.way.1 * self.size * 0.7)
    }

    pub fn rest(&mut self) {
        self.on = None;
    }
}

/// Where a walk stands.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Way {
    /// Which way to go now (length 1, or 0 when there).
    pub dir: Vec3,
    /// Metres left to walk.
    pub left: f32,
    pub there: bool,
    /// No way was found.
    pub lost: bool,
}

/// Follows a route over the field.
#[derive(Debug, Clone, Default)]
pub struct Walker {
    path: Vec<Vec3>,
    to: Option<Vec3>,
    /// Until it plans anew.
    plan: f32,
    lost: bool,
    /// Whether it gets anywhere: where it was a moment ago.
    mark: Vec3,
    mark_t: f32,
    /// Stepping aside for so long, this way.
    aside: f32,
    aside_dir: Vec3,
}

impl Walker {
    pub fn stop(&mut self) {
        self.path.clear();
        self.to = None;
        self.mark_t = 0.0;
        self.aside = 0.0;
    }

    /// One moment of the way from `pos` to `goal` (there: within `near`).
    #[allow(clippy::too_many_arguments)]
    pub fn go(
        &mut self,
        grid: &NavGrid,
        pos: Vec3,
        goal: Vec3,
        near: f32,
        tanks: &[(Vec3, f32)],
        rng: &mut Rng,
        dt: f32,
    ) -> Way {
        let flat = |v: Vec3| Vec3::new(v.x, 0.0, v.z);
        let straight = flat(goal - pos);
        if straight.length_xz() <= near {
            self.stop();
            return Way {
                dir: Vec3::ZERO,
                left: 0.0,
                there: true,
                lost: false,
            };
        }
        self.plan -= dt;
        let moved = self.to.is_none_or(|t| (t - goal).length_xz() > 1.5);
        if moved || self.path.is_empty() || self.plan <= 0.0 {
            self.to = Some(goal);
            self.plan = 3.0;
            self.lost = false;
            self.path = if grid.clear_line(pos, goal) {
                vec![goal]
            } else {
                match grid.path(pos, goal, BUDGET) {
                    Some(p) => p,
                    None => {
                        self.lost = true;
                        vec![goal]
                    }
                }
            };
        }
        // On to the farthest corner already in reach.
        while self.path.len() > 1
            && ((self.path[0] - pos).length_xz() < 0.7 || grid.clear_line(pos, self.path[1]))
        {
            self.path.remove(0);
        }
        let mut left = 0.0;
        let mut at = pos;
        for p in &self.path {
            left += (*p - at).length_xz();
            at = *p;
        }
        // Not getting anywhere: a step aside, then a new plan.
        self.mark_t += dt;
        if self.mark_t >= 0.7 {
            if (pos - self.mark).length_xz() < 0.6 && self.aside <= 0.0 {
                self.aside = rng.range(0.3, 0.7);
                let d = straight.normalize();
                let s = if rng.chance(0.5) { 1.0 } else { -1.0 };
                self.aside_dir = Vec3::new(-d.z * s, 0.0, d.x * s);
                self.plan = 0.0;
            }
            self.mark = pos;
            self.mark_t = 0.0;
        }
        let mut dir = flat(self.path[0] - pos).normalize();
        if self.aside > 0.0 {
            self.aside -= dt;
            dir = (self.aside_dir + dir * 0.4).normalize();
        }
        // Round a tank in the way (it is on no map).
        for (t, room) in tanks {
            let to = flat(*t - pos);
            let d = to.length_xz();
            if d < *room && d > 0.05 && to.dot(dir) > 0.0 && (goal - *t).length_xz() > *room {
                let n = to * (1.0 / d);
                let side = Vec3::new(-n.z, 0.0, n.x);
                let s = if side.dot(dir) >= 0.0 { 1.0 } else { -1.0 };
                dir = (side * s - n * 0.25).normalize();
            }
        }
        Way {
            dir,
            left,
            there: false,
            lost: self.lost,
        }
    }
}

/// How close a walker may pass by a tank's middle.
pub const ROUND_TANK: f32 = TANK_RADIUS + 1.1;

/// The keys that move one along `dir` while looking along `yaw`:
/// (left/right, back/forward).
pub fn keys(yaw: f32, dir: Vec3) -> (i8, i8) {
    if dir.length_xz() < 1e-3 {
        return (0, 0);
    }
    let f = dir.x * -yaw.sin() + dir.z * -yaw.cos();
    let r = dir.x * yaw.cos() + dir.z * -yaw.sin();
    const WAYS: [(i8, i8); 8] = [
        (0, 1),
        (1, 1),
        (1, 0),
        (1, -1),
        (0, -1),
        (-1, -1),
        (-1, 0),
        (-1, 1),
    ];
    let i = (r.atan2(f) / std::f32::consts::FRAC_PI_4).round() as i32;
    WAYS[i.rem_euclid(8) as usize]
}

/// The yaw and pitch from `eye` to `to`.
pub fn look_at(eye: Vec3, to: Vec3) -> (f32, f32) {
    let d = to - eye;
    ((-d.x).atan2(-d.z), d.y.atan2(d.length_xz()))
}

/// Turns `from` toward `to` by at most `step`.
pub fn turn(from: f32, to: f32, step: f32) -> f32 {
    wrap_angle(from + wrap_angle(to - from).clamp(-step, step))
}

/// Where to look, and how hard to throw, for a grenade to go off as close to
/// `at` as it can: (yaw, pitch, power, how far off it will be). The flight
/// is the game's own: up a little, bouncing off the ground and the walls.
pub fn throw_at(field: &Field, eye: Vec3, at: Vec3, vel: Vec3) -> Option<(f32, f32, u32, f32)> {
    let (yaw, _) = look_at(eye, at);
    let mut best: Option<(f32, f32, u32, f32)> = None;
    for power in 1..=5u32 {
        for k in 0..9 {
            let pitch = -0.35 + k as f32 * 0.13;
            let end = flight(field, eye, yaw, pitch, power, vel);
            let off = (end - at).length();
            if best.is_none_or(|b| off < b.3) {
                best = Some((yaw, pitch, power, off));
            }
        }
    }
    best
}

fn flight(field: &Field, eye: Vec3, yaw: f32, pitch: f32, power: u32, vel: Vec3) -> Vec3 {
    let map = &field.map;
    let dir = Vec3::from_angles(yaw, (pitch + 0.25).min(1.5));
    let mut p = eye + dir * 0.5;
    let mut v = dir * throw_speed(power) + Vec3::new(vel.x, 0.0, vel.z);
    let near: Vec<_> = map
        .solids
        .iter()
        .map(|s| s.aabb)
        .filter(|b| b.distance_xz(eye) < 45.0)
        .collect();
    let inside = |q: Vec3| near.iter().any(|b| b.contains(q));
    let dt = 1.0 / 40.0;
    let mut t = 0.0;
    while t < GRENADE_FUSE {
        t += dt;
        v.y -= GRAVITY * dt;
        let mut n = p + v * dt;
        let ground = map.height(n.x, n.z) + 0.08;
        if n.y < ground {
            n.y = ground;
            v = Vec3::new(v.x * 0.7, -v.y * 0.35, v.z * 0.7);
        }
        if inside(n) {
            if inside(Vec3::new(n.x, p.y, p.z)) {
                n.x = p.x;
                v.x *= -0.4;
            }
            if inside(Vec3::new(n.x, p.y, n.z)) {
                n.z = p.z;
                v.z *= -0.4;
            }
            if inside(n) {
                n.y = p.y;
                v.y *= -0.3;
            }
        }
        p = n;
    }
    p
}

/// The tanks a walker has to go round (not the one it wants to get into).
pub fn obstacles(tanks: &[TankState], but: Option<u32>) -> Vec<(Vec3, f32)> {
    tanks
        .iter()
        .filter(|t| Some(t.id) != but)
        .map(|t| (Vec3::new(t.x, t.y, t.z), ROUND_TANK))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::field::{heading, yaw_of};
    use vimfps_core::map::Map;

    #[test]
    fn keys_for_every_way() {
        for (face, way, want) in [
            (0.0, 0.0, (0, 1)),
            (0.0, 90.0, (1, 0)),
            (0.0, 180.0, (0, -1)),
            (90.0, 0.0, (-1, 0)),
            (45.0, 90.0, (1, 1)),
            (270.0, 45.0, (1, -1)),
        ] {
            assert_eq!(keys(yaw_of(face), heading(way)), want, "{face} {way}");
        }
        assert_eq!(keys(1.0, Vec3::ZERO), (0, 0));
    }

    #[test]
    fn the_gun_for_the_distance() {
        let best = |level: u8, d: f32| {
            let h = hands(level);
            Gun::ALL
                .into_iter()
                .min_by(|a, b| {
                    let t = |g: Gun| h.time_to_kill(g, d, h.usual());
                    t(*a).total_cmp(&t(*b))
                })
                .unwrap()
        };
        assert_eq!(best(3, 3.0), Gun::Sg);
        assert_eq!(best(3, 40.0), Gun::Ar);
        // A sniper's rifle is for steady hands.
        assert_eq!(best(5, 120.0), Gun::Sr);
        assert_eq!(best(3, 80.0), Gun::Ar);
    }

    #[test]
    fn aim_settles() {
        let mut rng = Rng::new(1);
        let h = hands(4);
        let mut a = Aim::default();
        let mut worst = [0.0f32; 2];
        for i in 0..240 {
            let (y, p) = a.at(7, 50.0, 0.0, &h, &mut rng, 1.0 / 60.0);
            let off = y.hypot(p);
            let half = usize::from(i >= 180);
            worst[half] = worst[half].max(off);
        }
        assert!(worst[1] < worst[0], "{worst:?}");
        assert!(worst[1] <= h.fine * 1.3, "{worst:?}");
        assert!(a.wait < 0.0);
        for l in 1..5 {
            assert!(hands(l).react > hands(l + 1).react);
            assert!(hands(l).fine > hands(l + 1).fine);
        }
    }

    #[test]
    fn a_grenade_lands_near_what_it_is_thrown_at() {
        let mut m = Map::generate(1);
        m.heights.iter_mut().for_each(|h| *h = 0.0);
        let _ = m.top.take();
        m.solids.clear();
        let f = Field::new(m);
        let eye = Vec3::new(0.0, 1.6, 0.0);
        for d in [10.0f32, 15.0, 20.0, 26.0] {
            let at = heading(70.0) * d;
            let (_, _, power, off) = throw_at(&f, eye, at, Vec3::ZERO).unwrap();
            assert!(off < 3.0, "{d} m: off by {off} m at power {power}");
        }
    }

    #[test]
    fn a_walker_gets_there() {
        let f = Field::new(Map::generate(7));
        let mut rng = Rng::new(5);
        let (from, to) = (f.map.spawns[0], f.map.spawns[9]);
        let mut w = Walker::default();
        let mut p = from;
        let mut there = false;
        for _ in 0..60 * 120 {
            let way = w.go(f.foot(), p, to, 1.0, &[], &mut rng, 1.0 / 60.0);
            assert!(!way.lost);
            if way.there {
                there = true;
                break;
            }
            p = f.map.slide(p, way.dir * (6.0 / 60.0));
        }
        assert!(there, "ended {} m away", (to - p).length_xz());
    }
}
