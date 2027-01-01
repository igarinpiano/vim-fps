//! Pictures, by hand: a screen with a depth to every point for what is in
//! space (`Raster`), a flat image for the lines and words over it (`Image`),
//! and the files they go out as: PNG, and GIF for the moving ones.

use std::io::Write;
use std::ops::Range;

/// A colour as it is on a screen (sRGB), each part 0..=255.
pub type Rgb = [f32; 3];

pub const fn hex(c: u32) -> Rgb {
    [
        ((c >> 16) & 255) as f32,
        ((c >> 8) & 255) as f32,
        (c & 255) as f32,
    ]
}

pub fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}

/// (Too much or too little stops at the end.)
fn bytes(c: Rgb) -> [u8; 3] {
    c.map(|v| v as u8)
}

/// The same as one word: red in the lowest byte, then green, then blue.
type Dot = u32;

fn dot(c: [u8; 3]) -> Dot {
    u32::from_le_bytes([c[0], c[1], c[2], 0])
}

fn parts(d: Dot) -> [u8; 3] {
    let [r, g, b, _] = d.to_le_bytes();
    [r, g, b]
}

/// Red and blue of a dot: as far apart as it takes to reckon with both at once.
const RED_BLUE: u32 = 0x00ff_00ff;
const GREEN: u32 = 0x0000_ff00;

/// `a` with `t` 256ths (0..=256) of `b` over it, rounded down.
#[inline(always)]
fn over(a: Dot, b: Dot, t: u32) -> Dot {
    let s = 256 - t;
    let red_blue = ((a & RED_BLUE) * s + (b & RED_BLUE) * t) >> 8;
    let green = ((a & GREEN) >> 8) * s + ((b & GREEN) >> 8) * t;
    (red_blue & RED_BLUE) | (green & GREEN)
}

/// The middle of four dots, rounded down.
#[inline(always)]
fn middle(four: [Dot; 4]) -> Dot {
    let [a, b, c, d] = four;
    let red_blue = (a & RED_BLUE) + (b & RED_BLUE) + (c & RED_BLUE) + (d & RED_BLUE);
    let green = (a & GREEN) + (b & GREEN) + (c & GREEN) + (d & GREEN);
    ((red_blue >> 2) & RED_BLUE) | ((green >> 2) & GREEN)
}

// ------------------------------------------------------------ in space

/// The haze far away: its colour, and where it begins and is all there is.
#[derive(Clone, Copy)]
pub struct Haze {
    pub colour: Rgb,
    pub from: f32,
    pub to: f32,
}

impl Haze {
    /// How much of it lies over something `z` metres away.
    fn over(&self, z: f32) -> f32 {
        let t = ((z - self.from) / (self.to - self.from)).clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    }
}

/// A corner of a triangle on the screen: where, one over how far away, and
/// its colour there.
#[derive(Clone, Copy)]
pub struct Corner {
    pub x: f32,
    pub y: f32,
    pub q: f32,
    pub c: Rgb,
}

/// How finely the haze is worked out.
const VEIL: usize = 512;

/// So much of a screen is painted at a time (bytes): what a core has at hand.
const AT_HAND: usize = 400_000;

/// A screen that knows how far away every point on it is. What is to be on it
/// is only noted down at first. Then it is painted from the top down, a part
/// that the processor has at hand at a time, and in each part all there is in
/// the order in which it was noted down: what comes out is the same as if each
/// thing had been painted on all of it, one after the other.
pub struct Raster {
    w: usize,
    h: usize,
    all: Vec<Triangle>,
    /// From this one on everything is in front of what was before it.
    front: Option<usize>,
    haze: Dot,
    /// Where the haze begins, as one over the distance, and how much of it
    /// (in 256ths) lies over something there and farther, in even steps of
    /// one over the distance.
    near: f32,
    veil: [u32; VEIL * 2],
    /// The part being painted, and which triangles are on each of them.
    part: Vec<Dot>,
    on: Vec<Vec<u32>>,
}

struct Triangle {
    t: [Corner; 3],
    solid: f32,
    /// The rows it is on.
    top: u32,
    end: u32,
}

/// One over how far away each point of a screen is (0: nothing but sky).
pub struct Depth {
    pub w: usize,
    pub q: Vec<f32>,
}

thread_local! {
    /// Depths nobody needs any more: each is megabytes that the system need
    /// not find (and clear) again for the next one.
    static SPARE: std::cell::RefCell<Vec<Vec<f32>>> = const { std::cell::RefCell::new(Vec::new()) };
}

impl Drop for Depth {
    fn drop(&mut self) {
        let q = std::mem::take(&mut self.q);
        // (Not when the thread itself is over.)
        let _ = SPARE.try_with(|s| {
            if let Ok(mut s) = s.try_borrow_mut()
                && s.len() < 8
            {
                s.push(q);
            }
        });
    }
}

impl Raster {
    pub fn new(w: usize, h: usize, haze: Haze) -> Raster {
        Raster {
            w,
            h,
            all: Vec::new(),
            front: None,
            haze: dot(bytes(haze.colour)),
            near: 1.0 / haze.from,
            // (From the VEIL-th on: nearer, and none.)
            veil: std::array::from_fn(|i| {
                let q = i as f32 / (VEIL - 1) as f32 / haze.from;
                if i < VEIL {
                    (haze.over(1.0 / q.max(1e-9)) * 256.0).round() as u32
                } else {
                    0
                }
            }),
            part: Vec::new(),
            on: Vec::new(),
        }
    }

    /// Forgets the distances: what comes next is in front of everything.
    pub fn in_front(&mut self) {
        self.front = Some(self.all.len());
    }

    /// `solid` 1 covers what is behind it; less lets it shine through (and
    /// hides nothing that is drawn later), and no haze lies over it: light.
    pub fn triangle(&mut self, t: [Corner; 3], solid: f32) {
        let y = t.map(|c| c.y);
        let row = |y: f32| upto(y as f64 - 0.5, self.h) as u32;
        let top = row(y[0].min(y[1]).min(y[2]));
        let end = row(y[0].max(y[1]).max(y[2]));
        if top < end {
            self.all.push(Triangle { t, solid, top, end });
        }
    }

    /// Paints it all: the picture at half the size (every point from four,
    /// which smooths the edges), and how far away everything is (but for what
    /// is `in_front`). Then it is empty again.
    pub fn develop(&mut self) -> (Half, Depth) {
        let (w, h) = (self.w / 2, self.h / 2);
        let mut px = vec![0; w * h];
        let wide = self.w;
        let depth = self.paint(|y, part| {
            if w == 0 {
                return;
            }
            let to = px[y / 2 * w..].chunks_exact_mut(w);
            for (to, two) in to.zip(part.chunks_exact(wide * 2)) {
                let (a, b) = two.split_at(wide);
                let pairs = a.as_chunks::<2>().0.iter().zip(b.as_chunks::<2>().0);
                for (to, (a, b)) in to.iter_mut().zip(pairs) {
                    *to = middle([a[0], a[1], b[0], b[1]]);
                }
            }
        });
        (Half { w, h, px }, depth)
    }

    /// Shows `done` each part that is painted: from which row on, and its dots.
    fn paint(&mut self, mut done: impl FnMut(usize, &[Dot])) -> Depth {
        let w = self.w;
        let spare = SPARE.with_borrow_mut(Vec::pop);
        let mut q = spare.unwrap_or_default();
        // (A few more than there are: see `row`.)
        q.resize(w * self.h + MANY, 0.0);
        // (Always two rows together: they become one.)
        let rows = (AT_HAND / 8 / w.max(1)).max(8) / 2 * 2;
        self.on.iter_mut().for_each(Vec::clear);
        self.on.resize(self.h.div_ceil(rows), Vec::new());
        for (i, t) in self.all.iter().enumerate() {
            for on in &mut self.on[t.top as usize / rows..=(t.end as usize - 1) / rows] {
                on.push(i as u32);
            }
        }
        let front = self.front.unwrap_or(usize::MAX) as u32;
        let mut part = std::mem::take(&mut self.part);
        let mut before = Vec::new();
        for (k, on) in self.on.iter().enumerate() {
            let y0 = k * rows;
            let y1 = (y0 + rows).min(self.h);
            part.clear();
            let n = (y1 - y0) * w;
            part.resize(n + MANY, self.haze);
            let q = &mut q[y0 * w..][..n + MANY];
            q.fill(0.0);
            let behind = on.partition_point(|i| *i < front);
            for i in &on[..behind] {
                self.fill(&self.all[*i as usize], &(y0..y1), &mut part, q);
            }
            if behind < on.len() {
                before.clear();
                before.resize(q.len(), 0.0);
                for i in &on[behind..] {
                    self.fill(&self.all[*i as usize], &(y0..y1), &mut part, &mut before);
                }
            }
            done(y0, &part[..n]);
        }
        self.part = part;
        self.all.clear();
        self.front = None;
        q.truncate(w * self.h);
        Depth { w, q }
    }

    /// A triangle on these rows, of which `px` and `q` are the points.
    fn fill(&self, t: &Triangle, rows: &Range<usize>, px: &mut [Dot], q: &mut [f32]) {
        let [a, b, c] = &t.t;
        // (Each kind in a loop of its own: most of a picture's time goes by in
        // there.)
        match (a.c == b.c && a.c == c.c, t.solid < 1.0) {
            (true, false) => self.fill_by::<true, false>(t, rows, px, q),
            (true, true) => self.fill_by::<true, true>(t, rows, px, q),
            (false, false) => self.fill_by::<false, false>(t, rows, px, q),
            (false, true) => self.fill_by::<false, true>(t, rows, px, q),
        }
    }

    #[inline(always)]
    fn fill_by<const PLAIN: bool, const LIGHT: bool>(
        &self,
        t: &Triangle,
        rows: &Range<usize>,
        px: &mut [Dot],
        q: &mut [f32],
    ) {
        let [a, b, c] = t.t;
        let (ax, ay) = (a.x as f64, a.y as f64);
        let (ux, uy) = (b.x as f64 - ax, b.y as f64 - ay);
        let (vx, vy) = (c.x as f64 - ax, c.y as f64 - ay);
        let area = ux * vy - vx * uy;
        if area.abs() < 1e-9 || !area.is_finite() {
            return;
        }
        // How something changes from one point to the next, across and down.
        let slope = |u: f32, v: f32| {
            let (u, v) = (u as f64, v as f64);
            ((u * vy - v * uy) / area, (v * ux - u * vx) / area)
        };
        // Its colours over the distance, and one over that: those change evenly
        // on the screen. (Four numbers, so that they go in one step.)
        let at = |p: &Corner, i: usize| if i < 3 { p.c[i] * p.q } else { p.q };
        let slopes: [(f64, f64); 4] = std::array::from_fn(|i| {
            if PLAIN && i < 3 {
                (0.0, 0.0)
            } else {
                slope(at(&b, i) - at(&a, i), at(&c, i) - at(&a, i))
            }
        });
        let steps = slopes.map(|s| s.0 as f32);
        let first: [f64; 4] = std::array::from_fn(|i| at(&a, i) as f64);
        let flat = dot(bytes(a.c));
        let through = (t.solid * 256.0) as u32;
        // From the highest corner to the lowest goes one side, and the other way
        // is by the third corner: every row lies between the one and a part of
        // the other. (Always from the upper end: neighbours agree on the edge.)
        let mut by_height = [a, b, c].map(|p| (p.x as f64, p.y as f64));
        by_height.sort_by(|p, r| p.1.total_cmp(&r.1));
        let [high, third, low] = by_height;
        let side = |p: (f64, f64), r: (f64, f64)| (p.0, p.1, r.0 - p.0, r.1 - p.1);
        let turn = (upto(third.1 - 0.5, self.h) as usize).clamp(t.top as usize, t.end as usize);
        let long = side(high, low);
        for (part, short) in [
            (t.top as usize..turn, side(high, third)),
            (turn..t.end as usize, side(third, low)),
        ] {
            let mut y = rows.start.max(part.start);
            let end = rows.end.min(part.end);
            while y < end {
                // Where they begin and end, for some rows at once: what comes
                // then need not wait for it, row by row.
                let (mut x0, mut x1) = ([0; ROWS], [0; ROWS]);
                let many = ROWS.min(end - y);
                for k in 0..many {
                    let yc = (y + k) as u32 as i32 as f64 + 0.5;
                    let at = |(px, py, dx, dy): (f64, f64, f64, f64)| px + (yc - py) * dx / dy;
                    let (a, b) = (at(long), at(short));
                    let (lo, hi) = if a < b { (a, b) } else { (b, a) };
                    (x0[k], x1[k]) = (upto(lo - 0.5, self.w), upto(hi - 0.5, self.w));
                }
                for k in 0..many {
                    if x0[k] >= x1[k] {
                        continue;
                    }
                    let (dx, dy) = (x0[k] as f64 + 0.5 - ax, (y + k) as f64 + 0.5 - ay);
                    let now = std::array::from_fn(|i| {
                        (first[i] + dx * slopes[i].0 + dy * slopes[i].1) as f32
                    });
                    let from = (y + k - rows.start) * self.w + x0[k] as usize;
                    let (q, px) = (&mut q[from..], &mut px[from..]);
                    let n = (x1[k] - x0[k]) as usize;
                    self.row::<PLAIN, LIGHT>(now, steps, n, flat, through, q, px);
                }
                y += many;
            }
        }
    }

    /// `n` points of a row: the colours over the distance (and one over that)
    /// at the first of them, and how they change. `q` and `px` are what is
    /// there from that point on, and go on for MANY more.
    #[allow(clippy::too_many_arguments)]
    #[inline(always)]
    fn row<const PLAIN: bool, const LIGHT: bool>(
        &self,
        mut now: [f32; 4],
        steps: [f32; 4],
        n: usize,
        flat: Dot,
        through: u32,
        q: &mut [f32],
        px: &mut [Dot],
    ) {
        // Is all of it behind what is there? (A little more than its nearest
        // end: adding up step by step is not exact.)
        let end = now[3] + steps[3] * n as f32;
        let most = now[3].max(end) * 1.001;
        let hides = |q: &[f32]| !q.iter().fold(false, |any, q| any | (*q < most));
        if q[..n].chunks(MANY).all(hides) {
            return;
        }
        // Step by step, each point takes until the one before is done. So each is
        // reckoned straight from the first, as far as that comes to the same.
        let channels = if PLAIN { 3..4 } else { 0..4 };
        let mut from = 0;
        while from < n {
            let (by, far) = if PLAIN {
                let ([by], [far]) = evenly([now[3]], [steps[3]]);
                ([0.0, 0.0, 0.0, by], far)
            } else {
                let (by, far) = evenly(now, steps);
                let less = |a: f32, b: f32| if a < b { a } else { b };
                (by, less(less(far[0], far[1]), less(far[2], far[3])))
            };
            let run = if far < (n - from) as f32 {
                (far as usize).max(1)
            } else {
                n - from
            };
            let mut done = 0;
            while done < run {
                let (q, px) = (&mut q[from + done..], &mut px[from + done..]);
                if let (Some(q), Some(px)) = (q.first_chunk_mut(), px.first_chunk_mut()) {
                    self.block::<PLAIN, LIGHT>(&now, &by, done, run, flat, through, q, px);
                }
                done += MANY;
            }
            from += run;
            for i in channels.clone() {
                now[i] = now[i] + (run - 1) as f32 * by[i] + steps[i];
            }
        }
    }

    /// MANY points of a run, from the `done`-th on.
    #[allow(clippy::too_many_arguments)]
    #[inline(always)]
    fn block<const PLAIN: bool, const LIGHT: bool>(
        &self,
        first: &[f32; 4],
        by: &[f32; 4],
        done: usize,
        run: usize,
        flat: Dot,
        through: u32,
        q: &mut [f32; MANY],
        px: &mut [Dot; MANY],
    ) {
        let (done, run) = (done as f32, run as f32);
        let mut at = [0.0; MANY];
        let mut new = [0.0; MANY];
        let (mut any, mut far) = (false, false);
        for k in 0..MANY {
            at[k] = done + COUNT[k];
            // (Past the last one: behind everything.)
            let v = first[3] + at[k] * by[3];
            new[k] = if at[k] < run { v } else { -1.0 };
            any |= new[k] > q[k];
            far |= (new[k] < self.near) & (at[k] < run);
        }
        if !any {
            return;
        }
        let mut dots = [flat; MANY];
        if !PLAIN {
            for k in 0..MANY {
                let z = 1.0 / new[k];
                let c = |i: usize| whole::<255>((first[i] + at[k] * by[i]) * z);
                dots[k] = c(0) | c(1) << 8 | c(2) << 16;
            }
        }
        if LIGHT {
            for k in 0..MANY {
                dots[k] = over(px[k], dots[k], through);
            }
        } else if far {
            let fine = (VEIL - 1) as f32 / self.near;
            let mut t = [0u32; MANY];
            for k in 0..MANY {
                // (Near by there is no haze: what comes after the last step.)
                let far = new[k] < self.near;
                t[k] = whole::<{ VEIL as u32 }>(if far { new[k] * fine } else { VEIL as f32 });
            }
            for t in &mut t {
                *t = self.veil[*t as usize % (VEIL * 2)];
            }
            for k in 0..MANY {
                dots[k] = over(dots[k], self.haze, t[k]);
            }
        }
        // (All of them are written back, also those that stay: a question for
        // each point whether to write it takes longer than all the rest.)
        let (mut to, mut far) = ([0; MANY], [0.0; MANY]);
        for k in 0..MANY {
            let seen = new[k] > q[k];
            to[k] = if seen { dots[k] } else { px[k] };
            far[k] = if seen { new[k] } else { q[k] };
        }
        *px = to;
        if !LIGHT {
            *q = far;
        }
    }
}

/// Adding `s` to `x` again and again: what each time really adds, and for how
/// many of the sums, `x` itself the first, it is that (rounded down; at least
/// for that one).
///
/// A sum is rounded to what the last place of its number stands for. As long
/// as all of them lie between the same two powers of two that place stays, and
/// so does the rounding; but for a half, which goes up one time and down
/// another.
///
/// (For some of them at once, so each step goes for all.)
#[inline(always)]
fn evenly<const N: usize>(x: [f32; N], s: [f32; N]) -> ([f32; N], [f32; N]) {
    let (mut d, mut far) = ([0.0; N], [0.0; N]);
    for i in 0..N {
        d[i] = (x[i] + s[i]) - x[i];
    }
    for i in 0..N {
        let low = f32::from_bits(x[i].to_bits() & 0x7f80_0000);
        let high = f32::from_bits(x[i].to_bits() & 0x7fff_ffff);
        let off = f32::from_bits((s[i] - d[i]).to_bits() & 0x7fff_ffff);
        let step = f32::from_bits(d[i].to_bits() & 0x7fff_ffff);
        let grows = (d[i].to_bits() ^ x[i].to_bits()) >> 31 == 0;
        let room = if grows { low * 2.0 - high } else { high - low };
        let many = if step > 0.0 {
            room / step
        } else {
            f32::INFINITY
        };
        let torn = (off > 0.0) & (off == low * (0.5 / (1 << 23) as f32));
        far[i] = if torn { 1.0 } else { many };
    }
    (d, far)
}

/// So many rows are looked at ahead.
const ROWS: usize = 16;

/// So many points are reckoned with at once.
const MANY: usize = 16;
const COUNT: [f32; MANY] = {
    let mut all = [0.0; MANY];
    let mut k = 0;
    while k < MANY {
        all[k] = k as f32;
        k += 1;
    }
    all
};

/// A number without what is behind its point, 0..=MOST. (Too much or too little
/// stops at the end, and what is no number is 0.)
#[inline(always)]
fn whole<const MOST: u32>(v: f32) -> u32 {
    const { assert!(MOST < 1 << 24) };
    let v = if v > 0.0 { v } else { 0.0 };
    let v = if v < MOST as f32 { v } else { MOST as f32 };
    // SAFETY: it is a number from 0 to MOST, which an i32 holds. (Asking for
    // that once more for each point takes longer than all the rest.)
    unsafe { v.to_int_unchecked::<i32>() as u32 }
}

/// The first whole number from `v` on, 0..=max.
#[inline(always)]
fn upto(v: f64, max: usize) -> i32 {
    let v = if v > 0.0 { v } else { 0.0 };
    let v = if v < max as f64 { v } else { max as f64 };
    let n = v as i32;
    n + ((n as f64) < v) as i32
}

/// What a screen showed, at half its size.
pub struct Half {
    pub w: usize,
    pub h: usize,
    px: Vec<Dot>,
}

/// Where the points of a row of another image are in one: how far across, and
/// what the distance down is to be multiplied by.
#[derive(Default)]
pub struct Across {
    i: Vec<u32>,
    u: Vec<f32>,
    cos: Vec<f32>,
}

impl Across {
    pub fn len(&self) -> usize {
        self.i.len()
    }
}

impl Half {
    pub fn image(self) -> Image {
        let Half { w, h, px } = self;
        let px = px.into_iter().map(parts).collect();
        Image { w, h, px }
    }

    /// One more point of the rows, at `x`; `cos`: of how far it is turned away.
    pub fn across(&self, on: &mut Across, x: f32, cos: f32) {
        let (i, u) = between(x, self.w);
        on.i.push(i as u32);
        on.u.push(u);
        on.cos.push(cos);
    }

    /// The colours at those points, each `mid - t / cos * f` down (its middle
    /// half a point less): as `Image::between` has them, for many at once.
    pub fn row(&self, on: &Across, mid: f32, t: f32, f: f32, to: &mut [[u8; 3]]) {
        let most = self.h as f32 - 1.001;
        let across = on.i.chunks(MANY).zip(on.u.chunks(MANY));
        for ((to, cos), (i, u)) in to.chunks_mut(MANY).zip(on.cos.chunks(MANY)).zip(across) {
            let (mut v, mut j) = ([0.0; MANY], [0; MANY]);
            for ((v, j), cos) in v.iter_mut().zip(&mut j).zip(cos) {
                let y = (mid - t / cos * f - 0.5).clamp(0.0, most);
                *j = y as i32 as u32;
                *v = y - *j as f32;
            }
            // (Left and right above, left and right below.)
            let mut four = [[0; MANY]; 4];
            for (k, i) in i.iter().enumerate() {
                let at = j[k] as usize * self.w + *i as usize;
                (four[0][k], four[1][k]) = (self.px[at], self.px[at + 1]);
                (four[2][k], four[3][k]) = (self.px[at + self.w], self.px[at + self.w + 1]);
            }
            let mut across = [0.0; MANY];
            across[..u.len()].copy_from_slice(u);
            let mut dots = [0; MANY];
            for part in [0, 8, 16] {
                let of = |d: Dot| (d >> part & 255) as i32 as f32;
                for k in 0..MANY {
                    let (a, b) = (of(four[0][k]), of(four[1][k]));
                    let (c, d) = (of(four[2][k]), of(four[3][k]));
                    let up = a + (b - a) * across[k];
                    let down = c + (d - c) * across[k];
                    dots[k] |= whole::<255>(up + (down - up) * v[k]) << part;
                }
            }
            for (to, d) in to.iter_mut().zip(dots) {
                *to = parts(d);
            }
        }
    }
}

/// Between which two of `n` points something is: after which one, and how far
/// on.
fn between(x: f32, n: usize) -> (usize, f32) {
    let x = x.clamp(0.0, n as f32 - 1.001);
    (x as usize, x - (x as usize) as f32)
}

// ------------------------------------------------------------ on paper

#[derive(Clone, PartialEq)]
pub struct Image {
    pub w: usize,
    pub h: usize,
    pub px: Vec<[u8; 3]>,
}

impl std::fmt::Debug for Image {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Image({} x {})", self.w, self.h)
    }
}

impl Image {
    pub fn new(w: usize, h: usize, c: Rgb) -> Image {
        Image {
            w,
            h,
            px: vec![bytes(c); w * h],
        }
    }

    fn blend(&mut self, x: usize, y: usize, c: Rgb, a: f32) {
        let p = &mut self.px[y * self.w + x];
        *p = bytes(mix(p.map(f32::from), c, a.clamp(0.0, 1.0)));
    }

    /// Paints every point of a box by how much of it `cover` (of its middle)
    /// says is covered.
    fn paint(&mut self, b: [f32; 4], c: Rgb, a: f32, cover: impl Fn(f32, f32) -> f32) {
        self.paint_near(b, c, a, |_| [[b[0], b[2]], [1.0, 0.0]], cover);
    }

    /// The same where little of the box is covered: `near` says for each row
    /// from where to where there may be something (twice, from the left).
    fn paint_near(
        &mut self,
        b: [f32; 4],
        c: Rgb,
        a: f32,
        near: impl Fn(f32) -> [[f32; 2]; 2],
        cover: impl Fn(f32, f32) -> f32,
    ) {
        let (w, h) = (self.w as f32, self.h as f32);
        let across = |v: f32| v.clamp(0.0, w) as usize;
        let down = |v: f32| v.clamp(0.0, h) as usize;
        let (x0, x1) = (across(b[0].floor()), across(b[2].ceil() + 1.0));
        let (y0, y1) = (down(b[1].floor()), down(b[3].ceil() + 1.0));
        for y in y0..y1 {
            let mut from = x0;
            for [lo, hi] in near(y as f32 + 0.5) {
                if lo > hi {
                    continue;
                }
                let end = across(hi.ceil() + 1.0).min(x1);
                for x in across(lo.floor()).max(from)..end {
                    let k = cover(x as f32 + 0.5, y as f32 + 0.5);
                    if k > 0.0 {
                        self.blend(x, y, c, a * k.min(1.0));
                    }
                }
                from = from.max(end);
            }
        }
    }

    pub fn rect(&mut self, x: f32, y: f32, w: f32, h: f32, c: Rgb, a: f32) {
        let side = |v: f32, from: f32, len: f32| {
            ((v + 0.5).min(from + len) - (v - 0.5).max(from)).clamp(0.0, 1.0)
        };
        self.paint([x, y, x + w, y + h], c, a, |px, py| {
            side(px, x, w) * side(py, y, h)
        });
    }

    /// A line `wide` points across, with round ends.
    pub fn line(&mut self, a: [f32; 2], b: [f32; 2], wide: f32, c: Rgb, alpha: f32) {
        let r = wide / 2.0;
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let len2 = dx * dx + dy * dy;
        let around = [
            a[0].min(b[0]) - r - 1.0,
            a[1].min(b[1]) - r - 1.0,
            a[0].max(b[0]) + r + 1.0,
            a[1].max(b[1]) + r + 1.0,
        ];
        // (Where it goes through the rows around this one, and its width.)
        let far = r + 1.5;
        let near = |y: f32| {
            let (mut lo, mut hi) = (a[0].min(b[0]), a[0].max(b[0]));
            if dy.abs() > 1.0 {
                let at = |y: f32| a[0] + (y - a[1]) * (dx / dy);
                let (p, q) = (at(y - far), at(y + far));
                (lo, hi) = (lo.max(p.min(q)), hi.min(p.max(q)));
                // (Past its end: round that.)
                if lo > hi {
                    (lo, hi) = (hi, lo);
                }
            }
            [[lo - far, hi + far], [1.0, 0.0]]
        };
        self.paint_near(around, c, alpha, near, |x, y| {
            let t = if len2 > 0.0 {
                (((x - a[0]) * dx + (y - a[1]) * dy) / len2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            r + 0.5 - (x - a[0] - dx * t).hypot(y - a[1] - dy * t)
        });
    }

    pub fn disc(&mut self, x: f32, y: f32, r: f32, c: Rgb, a: f32) {
        let b = [x - r - 1.0, y - r - 1.0, x + r + 1.0, y + r + 1.0];
        self.paint(b, c, a, |px, py| r + 0.5 - (px - x).hypot(py - y));
    }

    /// Four strokes toward a point, which stays free itself.
    pub fn cross(&mut self, x: f32, y: f32, long: f32) {
        for (c, wide) in [(hex(0x000000), 6.0), (hex(0xff30e0), 3.0)] {
            for (dx, dy) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)] {
                let at = |far: f32| [x + dx * far, y + dy * far];
                self.line(at(long * 0.4), at(long), wide, c, 1.0);
            }
        }
    }

    /// The outline of a circle.
    pub fn circle(&mut self, x: f32, y: f32, r: f32, wide: f32, c: Rgb, a: f32) {
        let o = r + wide + 1.0;
        // (Left and right of what it goes round.)
        let half = |r: f32, dy: f32| (r * r - dy * dy).max(0.0).sqrt();
        let near = |py: f32| {
            let out = half(r + wide / 2.0 + 1.5, py - y) + 1.0;
            let inner = (r - wide / 2.0 - 1.5).max(0.0);
            let hole = (half(inner, py - y) - 1.0).max(0.0);
            [[x - out, x - hole], [x + hole, x + out]]
        };
        self.paint_near([x - o, y - o, x + o, y + o], c, a, near, |px, py| {
            wide / 2.0 + 0.5 - ((px - x).hypot(py - y) - r).abs()
        });
    }

    /// A shape without dents, its corners in order (either way round).
    pub fn shape(&mut self, at: &[[f32; 2]], c: Rgb, a: f32) {
        let find =
            |i: usize, f: fn(f32, f32) -> f32, from: f32| at.iter().map(|p| p[i]).fold(from, f);
        let b = [
            find(0, f32::min, f32::MAX) - 1.0,
            find(1, f32::min, f32::MAX) - 1.0,
            find(0, f32::max, f32::MIN) + 1.0,
            find(1, f32::max, f32::MIN) + 1.0,
        ];
        let edge = |i: usize| (at[i], at[(i + 1) % at.len()]);
        let area: f32 = (0..at.len())
            .map(&edge)
            .map(|(p, q)| p[0] * q[1] - q[0] * p[1])
            .sum();
        let way = area.signum();
        self.paint(b, c, a, |x, y| {
            (0..at.len())
                .map(|i| {
                    let (p, q) = edge(i);
                    let (dx, dy) = (q[0] - p[0], q[1] - p[1]);
                    let len = dx.hypot(dy).max(1e-6);
                    way * (dx * (y - p[1]) - dy * (x - p[0])) / len + 0.5
                })
                .fold(1.0, f32::min)
        });
    }

    /// Words in capitals `tall` points high, from (x, y) down and to the
    /// right. What the letters do not have (Japanese, say) is left out.
    pub fn text(&mut self, x: f32, y: f32, tall: f32, s: &str, c: Rgb) {
        let u = tall / 6.0;
        let wide = (tall * 0.15).max(1.2);
        let mut at = x;
        for ch in s.chars() {
            let Some((strokes, room)) = glyph(ch) else {
                continue;
            };
            let left = at - if room < 6.0 { u } else { 0.0 };
            for stroke in strokes.split('|').filter(|s| !s.is_empty()) {
                let dots: Vec<[f32; 2]> = stroke
                    .split(' ')
                    .map(|d| {
                        let d = d.as_bytes();
                        let on = |b: u8| (b - b'0') as f32 * u;
                        [left + on(d[0]), y + on(d[1])]
                    })
                    .collect();
                if let [one] = dots[..] {
                    self.line(one, one, wide * 1.3, c, 1.0);
                }
                for d in dots.windows(2) {
                    self.line(d[0], d[1], wide, c, 1.0);
                }
            }
            at += room * u;
        }
    }

    /// Words on a dark plate, their middle at (x, y). Kept inside the image.
    pub fn plate(&mut self, x: f32, y: f32, tall: f32, s: &str, c: Rgb) {
        let (w, pad) = (width(s, tall), tall * 0.4);
        if w <= 0.0 {
            return;
        }
        let x = (x - w / 2.0).clamp(pad, (self.w as f32 - w - pad).max(pad));
        let y = (y - tall / 2.0).clamp(pad, (self.h as f32 - tall - pad).max(pad));
        self.rect(
            x - pad,
            y - pad,
            w + pad * 2.0,
            tall + pad * 2.0,
            hex(0x101418),
            0.62,
        );
        self.text(x, y, tall, s, c);
    }

    /// The colour at a point between four of the image's.
    pub fn between(&self, x: f32, y: f32) -> [u8; 3] {
        let ((i, u), (j, v)) = (between(x, self.w), between(y, self.h));
        let p = |i: usize, j: usize| self.px[j * self.w + i].map(f32::from);
        let up = mix(p(i, j), p(i + 1, j), u);
        let down = mix(p(i, j + 1), p(i + 1, j + 1), u);
        bytes(mix(up, down, v))
    }

    /// Puts another image on this one.
    pub fn put(&mut self, other: &Image, x: usize, y: usize) {
        for j in 0..other.h.min(self.h.saturating_sub(y)) {
            let n = other.w.min(self.w.saturating_sub(x));
            if n == 0 {
                return;
            }
            let to = (y + j) * self.w + x;
            self.px[to..to + n].copy_from_slice(&other.px[j * other.w..j * other.w + n]);
        }
    }
}

/// How wide `text` writes something.
pub fn width(s: &str, tall: f32) -> f32 {
    let n: f32 = s.chars().filter_map(glyph).map(|g| g.1).sum();
    (n - 2.0).max(0.0) * tall / 6.0
}

/// A letter as strokes ("xy xy ...|...", 4 across and 6 down), and the room
/// it takes. Small letters are capitals.
fn glyph(c: char) -> Option<(&'static str, f32)> {
    let c = c.to_ascii_uppercase();
    let s = match c {
        'A' => "06 02 20 42 46|04 44",
        'B' => "06 00 30 41 42 33 03|33 44 45 36 06",
        'C' => "41 30 10 01 05 16 36 45",
        'D' => "06 00 30 41 45 36 06",
        'E' => "40 00 06 46|03 33",
        'F' => "40 00 06|03 33",
        'G' => "41 30 10 01 05 16 36 45 43 23",
        'H' => "00 06|40 46|03 43",
        'I' => "10 30|20 26|16 36",
        'J' => "40 45 36 16 05 04",
        'K' => "00 06|40 03 46",
        'L' => "00 06 46",
        'M' => "06 00 23 40 46",
        'N' => "06 00 46 40",
        'O' => "10 30 41 45 36 16 05 01 10",
        'P' => "06 00 30 41 42 33 03",
        'Q' => "10 30 41 45 36 16 05 01 10|24 46",
        'R' => "06 00 30 41 42 33 03|23 46",
        'S' => "41 30 10 01 02 13 33 44 45 36 16 05",
        'T' => "00 40|20 26",
        'U' => "00 05 16 36 45 40",
        'V' => "00 26 40",
        'W' => "00 16 23 36 40",
        'X' => "00 46|40 06",
        'Y' => "00 23 40|23 26",
        'Z' => "00 40 06 46",
        '0' => "10 30 41 45 36 16 05 01 10|32 14",
        '1' => "11 20 26|16 36",
        '2' => "01 10 30 41 42 06 46",
        '3' => "01 10 30 41 42 33 44 45 36 16 05|13 33",
        '4' => "36 30 04 44",
        '5' => "40 00 02 32 43 45 36 16 05",
        '6' => "41 30 10 01 05 16 36 45 44 33 03",
        '7' => "00 40 16",
        '8' => "10 30 41 42 33 13 02 01 10|13 04 05 16 36 45 44 33",
        '9' => "05 16 36 45 41 30 10 01 02 13 43",
        '#' => "10 16|30 36|02 42|04 44",
        '-' => "13 33",
        '_' => "06 46",
        '/' => "40 06",
        '+' => "21 25|03 43",
        '%' => "40 06|00 10 11 01 00|35 45 46 36 35",
        '=' => "02 42|04 44",
        '<' => "40 03 46",
        '>' => "00 43 06",
        '*' => "21 25|02 44|04 42",
        '?' => "01 10 30 41 42 24|26",
        '(' => "30 11 15 36",
        ')' => "10 31 35 16",
        '.' => "26",
        ',' => "25 17",
        ':' => "22|25",
        '!' => "20 24|26",
        '\'' => "20 22",
        ' ' => "",
        _ => return None,
    };
    let slim = matches!(c, '.' | ',' | ':' | '!' | '\'' | ' ');
    Some((s, if slim { 4.0 } else { 6.0 }))
}

// ------------------------------------------------------------ files

/// A PNG of `room` bytes at most, with as many colours as that allows (these
/// pictures have few, and pack well with fewer), and smaller if need be.
pub fn png(img: &Image, room: usize) -> Vec<u8> {
    let out = png_as_large(img, room);
    if out.len() <= room || img.w < 64 {
        return out;
    }
    let (w, h) = (img.w * 3 / 4, img.h * 3 / 4);
    let mut small = Image::new(w, h, [0.0; 3]);
    for (i, p) in small.px.iter_mut().enumerate() {
        let (x, y) = ((i % w) as f32, (i / w) as f32);
        *p = img.between((x + 0.5) * 4.0 / 3.0 - 0.5, (y + 0.5) * 4.0 / 3.0 - 0.5);
    }
    png(&small, room)
}

/// The same as large as it is, whatever that takes: its points are counted.
pub fn png_as_large(img: &Image, room: usize) -> Vec<u8> {
    let mut out = Vec::new();
    for colours in [COLOURS, 128, 64, 32] {
        let (list, dots) = with(img, colours);
        // Packed well, and as tight as can be only if it has to be: that
        // takes four times as long, for a tenth less.
        for pack in [6, 9] {
            out = png_of(img, &list, &dots, pack);
            if out.len() <= room {
                return out;
            }
        }
    }
    out
}

/// A picture with so many colours: these, and which of them each point has.
fn with(img: &Image, colours: usize) -> (Vec<[u8; 3]>, Vec<u8>) {
    let (list, table) = palette(std::slice::from_ref(img), colours);
    // (A row begins with how it is written down: 0, as it is.)
    let mut dots = Vec::with_capacity((img.w + 1) * img.h);
    for row in img.px.chunks(img.w) {
        dots.push(0);
        dots.extend(row.iter().map(|p| table[cell(*p)]));
    }
    (list, dots)
}

fn png_of(img: &Image, list: &[[u8; 3]], dots: &[u8], pack: u32) -> Vec<u8> {
    let mut packed = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(pack));
    // (Writing to memory does not fail.)
    let _ = packed.write_all(dots);
    let mut head = Vec::new();
    head.extend((img.w as u32).to_be_bytes());
    head.extend((img.h as u32).to_be_bytes());
    head.extend([8, 3, 0, 0, 0]);
    let parts = [
        (b"IHDR", head),
        (b"PLTE", list.as_flattened().to_vec()),
        (b"IDAT", packed.finish().unwrap_or_default()),
        (b"IEND", Vec::new()),
    ];
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    for (name, data) in parts {
        out.extend((data.len() as u32).to_be_bytes());
        let mut crc = flate2::Crc::new();
        crc.update(name);
        crc.update(&data);
        out.extend(name);
        out.extend(data);
        out.extend(crc.sum().to_be_bytes());
    }
    out
}

/// The colours a picture does with: 255, and in a GIF one for "as before".
const COLOURS: usize = 255;
const AS_BEFORE: u8 = 255;

/// Colours in 32 steps each: which of the palette is the nearest.
fn cell(p: [u8; 3]) -> usize {
    (p[0] as usize >> 3) << 10 | (p[1] as usize >> 3) << 5 | p[2] as usize >> 3
}

/// `n` colours for some images (the box with the most in it is halved until
/// there are enough), and which of them stands for every cell.
fn palette(frames: &[Image], n: usize) -> (Vec<[u8; 3]>, Vec<u8>) {
    let mut count = vec![0u32; 1 << 15];
    let mut sum = vec![[0u64; 3]; 1 << 15];
    // (Of a long one, not every point.)
    let all: usize = frames.iter().map(|f| f.px.len()).sum();
    let step = 1 + all / 3_000_000;
    for p in frames.iter().flat_map(|f| f.px.iter().step_by(step)) {
        let c = cell(*p);
        count[c] += 1;
        for i in 0..3 {
            sum[c][i] += p[i] as u64;
        }
    }
    let part = |c: usize, i: usize| (c >> (10 - 5 * i)) & 31;
    let used: Vec<usize> = (0..1 << 15).filter(|c| count[*c] > 0).collect();
    // How wide a box of colours is, and along which part.
    let spread = |b: &[usize]| {
        let (mut lo, mut hi) = ([31; 3], [0; 3]);
        for c in b {
            for i in 0..3 {
                let v = part(*c, i);
                (lo[i], hi[i]) = (v.min(lo[i]), v.max(hi[i]));
            }
        }
        let wide = (0..3).map(|i| (hi[i].saturating_sub(lo[i]), i));
        wide.max().unwrap_or((0, 0))
    };
    // ... and what it is worth to halve it. (Worked out once for each box.)
    let weigh = |b: Vec<usize>| {
        let n: u64 = b.iter().map(|c| count[*c] as u64).sum();
        let (wide, along) = spread(&b);
        ((n as f64).sqrt() * wide as f64, along, b)
    };
    let mut boxes = vec![weigh(used)];
    while boxes.len() < n {
        let all = boxes.iter().enumerate();
        let Some((at, w)) = all
            .map(|(i, b)| (i, b.0))
            .max_by(|a, b| a.1.total_cmp(&b.1))
        else {
            break;
        };
        if w <= 0.0 {
            break;
        }
        let (_, along, mut b) = boxes.swap_remove(at);
        b.sort_by_key(|c| part(*c, along));
        let half: u64 = b.iter().map(|c| count[*c] as u64).sum::<u64>() / 2;
        let mut seen = 0;
        let mut cut = b
            .iter()
            .position(|c| {
                seen += count[*c] as u64;
                seen >= half
            })
            .unwrap_or(0)
            + 1;
        cut = cut.clamp(1, b.len() - 1);
        let rest = b.split_off(cut);
        boxes.push(weigh(b));
        boxes.push(weigh(rest));
    }
    let mut colours: Vec<[u8; 3]> = boxes
        .iter()
        .map(|b| &b.2)
        .filter(|b| !b.is_empty())
        .map(|b| {
            let n: u64 = b.iter().map(|c| count[*c] as u64).sum::<u64>().max(1);
            std::array::from_fn(|i| (b.iter().map(|c| sum[*c][i]).sum::<u64>() / n) as u8)
        })
        .collect();
    colours.resize(n, [0; 3]);
    // The nearest of them to every colour there is in the images (the first, of
    // those as near). Their parts one after the other: so many go in one step.
    let of = |i: usize| colours.iter().map(|c| c[i] as i32).collect::<Vec<_>>();
    let (red, green, blue) = (of(0), of(1), of(2));
    let mut off = vec![0; n];
    let mut nearest = |c: usize| {
        let mid: [i32; 3] = std::array::from_fn(|i| (part(c, i) * 8 + 4) as i32);
        let all = red.iter().zip(&green).zip(&blue);
        for (off, ((r, g), b)) in off.iter_mut().zip(all) {
            // (The eye takes green the most seriously, blue the least.)
            let (r, g, b) = (r - mid[0], g - mid[1], b - mid[2]);
            *off = r * r * 3 + g * g * 5 + b * b * 2;
        }
        let least = off.iter().copied().min().unwrap_or(0);
        off.iter().position(|o| *o == least).unwrap_or(0) as u8
    };
    if step > 1 {
        // (Those that were passed over, too.)
        for p in frames.iter().flat_map(|f| &f.px) {
            count[cell(*p)] = 1;
        }
    }
    let table = (0..1 << 15)
        .map(|c| if count[c] > 0 { nearest(c) } else { 0 })
        .collect();
    (colours, table)
}

/// A moving picture, over and over. `hundredths`: how long each image stays.
pub fn gif(frames: &[Image], hundredths: u16) -> Vec<u8> {
    let Some(first) = frames.first() else {
        return Vec::new();
    };
    let (w, h) = (first.w, first.h);
    let (colours, table) = palette(frames, COLOURS);
    let word = |v: usize| (v as u16).to_le_bytes();
    let mut out = b"GIF89a".to_vec();
    out.extend(word(w));
    out.extend(word(h));
    out.extend([0xf7, 0, 0]);
    out.extend(colours.as_flattened());
    out.extend([0; 3]);
    out.extend(b"\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00");
    let mut old: Vec<u8> = Vec::new();
    for f in frames.iter().filter(|f| f.w == w && f.h == h) {
        let new: Vec<u8> = f.px.iter().map(|p| table[cell(*p)]).collect();
        // Only the rows and columns with something new in them, and there
        // only what is new.
        let differs = |i: usize| old.is_empty() || old[i] != new[i];
        let rows: Vec<usize> = (0..h)
            .filter(|y| (0..w).any(|x| differs(y * w + x)))
            .collect();
        let (y0, y1) = match (rows.first(), rows.last()) {
            (Some(a), Some(b)) => (*a, *b + 1),
            _ => (0, 1),
        };
        let col = |x: &usize| (y0..y1).any(|y| differs(y * w + x));
        let x0 = (0..w).find(col).unwrap_or(0);
        let x1 = (0..w).rev().find(col).unwrap_or(0) + 1;
        let dots: Vec<u8> = (y0..y1)
            .flat_map(|y| y * w + x0..y * w + x1)
            .map(|i| if differs(i) { new[i] } else { AS_BEFORE })
            .collect();
        out.extend([0x21, 0xf9, 4, 0b101]);
        out.extend(hundredths.to_le_bytes());
        out.extend([AS_BEFORE, 0, 0x2c]);
        for v in [x0, y0, x1 - x0, y1 - y0] {
            out.extend(word(v));
        }
        out.push(0);
        lzw(&dots, &mut out);
        old = new;
    }
    out.push(0x3b);
    out
}

/// GIF's own packing: runs met before go as one number.
fn lzw(dots: &[u8], out: &mut Vec<u8>) {
    const CLEAR: u16 = 256;
    const END: u16 = 257;
    out.push(8);
    let mut packed: Vec<u8> = Vec::new();
    let (mut acc, mut bits) = (0u32, 0u32);
    let mut size = 9;
    let mut put = |code: u16, size: u32| {
        acc |= (code as u32) << bits;
        bits += size;
        while bits >= 8 {
            packed.push(acc as u8);
            acc >>= 8;
            bits -= 8;
        }
    };
    put(CLEAR, size);
    // For every run: what it is with one more colour after it.
    let mut next: Vec<u16> = vec![0; 4096 * 256];
    let mut free = END + 1;
    let mut run: Option<u16> = None;
    for d in dots {
        let Some(r) = run else {
            run = Some(*d as u16);
            continue;
        };
        let at = r as usize * 256 + *d as usize;
        if next[at] != 0 {
            run = Some(next[at]);
            continue;
        }
        put(r, size);
        if free < 4096 {
            next[at] = free;
            if free == 1 << size {
                size += 1;
            }
            free += 1;
        } else {
            put(CLEAR, size);
            next.fill(0);
            free = END + 1;
            size = 9;
        }
        run = Some(*d as u16);
    }
    if let Some(r) = run {
        put(r, size);
        // (The reader has made one more run out of that.)
        if free < 4096 && free == 1 << size {
            size += 1;
        }
    }
    put(END, size);
    put(0, 7);
    for part in packed.chunks(255) {
        out.push(part.len() as u8);
        out.extend(part);
    }
    out.push(0);
}

pub fn base64(data: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16
            | (*c.get(1).unwrap_or(&0) as u32) << 8
            | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            out.push(if i <= c.len() {
                ABC[(n >> (18 - 6 * i)) as usize & 63] as char
            } else {
                '='
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const CLEAR_DAY: Haze = Haze {
        colour: [0.0, 0.0, 0.0],
        from: 1000.0,
        to: 2000.0,
    };

    fn corner(x: f32, y: f32, z: f32, c: Rgb) -> Corner {
        Corner {
            x,
            y,
            q: 1.0 / z,
            c,
        }
    }

    /// The screen as it is painted, before it is halved.
    fn screen(r: &mut Raster) -> (Vec<[u8; 3]>, Vec<f32>) {
        let mut all = Vec::new();
        let depth = r.paint(|_, part| all.extend(part.iter().map(|d| parts(*d))));
        (all, depth.q.clone())
    }

    #[test]
    fn the_nearer_one_is_in_front() {
        let mut r = Raster::new(20, 20, CLEAR_DAY);
        let (red, blue) = (hex(0xff0000), hex(0x0000ff));
        let big = |z, c| {
            [
                corner(-5.0, -5.0, z, c),
                corner(45.0, -5.0, z, c),
                corner(-5.0, 45.0, z, c),
            ]
        };
        let both = |r: &mut Raster| {
            r.triangle(big(5.0, red), 1.0);
            r.triangle(big(9.0, blue), 1.0);
        };
        both(&mut r);
        let (px, q) = screen(&mut r);
        assert!(px.iter().all(|p| *p == [255, 0, 0]));
        assert!(q.iter().all(|q| (q - 0.2).abs() < 1e-6));
        // Half through: red and blue, and the distance stays.
        both(&mut r);
        r.triangle(big(2.0, blue), 0.5);
        let (px, q) = screen(&mut r);
        assert!(px.iter().all(|p| *p == [127, 0, 127]), "{:?}", px[0]);
        assert!(q.iter().all(|q| (q - 0.2).abs() < 1e-6));
        // In front of everything, whatever its distance: which stays, too.
        both(&mut r);
        r.in_front();
        r.triangle(big(90.0, blue), 1.0);
        let (px, q) = screen(&mut r);
        assert!(px.iter().all(|p| *p == [0, 0, 255]), "{:?}", px[0]);
        assert!(q.iter().all(|q| (q - 0.2).abs() < 1e-6));
    }

    #[test]
    fn neighbours_leave_no_gap() {
        // A fan of triangles around a point covers every point once.
        let mut r = Raster::new(64, 64, CLEAR_DAY);
        let white = hex(0xffffff);
        let rim: Vec<Corner> = (0..13)
            .map(|i| {
                let a = i as f32 / 13.0 * std::f32::consts::TAU;
                corner(31.3 + a.cos() * 80.0, 30.7 + a.sin() * 80.0, 4.0, white)
            })
            .collect();
        for i in 0..13 {
            let t = [corner(31.3, 30.7, 4.0, white), rim[i], rim[(i + 1) % 13]];
            r.triangle(t, 0.5);
        }
        let px = screen(&mut r).0;
        assert!(px.iter().all(|p| *p == [127; 3]), "{:?}", px[0]);
    }

    #[test]
    fn haze_hides_what_is_far() {
        let haze = Haze {
            colour: hex(0x8ec5f5),
            from: 70.0,
            to: 230.0,
        };
        let mut r = Raster::new(8, 8, haze);
        for (z, want) in [(10.0, [0, 0, 0]), (400.0, [0x8e, 0xc5, 0xf5])] {
            let c = [0.0; 3];
            r.triangle(
                [
                    corner(-5.0, -5.0, z, c),
                    corner(45.0, -5.0, z, c),
                    corner(-5.0, 45.0, z, c),
                ],
                1.0,
            );
            assert_eq!(screen(&mut r).0[27], want, "{z}");
        }
    }

    /// Numbers that are the same each time, 0..1.
    fn dice(seed: u32) -> impl FnMut() -> f32 {
        let mut s = seed;
        move || {
            s = s.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (s >> 8) as f32 / (1 << 24) as f32
        }
    }

    /// A triangle painted the plain way: on all of the screen at once, point
    /// after point, each by what it is more than the one before.
    fn plainly(
        w: usize,
        t: [Corner; 3],
        solid: f32,
        r: &Raster,
        px: &mut [[u8; 3]],
        q: &mut [f32],
    ) {
        let [a, b, c] = t;
        let h = px.len() / w;
        let (ax, ay) = (a.x as f64, a.y as f64);
        let (ux, uy) = (b.x as f64 - ax, b.y as f64 - ay);
        let (vx, vy) = (c.x as f64 - ax, c.y as f64 - ay);
        let area = ux * vy - vx * uy;
        if area.abs() < 1e-9 || !area.is_finite() {
            return;
        }
        let slope = |u: f32, v: f32| {
            let (u, v) = (u as f64, v as f64);
            ((u * vy - v * uy) / area, (v * ux - u * vx) / area)
        };
        let (qx, qy) = slope(b.q - a.q, c.q - a.q);
        let plain = a.c == b.c && a.c == c.c;
        let tints: [(f64, f64); 3] = std::array::from_fn(|i| {
            if plain {
                (0.0, 0.0)
            } else {
                slope(b.c[i] * b.q - a.c[i] * a.q, c.c[i] * c.q - a.c[i] * a.q)
            }
        });
        let upto = |v: f64, n: usize| v.ceil().clamp(0.0, n as f64) as usize;
        let row = |y: f32| upto(y as f64 - 0.5, h);
        let haze = parts(r.haze);
        let over = |a: [u8; 3], b: [u8; 3], t: i32| -> [u8; 3] {
            std::array::from_fn(|i| {
                let (a, b) = (a[i] as i32, b[i] as i32);
                (a + (((b - a) * t) >> 8)) as u8
            })
        };
        for y in row(a.y.min(b.y).min(c.y))..row(a.y.max(b.y).max(c.y)) {
            let yc = y as f64 + 0.5;
            let (mut lo, mut hi) = (f64::MAX, f64::MIN);
            for (p, r) in [(&a, &b), (&b, &c), (&c, &a)] {
                let (p, r) = if p.y <= r.y { (p, r) } else { (r, p) };
                let (py, ry) = (p.y as f64, r.y as f64);
                if py <= yc && ry > yc {
                    let x = p.x as f64 + (yc - py) * (r.x as f64 - p.x as f64) / (ry - py);
                    (lo, hi) = (lo.min(x), hi.max(x));
                }
            }
            if lo > hi {
                continue;
            }
            let (x0, x1) = (upto(lo - 0.5, w), upto(hi - 0.5, w));
            let (dx, dy) = (x0 as f64 + 0.5 - ax, yc - ay);
            let mut far = (a.q as f64 + dx * qx + dy * qy) as f32;
            let mut tint: Rgb = std::array::from_fn(|i| {
                ((a.c[i] * a.q) as f64 + dx * tints[i].0 + dy * tints[i].1) as f32
            });
            for k in y * w + x0..y * w + x1.max(x0) {
                if far > q[k] {
                    let now = bytes(if plain {
                        a.c
                    } else {
                        tint.map(|v| v * (1.0 / far))
                    });
                    if solid < 1.0 {
                        px[k] = over(px[k], now, (solid * 256.0) as i32);
                    } else {
                        q[k] = far;
                        px[k] = now;
                        if far < r.near {
                            let i = far * ((VEIL - 1) as f32 / r.near);
                            px[k] = over(now, haze, r.veil[i as usize] as i32);
                        }
                    }
                }
                far += qx as f32;
                for i in 0..3 {
                    tint[i] += tints[i].0 as f32;
                }
            }
        }
    }

    /// Part by part and many points at once, or all of it one after the other:
    /// the same to the last bit.
    #[test]
    fn every_point_is_what_it_would_be_painted_plainly() {
        let haze = Haze {
            colour: hex(0x8ec5f5),
            from: 70.0,
            to: 230.0,
        };
        let mut shown = 0;
        // (One that is painted in several parts, a small one, and a thin one.)
        for (k, (w, h)) in [(900, 700), (64, 48), (6, 300)].into_iter().enumerate() {
            let mut roll = dice(k as u32 + 5);
            let mut r = Raster::new(w, h, haze);
            for round in 0..6 {
                let mut px = vec![parts(r.haze); w * h];
                let mut q = vec![0.0; w * h];
                let mut before = None;
                for i in 0..400 {
                    if i == 380 && round % 2 == 0 {
                        r.in_front();
                        before = Some(std::mem::replace(&mut q, vec![0.0; w * h]));
                    }
                    // Of all sizes, near and far, some far out of the screen,
                    // some of one colour, some of light; and some so narrow
                    // that there is hardly anything to them.
                    let size = [3.0, 30.0, 400.0, 5000.0][(roll() * 4.0) as usize];
                    let (x, y) = (roll() * w as f32, roll() * h as f32);
                    let far = 0.06 + roll() * roll() * roll() * 400.0;
                    let one: Rgb = std::array::from_fn(|_| roll() * 255.0);
                    let (kind, flat) = (i % 7, roll());
                    let t: [Corner; 3] = std::array::from_fn(|n| Corner {
                        x: x + (roll() - 0.5) * size,
                        y: if kind == 3 && n > 0 {
                            y
                        } else {
                            y + (roll() - 0.5) * size
                        },
                        q: 1.0
                            / if flat < 0.3 {
                                far
                            } else {
                                far * (0.5 + roll())
                            },
                        c: match kind {
                            0 | 1 => one,
                            2 => [0.0, 255.0, roll() * 255.0],
                            _ => std::array::from_fn(|_| roll() * 255.0),
                        },
                    });
                    let solid = if kind == 4 { roll() } else { 1.0 };
                    r.triangle(t, solid);
                    plainly(w, t, solid, &r, &mut px, &mut q);
                }
                let (got, depth) = screen(&mut r);
                assert!(got == px, "{w} x {h}, round {round}");
                let want = before.unwrap_or(q);
                let same = |(a, b): (&f32, &f32)| a.to_bits() == b.to_bits();
                assert!(
                    want.iter().zip(&depth).all(same),
                    "{w} x {h}, round {round}"
                );
                shown += want.iter().filter(|q| **q > 0.0).count();
            }
        }
        assert!(shown > 3_000_000, "{shown}");
    }

    /// Adding again and again is what it is taken for: no sum is off.
    #[test]
    fn sums_are_even_as_long_as_it_says() {
        let mut roll = dice(1);
        let (mut long, mut short) = (0, 0);
        for i in 0..200_000 {
            let of = |v: f32| (v * 60.0 - 30.0).exp2();
            let x = of(roll()) * if i % 9 == 0 { -1.0 } else { 1.0 };
            // (Steps of every size: also ones that are lost in the rounding,
            // and ones that end at just a half of the last place.)
            let mut s = x * (roll() - 0.5) * [1.0, 1e-3, 1e-6, 1e-7][i % 4];
            if i % 5 == 0 {
                s = f32::from_bits(x.to_bits() & 0x7f80_0000) * (i % 7) as f32 / (1 << 24) as f32;
            }
            let x = if i % 1000 == 0 { 0.0 } else { x };
            let ([by], [far]) = evenly([x], [s]);
            let n = (far as usize).clamp(1, 300);
            let mut sum = x;
            for k in 0..n {
                let at = x + k as f32 * by;
                assert_eq!(at.to_bits(), sum.to_bits(), "{x} + {k} x {s}");
                sum += s;
            }
            long += (n == 300) as u32;
            short += (n == 1) as u32;
        }
        assert!(long > 50_000 && short > 1000, "{long} {short}");
    }

    /// Lines and circles look only where they are: nothing of them is missing.
    #[test]
    fn strokes_are_whole() {
        let mut roll = dice(4);
        let c = hex(0xff8040);
        for i in 0..400 {
            let long = [20.0, 200.0, 900.0][i % 3];
            let mut at = || (roll() - 0.3) * long;
            let (a, mut b) = ([at(), at()], [at(), at()]);
            match i % 10 {
                0 => b[0] = a[0],
                1 => b[1] = a[1],
                2 => b = a,
                _ => {}
            }
            let (wide, r) = (0.5 + roll() * 9.0, roll() * long);
            let mut near = Image::new(150, 120, [40.0; 3]);
            let mut all = near.clone();
            let everywhere = [0.0, 0.0, 150.0, 120.0];
            if i % 2 == 0 {
                near.line(a, b, wide, c, 0.7);
                let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
                let len2 = dx * dx + dy * dy;
                all.paint(everywhere, c, 0.7, |x, y| {
                    let along = (x - a[0]) * dx + (y - a[1]) * dy;
                    let t = if len2 > 0.0 {
                        (along / len2).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    wide / 2.0 + 0.5 - (x - a[0] - dx * t).hypot(y - a[1] - dy * t)
                });
            } else {
                near.circle(a[0], a[1], r, wide, c, 0.7);
                all.paint(everywhere, c, 0.7, |x, y| {
                    wide / 2.0 + 0.5 - ((x - a[0]).hypot(y - a[1]) - r).abs()
                });
            }
            assert!(near == all, "{i}: {a:?} {b:?}, {r} round, {wide} wide");
        }
    }

    /// Bent, many points at once: what `between` says for each of them.
    #[test]
    fn a_row_is_what_lies_between() {
        let mut roll = dice(9);
        let (w, h) = (57, 41);
        let px: Vec<Dot> = (0..w * h)
            .map(|_| dot([roll() * 256.0, roll() * 256.0, roll() * 256.0].map(|v| v as u8)))
            .collect();
        let img = Image {
            w,
            h,
            px: px.iter().map(|d| parts(*d)).collect(),
        };
        let half = Half { w, h, px };
        for n in [1, 15, 16, 17, 200] {
            let mut on = Across::default();
            let at: Vec<(f32, f32)> = (0..n)
                .map(|_| (roll() * 70.0 - 5.0, 0.6 + roll() * 0.4))
                .collect();
            for (x, cos) in &at {
                half.across(&mut on, *x, *cos);
            }
            for _ in 0..40 {
                let (mid, t, f) = (roll() * 41.0, roll() - 0.5, roll() * 60.0);
                let mut to = vec![[0; 3]; n];
                half.row(&on, mid, t, f, &mut to);
                for ((x, cos), to) in at.iter().zip(to) {
                    assert_eq!(to, img.between(*x, mid - t / cos * f - 0.5));
                }
            }
        }
    }

    /// Reads back a PNG of ours, and how many colours it has.
    fn unpng(b: &[u8]) -> (Image, usize) {
        assert_eq!(&b[..8], b"\x89PNG\r\n\x1a\n");
        let num = |i: usize| u32::from_be_bytes(b[i..i + 4].try_into().unwrap()) as usize;
        let (w, h) = (num(16), num(20));
        let (mut at, mut packed, mut list) = (8, Vec::new(), Vec::new());
        while at < b.len() {
            let n = num(at);
            let (name, data) = (&b[at + 4..at + 8], &b[at + 8..at + 8 + n]);
            let mut crc = flate2::Crc::new();
            crc.update(name);
            crc.update(data);
            assert_eq!(crc.sum() as usize, num(at + 8 + n));
            match name {
                b"IDAT" => packed.extend(data),
                b"PLTE" => list.extend(data.as_chunks::<3>().0),
                _ => {}
            }
            at += 12 + n;
        }
        let mut raw = Vec::new();
        std::io::Read::read_to_end(&mut flate2::read::ZlibDecoder::new(&packed[..]), &mut raw)
            .unwrap();
        assert_eq!(raw.len(), (w + 1) * h);
        let px = raw
            .chunks(w + 1)
            .flat_map(|row| row[1..].iter().map(|k| list[*k as usize]))
            .collect();
        (Image { w, h, px }, list.len())
    }

    /// How far off the colours are: on the whole, and at worst.
    fn off(a: &Image, b: &Image) -> (f32, u8) {
        assert_eq!((a.w, a.h), (b.w, b.h));
        let one = |(p, q): (&[u8; 3], &[u8; 3])| (0..3).map(|i| p[i].abs_diff(q[i])).max().unwrap();
        let all: Vec<u8> = a.px.iter().zip(&b.px).map(one).collect();
        let sum: u32 = all.iter().map(|v| *v as u32).sum();
        (sum as f32 / all.len() as f32, *all.iter().max().unwrap())
    }

    fn sketch() -> Image {
        let mut i = Image::new(90, 60, hex(0x336699));
        i.line([5.0, 50.0], [80.0, 8.0], 3.0, hex(0xffcc00), 1.0);
        i.disc(30.0, 20.0, 9.0, hex(0xff3030), 0.7);
        i.circle(60.0, 40.0, 12.0, 2.0, hex(0xffffff), 1.0);
        i.shape(&[[2.0, 2.0], [20.0, 4.0], [9.0, 18.0]], hex(0x00aa44), 1.0);
        i.plate(50.0, 50.0, 8.0, "#7 bot-3", hex(0xffffff));
        i
    }

    fn noise() -> Image {
        let mut n = 12345u32;
        let mut f = Image::new(200, 150, [0.0; 3]);
        for p in &mut f.px {
            n = n.wrapping_mul(1664525).wrapping_add(1013904223);
            *p = [(n >> 24) as u8, (n >> 16) as u8, (n >> 8) as u8];
        }
        f
    }

    #[test]
    fn a_png_comes_back_as_it_was() {
        let i = sketch();
        let (back, colours) = unpng(&png(&i, 100_000));
        let (mean, most) = off(&i, &back);
        assert!(mean < 2.0 && most < 48, "{mean} {most}");
        assert_eq!(colours, COLOURS);
        // With little room: fewer colours, and still the same picture.
        let (list, dots) = with(&i, 64);
        let (back, colours) = unpng(&png(&i, png_of(&i, &list, &dots, 9).len()));
        assert_eq!(colours, 64);
        assert!(off(&i, &back).0 < 4.0, "{}", off(&i, &back).0);
        // With hardly any: a smaller one.
        let small = png(&noise(), 9000);
        assert!(small.len() <= 9000, "{}", small.len());
        assert!((60..200).contains(&unpng(&small).0.w));
    }

    /// Plays a GIF of ours: every image it shows, as numbers of the palette.
    fn ungif(b: &[u8]) -> (Vec<[u8; 3]>, Vec<Vec<u8>>) {
        let word = |i: usize| u16::from_le_bytes([b[i], b[i + 1]]) as usize;
        assert_eq!(&b[..6], b"GIF89a");
        let (w, h) = (word(6), word(8));
        let colours = b[13..13 + 768].as_chunks::<3>().0.to_vec();
        let mut at = 13 + 768;
        let mut shown = vec![0u8; w * h];
        let mut out = Vec::new();
        loop {
            match b[at] {
                0x21 => {
                    at += 2;
                    while b[at] != 0 {
                        at += b[at] as usize + 1;
                    }
                    at += 1;
                }
                0x2c => {
                    let (x, y, iw, ih) = (word(at + 1), word(at + 3), word(at + 5), word(at + 7));
                    assert_eq!(b[at + 10], 8);
                    at += 11;
                    let mut data = Vec::new();
                    while b[at] != 0 {
                        let n = b[at] as usize;
                        data.extend(&b[at + 1..at + 1 + n]);
                        at += n + 1;
                    }
                    at += 1;
                    let dots = unlzw(&data);
                    assert_eq!(dots.len(), iw * ih);
                    for (k, d) in dots.iter().enumerate() {
                        if *d != AS_BEFORE {
                            shown[(y + k / iw) * w + x + k % iw] = *d;
                        }
                    }
                    out.push(shown.clone());
                }
                0x3b => return (colours, out),
                b => panic!("{b:#x} at {at}"),
            }
        }
    }

    fn unlzw(data: &[u8]) -> Vec<u8> {
        let mut runs: Vec<Vec<u8>> = Vec::new();
        let start = |runs: &mut Vec<Vec<u8>>| {
            *runs = (0..=255u8).map(|v| vec![v]).collect();
            runs.extend([vec![], vec![]]);
        };
        start(&mut runs);
        let (mut at, mut size, mut out) = (0usize, 9, Vec::new());
        let mut old: Option<Vec<u8>> = None;
        loop {
            let code = (0..size).fold(0usize, |c, i| {
                c | ((data[(at + i) / 8] as usize >> ((at + i) % 8)) & 1) << i
            });
            at += size;
            match code {
                256 => {
                    start(&mut runs);
                    size = 9;
                    old = None;
                    continue;
                }
                257 => return out,
                _ => {}
            }
            let run = match (runs.get(code), &old) {
                (Some(r), _) => r.clone(),
                (None, Some(o)) => {
                    let mut r = o.clone();
                    r.push(o[0]);
                    r
                }
                _ => panic!("a run never met"),
            };
            out.extend(&run);
            if let Some(mut o) = old.take()
                && runs.len() < 4096
            {
                o.push(run[0]);
                runs.push(o);
                if runs.len() == 1 << size && size < 12 {
                    size += 1;
                }
            }
            old = Some(run);
        }
    }

    #[test]
    fn a_gif_plays_what_was_drawn() {
        let mut frames = vec![sketch(); 4];
        frames[1].disc(70.0, 20.0, 6.0, hex(0xffffff), 1.0);
        frames[3].rect(0.0, 0.0, 90.0, 60.0, hex(0x223344), 0.5);
        let (colours, shown) = ungif(&gif(&frames, 10));
        assert_eq!(shown.len(), 4);
        for (f, s) in frames.iter().zip(&shown) {
            let px = s.iter().map(|k| colours[*k as usize]).collect();
            // (The odd point on an edge may be a little off.)
            let (mean, most) = off(f, &Image { px, ..*f });
            assert!(mean < 2.0 && most < 48, "{mean} {most}");
        }
    }

    #[test]
    fn a_gif_of_noise_goes_over_the_longest_codes() {
        // Enough different runs to fill the table several times.
        let f = noise();
        let (_, table) = palette(std::slice::from_ref(&f), COLOURS);
        let want: Vec<u8> = f.px.iter().map(|p| table[cell(*p)]).collect();
        let (_, shown) = ungif(&gif(std::slice::from_ref(&f), 10));
        assert_eq!(shown, vec![want]);
    }

    #[test]
    fn words() {
        assert_eq!(width("", 12.0), 0.0);
        assert_eq!(width("AB", 6.0), 10.0);
        // (Japanese has no letters here: only what is around it is written.)
        assert_eq!(width("#7 いがりん", 6.0), width("#7 ", 6.0));
        for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#-_/+%=<>*?().,:!' ".chars() {
            let (s, _) = glyph(c).unwrap();
            for d in s.split(['|', ' ']).filter(|d| !d.is_empty()) {
                let d = d.as_bytes();
                assert!(d.len() == 2 && (b'0'..=b'4').contains(&d[0]), "{c}");
                assert!((b'0'..=b'7').contains(&d[1]), "{c}");
            }
        }
        // Off the edge is no harm.
        let mut i = Image::new(20, 10, [0.0; 3]);
        i.plate(-50.0, 500.0, 8.0, "far away", hex(0xffffff));
        i.line([-9.0, -9.0], [99.0, 99.0], 4.0, hex(0xffffff), 1.0);
        i.put(&sketch(), 15, 5);
    }

    #[test]
    fn base64_as_everyone_writes_it() {
        for (a, b) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foobar", "Zm9vYmFy"),
        ] {
            assert_eq!(base64(a.as_bytes()), b);
        }
    }
}
