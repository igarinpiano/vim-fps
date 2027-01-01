//! Where things are on a map, for what is asked thousands of times a tick:
//! which boxes are near a spot or along a ray, and how high the ground is at
//! the most. It only says what need not be looked at: the tests themselves are
//! the same ones, so the answers are, too, to the last bit.

use crate::math::{Aabb, Vec3};
use std::ops::ControlFlow;

/// The side of a square (m).
const SIDE: f32 = 6.0;
/// Left around everything for the rounding of numbers (m).
const SLACK: f32 = 0.02;
/// The side of a piece of ground, in samples of the terrain.
const TILE: usize = 6;

/// Boxes by the squares of the field they touch. (Those beyond its edge are in
/// the squares along it, and so is who looks for them there.)
#[derive(Debug, Clone, PartialEq)]
pub struct Boxes {
    n: usize,
    half: f32,
    /// Where each square's boxes start in `all`, row by row.
    start: Vec<u32>,
    all: Vec<Aabb>,
}

impl Boxes {
    pub fn new(boxes: impl Iterator<Item = Aabb>, half: f32) -> Boxes {
        let n = ((half * 2.0 / SIDE).ceil() as usize).max(1);
        let mut b = Boxes {
            n,
            half,
            start: vec![0],
            all: Vec::new(),
        };
        let mut squares: Vec<Vec<Aabb>> = vec![Vec::new(); n * n];
        for a in boxes {
            for j in b.at(a.min.z)..=b.at(a.max.z) {
                for i in b.at(a.min.x)..=b.at(a.max.x) {
                    squares[j * n + i].push(a);
                }
            }
        }
        for s in squares {
            b.all.extend(s);
            b.start.push(b.all.len() as u32);
        }
        b
    }

    fn at(&self, v: f32) -> usize {
        (((v + self.half) / SIDE).max(0.0) as usize).min(self.n - 1)
    }

    /// What is in the squares i0 to i1 of a row.
    fn row(&self, j: usize, i0: usize, i1: usize) -> &[Aabb] {
        let k = j * self.n;
        &self.all[self.start[k + i0] as usize..self.start[k + i1 + 1] as usize]
    }

    /// Whether one of those that may touch `probe` (seen from above) is `so`.
    pub fn any(&self, probe: &Aabb, so: impl Fn(&Aabb) -> bool) -> bool {
        let (i0, i1) = (self.at(probe.min.x), self.at(probe.max.x));
        (self.at(probe.min.z)..=self.at(probe.max.z)).any(|j| self.row(j, i0, i1).iter().any(&so))
    }

    /// Shows `see` the boxes that a ray may meet (some more than once), row by
    /// row from its start on, each with how far along it that row begins.
    pub fn along<B>(
        &self,
        origin: Vec3,
        dir: Vec3,
        max: f32,
        mut see: impl FnMut(f32, &Aabb) -> ControlFlow<B>,
    ) -> Option<B> {
        let end = origin.z + dir.z * max;
        let first = self.at(origin.z.min(end) - SLACK);
        let last = self.at(origin.z.max(end) + SLACK);
        for k in 0..=last - first {
            let j = if dir.z >= 0.0 { first + k } else { last - k };
            // The part of the ray over this row. (The outer ones have no end.)
            let (mut from, mut to) = (0.0, max);
            if dir.z.abs() > 1e-6 {
                let edge = |j: usize| j as f32 * SIDE - self.half;
                let lo = if j == 0 { f32::MIN } else { edge(j) - SLACK };
                let hi = if j == self.n - 1 {
                    f32::MAX
                } else {
                    edge(j + 1) + SLACK
                };
                let (a, b) = ((lo - origin.z) / dir.z, (hi - origin.z) / dir.z);
                from = a.min(b).clamp(0.0, max);
                to = a.max(b).clamp(0.0, max);
            }
            let (x0, x1) = (origin.x + dir.x * from, origin.x + dir.x * to);
            let (i0, i1) = (self.at(x0.min(x1) - SLACK), self.at(x0.max(x1) + SLACK));
            for b in self.row(j, i0, i1) {
                if let ControlFlow::Break(b) = see(from, b) {
                    return Some(b);
                }
            }
        }
        None
    }
}

/// What a map has worked out about itself.
#[derive(Debug, Clone, PartialEq)]
pub struct Index {
    pub boxes: Boxes,
    /// How many solids there were.
    pub of: usize,
    /// The highest sample of the terrain (0 at the least).
    pub top: f32,
    half: f32,
    /// The ground in square pieces, `tiles` a side: how wide they are, and
    /// what no point of each is higher than.
    tiles: usize,
    wide: f32,
    tops: Vec<f32>,
}

impl Index {
    pub fn new(solids: &[crate::map::Solid], half: f32, heights: &[f32], grid: usize) -> Index {
        let known = grid >= 2 && heights.len() >= grid * grid;
        let tiles = if known { (grid - 1).div_ceil(TILE) } else { 0 };
        let samples = |k: usize| k * TILE..=((k + 1) * TILE).min(grid - 1);
        let tops = (0..tiles * tiles)
            .map(|k| {
                let rows = samples(k / tiles);
                let across = rows.flat_map(|j| samples(k % tiles).map(move |i| j * grid + i));
                across.map(|s| heights[s]).fold(f32::MIN, f32::max) + SLACK
            })
            .collect();
        Index {
            boxes: Boxes::new(solids.iter().map(|s| s.aabb), half),
            of: solids.len(),
            top: heights.iter().copied().fold(0.0, f32::max),
            half,
            tiles,
            wide: TILE as f32 * 2.0 * half / (grid.max(2) - 1) as f32,
            tops,
        }
    }

    /// For how long a ray at `p` is above the ground for certain (m).
    pub fn above(&self, p: Vec3, dir: Vec3) -> f32 {
        if self.tiles == 0 || p.x.abs() >= self.half || p.z.abs() >= self.half {
            return 0.0;
        }
        let tile = |v: f32| (((v + self.half) / self.wide) as usize).min(self.tiles - 1);
        let (i, j) = (tile(p.x), tile(p.z));
        let top = self.tops[j * self.tiles + i];
        if p.y <= top {
            return 0.0;
        }
        // Until it leaves this piece, or comes down to its top.
        let out = |p: f32, d: f32, k: usize| {
            let lo = k as f32 * self.wide - self.half;
            if d > 1e-6 {
                (lo + self.wide - p) / d
            } else if d < -1e-6 {
                (lo - p) / d
            } else {
                f32::MAX
            }
        };
        let down = if dir.y < 0.0 {
            (top - p.y) / dir.y
        } else {
            f32::MAX
        };
        out(p.x, dir.x, i).min(out(p.z, dir.z, j)).min(down)
    }
}
