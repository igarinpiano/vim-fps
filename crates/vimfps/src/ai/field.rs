//! The field as an AI player reads it: compass bearings, places with names
//! (buildings, hilltops), ways to walk or drive, spots out of sight, and a
//! chart drawn in characters. One per map, shared by all AI players on it.
//!
//! An AI is given `x` east and `y` north of the middle (metres), and bearings
//! as on the compass: 0 north, 90 east. (The game's own z runs south.)

use super::canvas::Image;
use super::scene::Model;
use std::sync::{Arc, Mutex, OnceLock};
use vimfps_core::map::{BoxKind, Map};
use vimfps_core::math::Vec3;
use vimfps_core::nav::NavGrid;
use vimfps_core::sim::TANK_RADIUS;

/// Degrees clockwise from north of a direction on the ground.
pub fn bearing(d: Vec3) -> f32 {
    d.x.atan2(-d.z).to_degrees().rem_euclid(360.0)
}

/// The way a bearing points on the ground (length 1).
pub fn heading(deg: f32) -> Vec3 {
    let a = deg.to_radians();
    Vec3::new(a.sin(), 0.0, -a.cos())
}

/// The game's yaw for a bearing, and back.
pub fn yaw_of(deg: f32) -> f32 {
    vimfps_core::math::wrap_angle(-deg.to_radians())
}

pub fn bearing_of(yaw: f32) -> f32 {
    (-yaw.to_degrees()).rem_euclid(360.0)
}

const POINTS: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/// The nearest of the eight points of the compass.
pub fn point(deg: f32) -> &'static str {
    POINTS[((deg / 45.0).round() as usize) % 8]
}

/// "N", "ne", "135", "135°": degrees.
pub fn parse_bearing(s: &str) -> Option<f32> {
    let s = s.trim().trim_end_matches('°');
    if let Some(i) = POINTS.iter().position(|p| p.eq_ignore_ascii_case(s)) {
        return Some(i as f32 * 45.0);
    }
    s.parse::<f32>()
        .ok()
        .filter(|d| d.is_finite() && d.abs() <= 720.0)
        .map(|d| d.rem_euclid(360.0))
}

/// A place with a name on the chart: "B3" a building, "H1" a hilltop.
#[derive(Debug, Clone)]
pub struct Place {
    pub name: String,
    pub pos: Vec3,
    /// A building's size, and its doors.
    pub size: Option<(f32, f32)>,
    pub doors: Vec<Vec3>,
}

pub struct Field {
    pub map: Map,
    foot: OnceLock<NavGrid>,
    tank: OnceLock<NavGrid>,
    places: OnceLock<Vec<Place>>,
    model: OnceLock<Model>,
    /// The field from above as it was asked for of late: which part, and how
    /// large.
    above: Mutex<Vec<(Part, Arc<Image>)>>,
}

/// The middle, how far it goes each way, and how many points across.
type Part = (Vec3, f32, usize);

impl Field {
    pub fn new(map: Map) -> Field {
        Field {
            map,
            foot: OnceLock::new(),
            tank: OnceLock::new(),
            places: OnceLock::new(),
            model: OnceLock::new(),
            above: Mutex::default(),
        }
    }

    /// Where someone on foot fits, and where a tank does.
    pub fn foot(&self) -> &NavGrid {
        self.foot.get_or_init(|| NavGrid::build(&self.map))
    }

    pub fn tank(&self) -> &NavGrid {
        self.tank
            .get_or_init(|| NavGrid::build_for(&self.map, TANK_RADIUS + 0.15))
    }

    /// The field as shapes, to be drawn.
    pub fn model(&self) -> &Model {
        self.model.get_or_init(|| Model::new(&self.map))
    }

    /// The field from above, without anybody on it (scene::still). Most ask for
    /// all of it: that is painted once.
    pub fn seen_from_above(&self, mid: Vec3, r: f32, size: usize) -> Arc<Image> {
        const MANY: usize = 4;
        let part = (mid, r, size);
        let mut all = super::lock(&self.above);
        let img = match all.iter().position(|a| a.0 == part) {
            Some(i) => all.remove(i).1,
            None => {
                // (Others need not wait meanwhile.)
                drop(all);
                let img = Arc::new(super::scene::still(&self.map, mid, r, size));
                all = super::lock(&self.above);
                all.truncate(MANY - 1);
                img
            }
        };
        // (The one asked for last comes first.)
        all.insert(0, (part, img.clone()));
        img
    }

    /// The point at (x, z) on the ground, inside the fence.
    pub fn ground(&self, x: f32, z: f32) -> Vec3 {
        let lim = self.map.half - 1.0;
        let (x, z) = (x.clamp(-lim, lim), z.clamp(-lim, lim));
        Vec3::new(x, self.map.height(x, z), z)
    }

    pub fn places(&self) -> &[Place] {
        self.places.get_or_init(|| {
            let mut out = self.buildings();
            out.extend(self.hills());
            out
        })
    }

    pub fn place(&self, name: &str) -> Option<&Place> {
        self.places()
            .iter()
            .find(|p| p.name.eq_ignore_ascii_case(name.trim()))
    }

    /// The building a point is in.
    pub fn inside(&self, p: Vec3) -> Option<&Place> {
        self.places().iter().find(|b| {
            b.size.is_some_and(|(w, d)| {
                (b.pos.x - p.x).abs() < w / 2.0 && (b.pos.z - p.z).abs() < d / 2.0
            })
        })
    }

    /// Buildings, by their roofs, from the north-west on; a door is where
    /// one can walk through a wall.
    fn buildings(&self) -> Vec<Place> {
        let mut roofs: Vec<_> = self
            .map
            .solids
            .iter()
            .filter(|s| s.kind == BoxKind::Roof)
            .map(|s| s.aabb)
            .collect();
        roofs.sort_by(|a, b| {
            let row = |v: f32| (v / 60.0).floor() as i32;
            (row(a.min.z), a.min.x)
                .partial_cmp(&(row(b.min.z), b.min.x))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let grid = self.foot();
        roofs
            .iter()
            .enumerate()
            .map(|(i, r)| {
                let (cx, cz) = ((r.min.x + r.max.x) / 2.0, (r.min.z + r.max.z) / 2.0);
                let (w, d) = (r.max.x - r.min.x, r.max.z - r.min.z);
                let mut doors = Vec::new();
                for (a, b) in [
                    ((r.min.x, r.min.z + 0.2), (r.max.x, r.min.z + 0.2)),
                    ((r.min.x, r.max.z - 0.2), (r.max.x, r.max.z - 0.2)),
                    ((r.min.x + 0.2, r.min.z), (r.min.x + 0.2, r.max.z)),
                    ((r.max.x - 0.2, r.min.z), (r.max.x - 0.2, r.max.z)),
                ] {
                    let len = (b.0 - a.0).hypot(b.1 - a.1);
                    let steps = (len / 0.25) as usize;
                    let at = |k: usize| {
                        let t = k as f32 / steps.max(1) as f32;
                        self.ground(a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t)
                    };
                    let open: Vec<usize> = (2..steps.saturating_sub(1))
                        .filter(|k| grid.walkable(at(*k)))
                        .collect();
                    if let (Some(lo), Some(hi)) = (open.first(), open.last()) {
                        doors.push(at((lo + hi) / 2));
                    }
                }
                Place {
                    name: format!("B{}", i + 1),
                    pos: self.ground(cx, cz),
                    size: Some((w, d)),
                    doors,
                }
            })
            .collect()
    }

    /// The highest spots: tops of hills, the highest first.
    fn hills(&self) -> Vec<Place> {
        let n = self.map.grid;
        let at = |i: usize| -self.map.half + i as f32 * self.map.cell;
        let mut tops: Vec<Vec3> = Vec::new();
        for j in (0..n).step_by(2) {
            for i in (0..n).step_by(2) {
                let p = self.ground(at(i), at(j));
                if p.y > 3.0 && self.foot().walkable(p) {
                    tops.push(p);
                }
            }
        }
        tops.sort_by(|a, b| b.y.total_cmp(&a.y));
        let mut out: Vec<Vec3> = Vec::new();
        for t in tops {
            if out.len() < 10 && out.iter().all(|o| (*o - t).length_xz() > 45.0) {
                out.push(t);
            }
        }
        out.into_iter()
            .enumerate()
            .map(|(i, pos)| Place {
                name: format!("H{}", i + 1),
                pos,
                size: None,
                doors: Vec::new(),
            })
            .collect()
    }

    /// How many metres it is to walk from one point to another.
    pub fn walk(&self, a: Vec3, b: Vec3) -> Option<f32> {
        if self.foot().clear_line(a, b) {
            return Some((b - a).length_xz());
        }
        let path = self.foot().path(a, b)?;
        let mut len = 0.0;
        let mut at = a;
        for p in path {
            len += (p - at).length_xz();
            at = p;
        }
        Some(len)
    }

    /// Whether someone standing at `p` can be seen from any of these eyes.
    pub fn exposed(&self, p: Vec3, eyes: &[Vec3]) -> bool {
        let map = &self.map;
        eyes.iter().any(|e| {
            map.line_of_sight(*e, p + Vec3::new(0.0, 1.67, 0.0))
                || map.line_of_sight(*e, p + Vec3::new(0.0, 0.9, 0.0))
        })
    }

    /// The spot nearest to walk to that none of these eyes sees, within
    /// `reach` metres, and how far the walk is: on the far side of the rocks,
    /// walls, crates and trees around.
    pub fn cover(&self, from: Vec3, eyes: &[Vec3], reach: f32) -> Option<(Vec3, f32)> {
        let main = eyes.first()?;
        let grid = self.foot();
        let mut spots: Vec<(f32, Vec3)> = Vec::new();
        for s in &self.map.solids {
            if matches!(s.kind, BoxKind::Roof | BoxKind::Fence) {
                continue;
            }
            let b = &s.aabb;
            if b.distance_xz(from) > reach {
                continue;
            }
            let c = Vec3::new((b.min.x + b.max.x) / 2.0, 0.0, (b.min.z + b.max.z) / 2.0);
            let (hx, hz) = ((b.max.x - b.min.x) / 2.0, (b.max.z - b.min.z) / 2.0);
            let away = bearing(Vec3::new(c.x - main.x, 0.0, c.z - main.z));
            for turn in [0.0f32, 35.0, -35.0] {
                let d = heading(away + turn);
                // Out of the box along `d`, and a step more.
                let t = (hx / d.x.abs().max(1e-3)).min(hz / d.z.abs().max(1e-3)) + 0.85;
                let p = self.ground(c.x + d.x * t, c.z + d.z * t);
                let far = (p - from).length_xz();
                if far <= reach && grid.walkable(p) {
                    spots.push((far, p));
                }
            }
        }
        spots.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut best: Option<(Vec3, f32)> = None;
        let mut tried = 0;
        for (far, p) in spots.into_iter().take(90) {
            if best.is_some_and(|b| far >= b.1) || tried >= 4 {
                break;
            }
            if self.exposed(p, eyes) {
                continue;
            }
            tried += 1;
            if let Some(len) = self.walk(from, p)
                && len <= reach * 2.0
                && best.is_none_or(|b| len < b.1)
            {
                best = Some((p, len));
            }
        }
        best
    }

    /// How far one can walk from `p` toward each of the eight points of the
    /// compass before something is in the way (up to `max`).
    pub fn open_ground(&self, p: Vec3, max: f32) -> [f32; 8] {
        std::array::from_fn(|i| {
            let d = heading(i as f32 * 45.0);
            let mut t = 0.0;
            while t < max {
                let q = p + d * (t + 0.5);
                if q.x.abs() > self.map.half - 0.5
                    || q.z.abs() > self.map.half - 0.5
                    || (t > 0.5 && !self.foot().walkable(q))
                {
                    break;
                }
                t += 0.5;
            }
            t.min(max)
        })
    }
}

/// What to put on a chart over the ground, in order (later ones on top).
pub struct Mark {
    pub pos: Vec3,
    pub sign: char,
}

/// The ground around `centre`, `2 * cells + 1` characters square, each
/// `step` metres wide; north is up. With heights on the side it needs none:
/// a second chart gives them (`heights`).
pub fn chart(
    field: &Field,
    centre: Vec3,
    cells: i32,
    step: f32,
    marks: &[Mark],
    ring: Option<(f32, f32, f32)>,
) -> Vec<String> {
    let map = &field.map;
    let n = (cells * 2 + 1) as usize;
    let mut rows = vec![vec!['.'; n]; n];
    let cell = |x: f32, z: f32| -> Option<(usize, usize)> {
        let i = ((x - centre.x) / step).round() as i32 + cells;
        let j = ((z - centre.z) / step).round() as i32 + cells;
        ((0..n as i32).contains(&i) && (0..n as i32).contains(&j))
            .then_some((i as usize, j as usize))
    };
    for (j, row) in rows.iter_mut().enumerate() {
        for (i, c) in row.iter_mut().enumerate() {
            let x = centre.x + (i as i32 - cells) as f32 * step;
            let z = centre.z + (j as i32 - cells) as f32 * step;
            if x.abs() > map.half || z.abs() > map.half {
                *c = ' ';
            } else if let Some((cx, cz, r)) = ring
                && (x - cx).hypot(z - cz) > r
            {
                *c = '~';
            }
        }
    }
    // The biggest things last, so a wall is not hidden by a tree.
    let rank = |k: BoxKind| match k {
        BoxKind::Trunk => 0,
        BoxKind::Crate => 1,
        BoxKind::Rock => 2,
        BoxKind::Cover => 3,
        BoxKind::Wall => 4,
        _ => 9,
    };
    let mut solids: Vec<_> = map
        .solids
        .iter()
        .filter(|s| {
            rank(s.kind) < 9 && s.aabb.distance_xz(centre) < (cells as f32 + 1.0) * step * 1.5
        })
        .collect();
    solids.sort_by_key(|s| rank(s.kind));
    for s in solids {
        // The upper part of a window is over one's head or in the lower
        // part's cell already.
        let sign = match s.kind {
            BoxKind::Trunk => 't',
            BoxKind::Crate => 'c',
            BoxKind::Rock => 'o',
            BoxKind::Cover => '=',
            _ => '#',
        };
        let b = &s.aabb;
        let (w, d) = (b.max.x - b.min.x, b.max.z - b.min.z);
        let (nx, nz) = (
            (w / step * 2.0).ceil().max(1.0) as i32,
            (d / step * 2.0).ceil().max(1.0) as i32,
        );
        for a in 0..=nx {
            for e in 0..=nz {
                let x = b.min.x + w * a as f32 / nx as f32;
                let z = b.min.z + d * e as f32 / nz as f32;
                if let Some((i, j)) = cell(x, z) {
                    rows[j][i] = sign;
                }
            }
        }
    }
    for b in field.places().iter().filter(|p| p.size.is_some()) {
        for door in &b.doors {
            if let Some((i, j)) = cell(door.x, door.z) {
                rows[j][i] = '/';
            }
        }
    }
    for m in marks {
        if let Some((i, j)) = cell(m.pos.x, m.pos.z) {
            rows[j][i] = m.sign;
        }
    }
    rows.into_iter().map(|r| r.into_iter().collect()).collect()
}

/// The heights of the same ground, a digit for every 1.5 m above the lowest
/// spot of the field ('9' and above the same), every second cell.
pub fn heights(field: &Field, centre: Vec3, cells: i32, step: f32) -> Vec<String> {
    let map = &field.map;
    (-cells..=cells)
        .step_by(2)
        .map(|j| {
            (-cells..=cells)
                .step_by(2)
                .map(|i| {
                    let (x, z) = (centre.x + i as f32 * step, centre.z + j as f32 * step);
                    if x.abs() > map.half || z.abs() > map.half {
                        ' '
                    } else {
                        let h = ((map.height(x, z) + 1.5) / 1.5).clamp(0.0, 9.0) as u32;
                        char::from_digit(h, 10).unwrap_or('9')
                    }
                })
                .collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bearings() {
        assert_eq!(bearing(Vec3::new(0.0, 0.0, -1.0)), 0.0);
        assert_eq!(bearing(Vec3::new(1.0, 0.0, 0.0)), 90.0);
        assert_eq!(point(bearing(Vec3::new(-1.0, 0.0, 1.0))), "SW");
        assert_eq!(point(359.0), "N");
        assert_eq!(parse_bearing("ne"), Some(45.0));
        assert_eq!(parse_bearing("-90"), Some(270.0));
        assert_eq!(parse_bearing("up"), None);
        for deg in [0.0f32, 45.0, 135.0, 300.0] {
            // Looking along a bearing, one walks along it.
            let d = Vec3::from_angles(yaw_of(deg), 0.0);
            assert!((bearing(d) - deg).abs() < 0.01, "{deg}");
            assert!((bearing_of(yaw_of(deg)) - deg).abs() < 0.01);
            assert!((heading(deg) - d).length() < 1e-4);
        }
    }

    #[test]
    fn buildings_have_doors_one_can_walk_in_by() {
        let f = Field::new(Map::generate(7));
        let b: Vec<&Place> = f.places().iter().filter(|p| p.size.is_some()).collect();
        assert!(b.len() >= 15, "{} buildings", b.len());
        for p in &b {
            assert!(p.doors.len() >= 2, "{} has {:?}", p.name, p.doors);
            assert!(f.inside(p.pos).is_some_and(|q| q.name == p.name));
        }
        assert!(f.place("h1").is_some_and(|h| h.pos.y > 3.0));
        assert!(f.place("B99").is_none());
    }

    #[test]
    fn cover_is_out_of_sight() {
        let f = Field::new(Map::generate(3));
        let mut found = 0;
        for s in f.map.spawns.iter().take(12) {
            let eye = f.ground(s.x + 30.0, s.z + 10.0) + Vec3::new(0.0, 1.6, 0.0);
            if let Some((p, len)) = f.cover(*s, &[eye], 40.0) {
                found += 1;
                assert!(!f.exposed(p, &[eye]));
                assert!(f.foot().walkable(p));
                assert!(len >= (p - *s).length_xz() - 0.01);
            }
        }
        assert!(found >= 8, "cover near {found} of 12 places");
    }

    #[test]
    fn a_chart_shows_walls_and_marks() {
        let f = Field::new(Map::generate(7));
        let b = f.place("B1").unwrap().clone();
        let marks = [Mark {
            pos: b.pos,
            sign: '@',
        }];
        let rows = chart(&f, b.pos, 10, 2.0, &marks, None);
        assert_eq!(rows.len(), 21);
        assert!(rows.iter().all(|r| r.chars().count() == 21));
        assert_eq!(rows[10].chars().nth(10), Some('@'));
        let all = rows.concat();
        assert!(
            all.contains('#') && all.contains('/'),
            "{}",
            rows.join("\n")
        );
        assert_eq!(heights(&f, b.pos, 10, 2.0).len(), 11);
    }
}
