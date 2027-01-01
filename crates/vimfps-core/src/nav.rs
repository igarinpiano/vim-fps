//! Walking routes for bots. The field as a grid of 0.5 m cells, each either
//! free (a player standing at its centre touches nothing) or not; a search
//! over it finds the shortest way round walls, out through a building's door,
//! past rocks and crates. Built once per map.
//!
//! The search is a jump point search (Harabor and Grastien): of the many
//! ways over open ground that are as long it follows one, and it goes along
//! a row of cells 64 at a time. So it looks at hundreds of cells where
//! looking at them all would take 100,000, for a way as short.
//!
//! A grid is for something of one width: there is one for who is on foot, and
//! one for tanks (which do not fit through doors).

use crate::index::Boxes;
use crate::map::{Map, PLAYER_RADIUS, STEP};
use crate::math::{Aabb, Vec3};
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::f32::consts::SQRT_2;
use std::ops::ControlFlow;

/// Cell size (m). The cells a wall blocks (its 0.4 m and a player's
/// clearance either side) are at least two deep, so nothing between two free
/// cells side by side is ever in the way. A door (2.2 m) leaves 1.3 m of
/// free centres: two cells or more.
const CELL: f32 = 0.5;
/// A little more than a player's radius, so routes keep off the walls.
const CLEAR: f32 = PLAYER_RADIUS + 0.05;
/// Straight lines may pass this much nearer than the cells do (m).
const CLOSER: f32 = 0.03;
/// How far ahead of a corner the next one is looked for (cells).
const AHEAD: usize = 160;

/// Cells in rows, a bit for each free one.
#[derive(Clone)]
struct Bits {
    /// Words to a row.
    wide: usize,
    all: Vec<u64>,
}

impl Bits {
    fn new(n: usize) -> Bits {
        let wide = n.div_ceil(64);
        Bits {
            wide,
            all: vec![0; wide * n],
        }
    }

    fn set(&mut self, i: usize, row: usize) {
        self.all[row * self.wide + i / 64] |= 1 << (i % 64);
    }

    fn get(&self, i: usize, row: usize) -> bool {
        self.all[row * self.wide + i / 64] >> (i % 64) & 1 == 1
    }

    /// Along a row from cell `i` on (or back): the next one where a way may
    /// have to turn (the goal, or one just past something at its side).
    /// None: nothing of the kind before the way is blocked.
    fn jump(&self, i: usize, row: usize, on: bool, goal: Option<usize>) -> Option<usize> {
        let line = |r: usize| &self.all[r * self.wide..][..self.wide];
        // (The cells around the field are never free, so there are always
        // rows on both sides, and an end.)
        let (here, sides) = (line(row), [line(row - 1), line(row + 1)]);
        let mut w = i / 64;
        let mut mask = if on {
            !0u64 << (i % 64) << 1
        } else {
            !(!0u64 << (i % 64))
        };
        loop {
            let mut stop = !here[w];
            for s in sides {
                // Free there, and not at the cell before.
                let before = if on {
                    s[w] << 1 | if w > 0 { s[w - 1] >> 63 } else { 0 }
                } else {
                    s[w] >> 1 | s.get(w + 1).map_or(0, |next| next << 63)
                };
                stop |= s[w] & !before;
            }
            if let Some(g) = goal
                && g / 64 == w
            {
                stop |= 1 << (g % 64);
            }
            stop &= mask;
            if stop != 0 {
                let bit = if on {
                    stop.trailing_zeros()
                } else {
                    63 - stop.leading_zeros()
                };
                return (here[w] >> bit & 1 == 1).then_some(w * 64 + bit as usize);
            }
            mask = !0;
            w = if on { w + 1 } else { w.checked_sub(1)? };
            if w == self.wide {
                return None;
            }
        }
    }
}

#[derive(Clone)]
pub struct NavGrid {
    n: usize,
    half: f32,
    clear: f32,
    /// The free cells by rows (along x), and the same by columns (along z).
    rows: Bits,
    cols: Bits,
    /// What is in the way, each as much wider as the walker needs: whose
    /// middle stays out of these touches nothing.
    walls: Boxes,
}

/// A cell the search has got to.
struct Node {
    cell: u32,
    /// How far it is from the start (cells), from which node, and which way
    /// it was come by.
    far: f32,
    from: u32,
    way: (i32, i32),
    done: bool,
}

/// What a search writes down, kept for the next one.
#[derive(Default)]
struct Notes {
    nodes: Vec<Node>,
    /// For each cell, which node it is, if that one says so as well. (Like
    /// this nothing has to be wiped.)
    node_of: Vec<u32>,
    open: BinaryHeap<Reverse<(u32, u32)>>,
}

thread_local!(static NOTES: RefCell<Notes> = RefCell::default());

impl NavGrid {
    /// For someone on foot.
    pub fn build(map: &Map) -> NavGrid {
        NavGrid::build_for(map, CLEAR)
    }

    /// For something that needs this much room around it (m).
    pub fn build_for(map: &Map, clear: f32) -> NavGrid {
        let n = ((map.half * 2.0) / CELL).ceil() as usize;
        let mut g = NavGrid {
            n,
            half: map.half,
            clear,
            rows: Bits::new(n),
            cols: Bits::new(n),
            walls: Boxes::new(std::iter::empty(), map.half),
        };
        let mut free = vec![true; n * n];
        let mut walls = Vec::new();
        // Each solid on the cells it can touch (as Map::blocked sees it).
        for s in &map.solids {
            let a = &s.aabb;
            let (i0, j0) = g.cell_xz(a.min.x - clear, a.min.z - clear);
            let (i1, j1) = g.cell_xz(a.max.x + clear, a.max.z + clear);
            let (mut low, mut high) = (f32::MAX, f32::MIN);
            for j in j0..=j1 {
                for i in i0..=i1 {
                    let (x, z) = g.centre(i, j);
                    let feet = map.height(x, z);
                    (low, high) = (low.min(feet), high.max(feet));
                    if x + clear > a.min.x
                        && x - clear < a.max.x
                        && z + clear > a.min.z
                        && z - clear < a.max.z
                        && a.min.y < feet + 1.7
                        && a.max.y > feet + STEP
                    {
                        free[j * n + i] = false;
                    }
                }
            }
            // (On a slope: if it is in the way anywhere around it.)
            if a.min.y < high + 1.75 && a.max.y > low + STEP - 0.05 {
                let r = Vec3::new(clear - CLOSER, 0.0, clear - CLOSER);
                let (min, max) = (a.min - r, a.max + r);
                walls.push(Aabb::new(
                    Vec3::new(min.x, -1.0, min.z),
                    Vec3::new(max.x, 1.0, max.z),
                ));
            }
        }
        // (The edge of the field is not free.)
        let edge = map.half - clear;
        for j in 1..n - 1 {
            for i in 1..n - 1 {
                let (x, z) = g.centre(i, j);
                if free[j * n + i] && x.abs() <= edge && z.abs() <= edge {
                    g.rows.set(i, j);
                    g.cols.set(j, i);
                }
            }
        }
        g.walls = Boxes::new(walls.into_iter(), map.half);
        g
    }

    fn centre(&self, i: usize, j: usize) -> (f32, f32) {
        (
            -self.half + (i as f32 + 0.5) * CELL,
            -self.half + (j as f32 + 0.5) * CELL,
        )
    }

    /// The cell a point is in (clamped onto the grid).
    fn cell_xz(&self, x: f32, z: f32) -> (usize, usize) {
        let f = |v: f32| (((v + self.half) / CELL).floor().max(0.0) as usize).min(self.n - 1);
        (f(x), f(z))
    }

    fn is_free(&self, i: usize, j: usize) -> bool {
        self.rows.get(i, j)
    }

    /// Whether the cell under `p` is free.
    pub fn walkable(&self, p: Vec3) -> bool {
        let (i, j) = self.cell_xz(p.x, p.z);
        self.is_free(i, j)
    }

    /// Whether one can walk straight from `a` to `b` and touch nothing. (Who
    /// stands against a wall can: along it, or away from it.)
    pub fn clear_line(&self, a: Vec3, b: Vec3) -> bool {
        let edge = self.half - self.clear + CLOSER;
        if b.x.abs() > edge || b.z.abs() > edge {
            return false;
        }
        let d = Vec3::new(b.x - a.x, 0.0, b.z - a.z);
        let len = d.length_xz();
        if len < 1e-4 {
            return true;
        }
        let (from, dir) = (Vec3::new(a.x, 0.0, a.z), d * (1.0 / len));
        let hit = self.walls.along(from, dir, len, |_, w| {
            let blocked = if w.contains(from) {
                // By the side that is the nearest.
                let out = [
                    (from.x - w.min.x, -dir.x),
                    (w.max.x - from.x, dir.x),
                    (from.z - w.min.z, -dir.z),
                    (w.max.z - from.z, dir.z),
                ];
                let side = out.into_iter().min_by(|a, b| a.0.total_cmp(&b.0));
                side.is_some_and(|(_, away)| away < 0.0)
            } else {
                w.ray(from, dir, len).is_some()
            };
            if blocked {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            }
        });
        hit.is_none()
    }

    /// The free cell nearest to `p` within `reach` cells (ring by ring;
    /// within a ring, by the distance from `p` itself, so a walker against a
    /// wall gets a cell on its own side).
    fn nearest_free(&self, p: Vec3, reach: usize) -> Option<(usize, usize)> {
        let (i, j) = self.cell_xz(p.x, p.z);
        if self.is_free(i, j) {
            return Some((i, j));
        }
        for r in 1..=reach as isize {
            let mut best: Option<((usize, usize), f32)> = None;
            for dj in -r..=r {
                for di in -r..=r {
                    if di.abs() != r && dj.abs() != r {
                        continue;
                    }
                    let (x, z) = (i as isize + di, j as isize + dj);
                    if x < 0 || z < 0 || x >= self.n as isize || z >= self.n as isize {
                        continue;
                    }
                    let (x, z) = (x as usize, z as usize);
                    let (cx, cz) = self.centre(x, z);
                    let d = (cx - p.x).hypot(cz - p.z);
                    if self.is_free(x, z) && best.is_none_or(|b| d < b.1) {
                        best = Some(((x, z), d));
                    }
                }
            }
            if let Some((c, _)) = best {
                return Some(c);
            }
        }
        None
    }

    /// A walking route from `from` to `to`: corner points to head for in
    /// turn, ending at `to` (or the free spot nearest to it). None when
    /// there is no way.
    pub fn path(&self, from: Vec3, to: Vec3) -> Option<Vec<Vec3>> {
        let start = self.nearest_free(from, 4)?;
        let goal_free = self.walkable(to);
        let goal = self.nearest_free(to, 16)?;
        let turns = NOTES.with_borrow_mut(|notes| self.search(notes, start, goal))?;
        // All the cells of the way, as points.
        let point = |(i, j): (i32, i32)| {
            let (x, z) = self.centre(i as usize, j as usize);
            Vec3::new(x, 0.0, z)
        };
        let mut at = turns[0];
        let mut pts = vec![point(at)];
        for next in &turns[1..] {
            let (di, dj) = ((next.0 - at.0).signum(), (next.1 - at.1).signum());
            while at != *next {
                at = (at.0 + di, at.1 + dj);
                pts.push(point(at));
            }
        }
        if goal_free && let Some(last) = pts.last_mut() {
            *last = Vec3::new(to.x, 0.0, to.z);
        }
        // Only the corners: from each point, on to the farthest one in a
        // straight free line (looking a limited way ahead).
        let mut out = Vec::new();
        let mut at = Vec3::new(from.x, 0.0, from.z);
        let mut i = 0;
        while i < pts.len() {
            let ahead = (i + 1..pts.len().min(i + AHEAD)).rev();
            let far = ahead
                .into_iter()
                .find(|k| self.clear_line(at, pts[*k]))
                .unwrap_or(i);
            at = pts[far];
            out.push(at);
            i = far + 1;
        }
        Some(out)
    }

    /// The shortest way over free cells, as the cells where it turns (and
    /// some between). Diagonal steps need both cells at their sides free.
    fn search(
        &self,
        notes: &mut Notes,
        start: (usize, usize),
        goal: (usize, usize),
    ) -> Option<Vec<(i32, i32)>> {
        let n = self.n;
        let Notes {
            nodes,
            node_of,
            open,
        } = notes;
        nodes.clear();
        open.clear();
        node_of.resize(n * n, 0);
        let (gi, gj) = (goal.0 as i32, goal.1 as i32);
        // How long the way is at the least, from here on.
        let left = |i: i32, j: i32| {
            let (di, dj) = (i.abs_diff(gi) as f32, j.abs_diff(gj) as f32);
            di.max(dj) + (SQRT_2 - 1.0) * di.min(dj)
        };
        let free = |i: i32, j: i32| self.is_free(i as usize, j as usize);
        let place = |cell: u32| ((cell as usize % n) as i32, (cell as usize / n) as i32);
        let mut reach = |nodes: &mut Vec<Node>,
                         open: &mut BinaryHeap<Reverse<(u32, u32)>>,
                         (i, j): (i32, i32),
                         far: f32,
                         from: u32,
                         way: (i32, i32)| {
            let cell = j as u32 * n as u32 + i as u32;
            let node = Node {
                cell,
                far,
                from,
                way,
                done: false,
            };
            let known = node_of[cell as usize];
            let id = match nodes.get_mut(known as usize) {
                Some(old) if old.cell == cell => {
                    if far >= old.far {
                        return;
                    }
                    *old = node;
                    known
                }
                _ => {
                    nodes.push(node);
                    nodes.len() as u32 - 1
                }
            };
            node_of[cell as usize] = id;
            open.push(Reverse((((far + left(i, j)) * 1000.0) as u32, id)));
        };
        let first = (start.0 as i32, start.1 as i32);
        reach(nodes, open, first, 0.0, 0, (0, 0));
        while let Some(Reverse((_, id))) = open.pop() {
            let node = &mut nodes[id as usize];
            if node.done {
                continue;
            }
            node.done = true;
            let (at, far, way) = (place(node.cell), node.far, node.way);
            if at == (gi, gj) {
                let mut turns = vec![at];
                let mut k = id;
                while k != 0 {
                    k = nodes[k as usize].from;
                    turns.push(place(nodes[k as usize].cell));
                }
                turns.reverse();
                return Some(turns);
            }
            let (i, j) = at;
            let mut go = |(di, dj): (i32, i32)| {
                if let Some(to) = self.leap(at, (di, dj), (gi, gj)) {
                    let steps = (to.0 - i).abs().max((to.1 - j).abs()) as f32;
                    let long = if di != 0 && dj != 0 { SQRT_2 } else { 1.0 };
                    reach(nodes, open, to, far + steps * long, id, (di, dj));
                }
            };
            // Only on, and round what was just passed at either side: any
            // other cell has a way as short that does not lead through here.
            match way {
                (0, 0) => {
                    for di in -1..=1 {
                        for dj in -1..=1 {
                            if (di, dj) != (0, 0) {
                                go((di, dj));
                            }
                        }
                    }
                }
                (di, 0) => {
                    go((di, 0));
                    for s in [-1, 1] {
                        if free(i, j + s) && !free(i - di, j + s) {
                            go((0, s));
                            go((di, s));
                        }
                    }
                }
                (0, dj) => {
                    go((0, dj));
                    for s in [-1, 1] {
                        if free(i + s, j) && !free(i + s, j - dj) {
                            go((s, 0));
                            go((s, dj));
                        }
                    }
                }
                (di, dj) => {
                    go((di, 0));
                    go((0, dj));
                    go((di, dj));
                }
            }
        }
        None
    }

    /// From a cell on in one direction, to the next one where a way may have
    /// to turn. None if there is none.
    fn leap(
        &self,
        (i, j): (i32, i32),
        (di, dj): (i32, i32),
        (gi, gj): (i32, i32),
    ) -> Option<(i32, i32)> {
        let along = |i: i32, j: i32| {
            let goal = (gj == j).then_some(gi as usize);
            let to = self.rows.jump(i as usize, j as usize, di > 0, goal)?;
            Some((to as i32, j))
        };
        let down = |i: i32, j: i32| {
            let goal = (gi == i).then_some(gj as usize);
            let to = self.cols.jump(j as usize, i as usize, dj > 0, goal)?;
            Some((i, to as i32))
        };
        if dj == 0 {
            return along(i, j);
        }
        if di == 0 {
            return down(i, j);
        }
        let free = |i: i32, j: i32| self.is_free(i as usize, j as usize);
        let (mut i, mut j) = (i, j);
        loop {
            if !(free(i + di, j) && free(i, j + dj) && free(i + di, j + dj)) {
                return None;
            }
            (i, j) = (i + di, j + dj);
            if (i, j) == (gi, gj) || along(i, j).is_some() || down(i, j).is_some() {
                return Some((i, j));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::map::{BoxKind, Solid};

    /// A flat field with one closed room (a door on its east side only).
    fn room_map() -> Map {
        let mut m = Map::generate(1);
        m.heights.iter_mut().for_each(|h| *h = 0.0);
        m.solids.clear();
        let mut wall = |x0: f32, z0: f32, x1: f32, z1: f32| {
            m.solids.push(Solid {
                kind: BoxKind::Wall,
                aabb: Aabb::new(Vec3::new(x0, -1.0, z0), Vec3::new(x1, 3.4, z1)),
            })
        };
        // 10 x 10 room from (-5, -5) to (5, 5); the door: x = 5, z -1.1..1.1.
        wall(-5.0, -5.0, 5.0, -4.6); // north
        wall(-5.0, 4.6, 5.0, 5.0); // south
        wall(-5.0, -5.0, -4.6, 5.0); // west
        wall(4.6, -5.0, 5.0, -1.1); // east, either side of the door
        wall(4.6, 1.1, 5.0, 5.0);
        m.changed();
        m
    }

    #[test]
    fn walls_are_not_free_and_the_door_is() {
        let m = room_map();
        let g = NavGrid::build(&m);
        assert!(!g.walkable(Vec3::new(-4.8, 0.0, 0.0)));
        assert!(g.walkable(Vec3::new(0.0, 0.0, 0.0)));
        assert!(g.walkable(Vec3::new(4.8, 0.0, 0.0)), "the door");
        assert!(!g.walkable(Vec3::new(4.8, 0.0, 3.0)));
        assert!(!g.clear_line(Vec3::new(0.0, 0.0, 0.0), Vec3::new(-20.0, 0.0, 0.0)));
        assert!(g.clear_line(Vec3::new(0.0, 0.0, 0.0), Vec3::new(20.0, 0.0, 0.0)));
    }

    #[test]
    fn out_of_a_room_by_its_door() {
        let m = room_map();
        let g = NavGrid::build(&m);
        // From inside, to a spot due west behind the wall.
        let to = Vec3::new(-20.0, 0.0, 0.0);
        let path = g.path(Vec3::new(-2.0, 0.0, 0.0), to).unwrap();
        assert!(
            path.iter().any(|p| p.x > 4.0 && p.z.abs() < 1.2),
            "goes out by the door: {path:?}"
        );
        assert_eq!(*path.last().unwrap(), to);
        // Every leg is a straight free line, and it really gets there by
        // walking (as players move: sliding along solids).
        let mut at = Vec3::new(-2.0, 0.0, 0.0);
        for p in &path {
            assert!(g.clear_line(at, *p), "{at:?} -> {p:?}");
            for _ in 0..400 {
                let d = Vec3::new(p.x - at.x, 0.0, p.z - at.z);
                if d.length_xz() < 0.3 {
                    break;
                }
                at = m.slide(at, d.normalize() * 0.1);
            }
        }
        assert!((at - to).length_xz() < 0.5, "ended at {at:?}");
    }

    #[test]
    fn no_way_into_a_closed_box() {
        let mut m = room_map();
        m.solids.push(Solid {
            kind: BoxKind::Wall,
            aabb: Aabb::new(Vec3::new(4.6, -1.0, -1.2), Vec3::new(5.0, 3.4, 1.2)),
        });
        m.changed();
        let g = NavGrid::build(&m);
        assert!(
            g.path(Vec3::new(0.0, 0.0, 0.0), Vec3::new(30.0, 0.0, 0.0))
                .is_none()
        );
    }

    /// The length of the shortest way, by looking at every cell (Dijkstra).
    fn shortest(g: &NavGrid, start: (usize, usize), goal: (usize, usize)) -> Option<f32> {
        let n = g.n;
        let mut far = vec![f32::MAX; n * n];
        let mut open = BinaryHeap::from([Reverse((0u32, start))]);
        far[start.1 * n + start.0] = 0.0;
        while let Some(Reverse((d, (i, j)))) = open.pop() {
            let here = far[j * n + i];
            if (i, j) == goal {
                return Some(here);
            }
            if d > (here * 1000.0) as u32 {
                continue;
            }
            for (x, z) in (i - 1..=i + 1).flat_map(|x| (j - 1..=j + 1).map(move |z| (x, z))) {
                // (A step aside needs both cells at its sides.)
                if !(g.is_free(x, z) && g.is_free(x, j) && g.is_free(i, z)) {
                    continue;
                }
                let d = here + if x != i && z != j { SQRT_2 } else { 1.0 };
                if d < far[z * n + x] {
                    far[z * n + x] = d;
                    open.push(Reverse(((d * 1000.0) as u32, (x, z))));
                }
            }
        }
        None
    }

    /// Spots all over a field, by rocks and walls too.
    fn spots(m: &Map, n: usize, seed: u64) -> Vec<Vec3> {
        let mut rng = crate::rng::Rng::new(seed);
        let mut out = Vec::new();
        while out.len() < n {
            let h = m.half - 1.0;
            let mut p = Vec3::new(rng.range(-h, h), 0.0, rng.range(-h, h));
            if out.len() % 2 == 1 {
                let b = m.solids[rng.below(m.solids.len())].aabb;
                p.x = rng.range(b.min.x - 1.0, b.max.x + 1.0);
                p.z = rng.range(b.min.z - 1.0, b.max.z + 1.0);
            }
            if !m.blocked(p, PLAYER_RADIUS) {
                out.push(p);
            }
        }
        out
    }

    #[test]
    fn no_way_is_shorter() {
        for seed in 0..3 {
            let m = Map::generate(seed);
            let g = NavGrid::build(&m);
            let all = spots(&m, 50, seed);
            let (mut ways, mut round) = (0, 0);
            for (a, b) in all.iter().zip(&all[1..]) {
                let (Some(from), Some(to)) = (g.nearest_free(*a, 4), g.nearest_free(*b, 16)) else {
                    continue;
                };
                let best = shortest(&g, from, to);
                let way = NOTES.with_borrow_mut(|n| g.search(n, from, to));
                assert_eq!(way.is_some(), best.is_some(), "{a:?} -> {b:?}");
                let (Some(way), Some(best)) = (way, best) else {
                    continue;
                };
                let mut long = 0.0;
                for (a, b) in way.iter().zip(&way[1..]) {
                    let (di, dj) = (a.0.abs_diff(b.0), a.1.abs_diff(b.1));
                    assert!(di == dj || di == 0 || dj == 0, "{a:?} -> {b:?}");
                    long += di.max(dj) as f32 * if di == dj { SQRT_2 } else { 1.0 };
                }
                assert!((long - best).abs() < 0.05, "{a:?} -> {b:?}: {long}, {best}");
                ways += 1;
                round += (way.len() > 4) as u32;
            }
            assert!(ways > 40 && round > 20, "{ways} {round}");
        }
    }

    /// Whoever keeps to a route touches nothing on it, however close to the
    /// walls it goes: no corner to get caught at.
    #[test]
    fn nothing_is_in_the_way_of_a_route() {
        let (mut legs, mut straight) = (0, 0);
        for seed in 0..6 {
            let m = Map::generate(seed);
            let g = NavGrid::build(&m);
            let all = spots(&m, 200, seed + 50);
            let walk = |a: Vec3, b: Vec3, r: f32| {
                let d = Vec3::new(b.x - a.x, 0.0, b.z - a.z);
                let steps = (d.length_xz() / 0.05).ceil().max(1.0);
                (0..=steps as usize).find_map(|k| {
                    let p = a + d * (k as f32 / steps);
                    m.blocked(p, r).then_some(p)
                })
            };
            for (a, b) in all.iter().zip(&all[1..]) {
                if g.clear_line(*a, *b) {
                    let hit = walk(*a, *b, PLAYER_RADIUS - 0.001);
                    assert_eq!(hit, None, "seed {seed}: straight {a:?} -> {b:?}");
                    straight += 1;
                }
                let Some(path) = g.path(*a, *b) else {
                    continue;
                };
                // (Its first leg may lead off a wall one stands against, and
                // its last one right up to another.)
                for (k, l) in path.windows(2).enumerate() {
                    if k + 2 < path.len() {
                        let hit = walk(l[0], l[1], PLAYER_RADIUS);
                        assert_eq!(hit, None, "seed {seed}: {:?} -> {:?}", l[0], l[1]);
                        legs += 1;
                    }
                }
            }
        }
        assert!(legs > 2000 && straight > 20, "{legs} {straight}");
    }

    #[test]
    fn routes_on_a_generated_field() {
        let m = Map::generate(7);
        let g = NavGrid::build(&m);
        let free: u32 = g.rows.all.iter().map(|w| w.count_ones()).sum();
        let free = free as f32 / (g.n * g.n) as f32;
        assert!(free > 0.8, "most of the field is open: {free}");
        // Between spawn points (all in the open), there is always a way.
        for (a, b) in m.spawns.iter().zip(m.spawns.iter().rev()).take(10) {
            let p = g.path(*a, *b);
            assert!(p.is_some(), "{a:?} -> {b:?}");
        }
    }
}
