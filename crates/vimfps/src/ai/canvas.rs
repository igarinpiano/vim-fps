//! Pictures, by hand: a screen with a depth to every point for what is in
//! space (`Raster`), a flat image for the lines and words over it (`Image`),
//! and the files they go out as: PNG, and GIF for the moving ones.

use std::io::Write;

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

/// `a` with `t` 256ths of `b` over it.
fn over(a: [u8; 3], b: [u8; 3], t: i32) -> [u8; 3] {
    std::array::from_fn(|i| {
        let (a, b) = (a[i] as i32, b[i] as i32);
        (a + (((b - a) * t) >> 8)) as u8
    })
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

/// A screen that knows how far away every point on it is.
pub struct Raster {
    pub w: usize,
    pub h: usize,
    pub px: Vec<[u8; 3]>,
    /// One over the distance (0: nothing there but sky).
    pub q: Vec<f32>,
    haze: [u8; 3],
    /// Where the haze begins, as one over the distance, and how much of it
    /// (in 256ths) lies over something there and farther, in even steps of
    /// one over the distance.
    near: f32,
    veil: Vec<i32>,
}

/// How finely the haze is worked out.
const VEIL: usize = 512;

impl Raster {
    pub fn new(w: usize, h: usize, haze: Haze) -> Raster {
        Raster {
            w,
            h,
            px: vec![bytes(haze.colour); w * h],
            q: vec![0.0; w * h],
            haze: bytes(haze.colour),
            near: 1.0 / haze.from,
            veil: (0..VEIL)
                .map(|i| {
                    let q = i as f32 / (VEIL - 1) as f32 / haze.from;
                    (haze.over(1.0 / q.max(1e-9)) * 256.0).round() as i32
                })
                .collect(),
        }
    }

    /// Forgets the distances: what comes next is in front of everything.
    pub fn in_front(&mut self) {
        self.q.fill(0.0);
    }

    /// `solid` 1 covers what is behind it; less lets it shine through (and
    /// hides nothing that is drawn later), and no haze lies over it: light.
    pub fn triangle(&mut self, t: [Corner; 3], solid: f32) {
        let [a, b, c] = t;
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
        let (qx, qy) = slope(b.q - a.q, c.q - a.q);
        let plain = a.c == b.c && a.c == c.c;
        // (Colours over the distance: those change evenly on the screen.)
        let tints: [(f64, f64); 3] = std::array::from_fn(|i| {
            if plain {
                (0.0, 0.0)
            } else {
                slope(b.c[i] * b.q - a.c[i] * a.q, c.c[i] * c.q - a.c[i] * a.q)
            }
        });
        let row = |y: f32| (y as f64 - 0.5).ceil().clamp(0.0, self.h as f64) as usize;
        let top = row(a.y.min(b.y).min(c.y));
        let end = row(a.y.max(b.y).max(c.y));
        let near = self.near;
        let veil = (VEIL - 1) as f32 / near;
        let flat = bytes(a.c);
        let through = (solid * 256.0) as i32;
        for y in top..end {
            let yc = y as f64 + 0.5;
            let (mut lo, mut hi) = (f64::MAX, f64::MIN);
            for (p, r) in [(&a, &b), (&b, &c), (&c, &a)] {
                // (Always from the upper end: neighbours agree on the edge.)
                let (p, r) = if p.y <= r.y { (p, r) } else { (r, p) };
                let (py, ry) = (p.y as f64, r.y as f64);
                if py <= yc && ry > yc {
                    let x = p.x as f64 + (yc - py) * (r.x as f64 - p.x as f64) / (ry - py);
                    lo = lo.min(x);
                    hi = hi.max(x);
                }
            }
            if lo > hi {
                continue;
            }
            let x0 = (lo - 0.5).ceil().clamp(0.0, self.w as f64) as usize;
            let x1 = (hi - 0.5).ceil().clamp(0.0, self.w as f64) as usize;
            let (dx, dy) = (x0 as f64 + 0.5 - ax, yc - ay);
            let mut q = (a.q as f64 + dx * qx + dy * qy) as f32;
            let step = qx as f32;
            let mut tint: Rgb = std::array::from_fn(|i| {
                ((a.c[i] * a.q) as f64 + dx * tints[i].0 + dy * tints[i].1) as f32
            });
            let steps: Rgb = tints.map(|t| t.0 as f32);
            let line = y * self.w + x0..y * self.w + x1.max(x0);
            for (old, px) in self.q[line.clone()].iter_mut().zip(&mut self.px[line]) {
                if q > *old {
                    let now = if plain {
                        flat
                    } else {
                        let z = 1.0 / q;
                        bytes(tint.map(|v| v * z))
                    };
                    if solid < 1.0 {
                        *px = over(*px, now, through);
                    } else {
                        *old = q;
                        *px = if q < near {
                            let far = self.veil[(q * veil) as usize];
                            over(now, self.haze, far)
                        } else {
                            now
                        };
                    }
                }
                q += step;
                for (t, s) in tint.iter_mut().zip(steps) {
                    *t += s;
                }
            }
        }
    }

    /// The picture at half the size: every point from four, which smooths
    /// the edges.
    pub fn halved(&self) -> Image {
        let (w, h) = (self.w / 2, self.h / 2);
        let mut px = Vec::with_capacity(w * h);
        for y in 0..h {
            let (r0, r1) = (y * 2 * self.w, (y * 2 + 1) * self.w);
            for x in 0..w {
                let four = [
                    self.px[r0 + x * 2],
                    self.px[r0 + x * 2 + 1],
                    self.px[r1 + x * 2],
                    self.px[r1 + x * 2 + 1],
                ];
                px.push(std::array::from_fn(|i| {
                    (four.iter().map(|p| p[i] as u16).sum::<u16>() / 4) as u8
                }));
            }
        }
        Image { w, h, px }
    }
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
        let across = |v: f32| v.clamp(0.0, self.w as f32) as usize;
        let down = |v: f32| v.clamp(0.0, self.h as f32) as usize;
        let (x0, x1) = (across(b[0].floor()), across(b[2].ceil() + 1.0));
        let (y0, y1) = (down(b[1].floor()), down(b[3].ceil() + 1.0));
        for y in y0..y1 {
            for x in x0..x1 {
                let k = cover(x as f32 + 0.5, y as f32 + 0.5);
                if k > 0.0 {
                    self.blend(x, y, c, a * k.min(1.0));
                }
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
        self.paint(around, c, alpha, |x, y| {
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
        self.paint([x - o, y - o, x + o, y + o], c, a, |px, py| {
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
        let x = x.clamp(0.0, self.w as f32 - 1.001);
        let y = y.clamp(0.0, self.h as f32 - 1.001);
        let (i, j) = (x as usize, y as usize);
        let (u, v) = (x - i as f32, y - j as f32);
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
    let mut out = png_of(img, COLOURS);
    for colours in [128, 64, 32] {
        if out.len() > room {
            out = png_of(img, colours);
        }
    }
    out
}

fn png_of(img: &Image, colours: usize) -> Vec<u8> {
    let (list, table) = palette(std::slice::from_ref(img), colours);
    let mut packed = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::best());
    let mut line = Vec::with_capacity(img.w + 1);
    for row in img.px.chunks(img.w) {
        line.clear();
        line.push(0);
        line.extend(row.iter().map(|p| table[cell(*p)]));
        // (Writing to memory does not fail.)
        let _ = packed.write_all(&line);
    }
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
        (0..3)
            .map(|i| {
                let of = |f: fn(usize, usize) -> usize, from| {
                    b.iter().map(|c| part(*c, i)).fold(from, f)
                };
                (of(usize::max, 0) - of(usize::min, 31), i)
            })
            .max()
            .unwrap_or((0, 0))
    };
    let mut boxes: Vec<Vec<usize>> = vec![used];
    while boxes.len() < n {
        let worth = |b: &Vec<usize>| {
            let n: u64 = b.iter().map(|c| count[*c] as u64).sum();
            (n as f64).sqrt() * spread(b).0 as f64
        };
        let Some((at, w)) = boxes
            .iter()
            .enumerate()
            .map(|(i, b)| (i, worth(b)))
            .max_by(|a, b| a.1.total_cmp(&b.1))
        else {
            break;
        };
        if w <= 0.0 {
            break;
        }
        let mut b = boxes.swap_remove(at);
        let along = spread(&b).1;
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
        boxes.push(b);
        boxes.push(rest);
    }
    let mut colours: Vec<[u8; 3]> = boxes
        .iter()
        .filter(|b| !b.is_empty())
        .map(|b| {
            let n: u64 = b.iter().map(|c| count[*c] as u64).sum::<u64>().max(1);
            std::array::from_fn(|i| (b.iter().map(|c| sum[*c][i]).sum::<u64>() / n) as u8)
        })
        .collect();
    colours.resize(n, [0; 3]);
    let nearest = |c: usize| {
        let mid: [i32; 3] = std::array::from_fn(|i| (part(c, i) * 8 + 4) as i32);
        let off = |p: &[u8; 3]| -> i32 {
            // (The eye takes green the most seriously, blue the least.)
            let d = |i: usize| p[i] as i32 - mid[i];
            d(0) * d(0) * 3 + d(1) * d(1) * 5 + d(2) * d(2) * 2
        };
        (0..n).min_by_key(|i| off(&colours[*i])).unwrap_or(0) as u8
    };
    let table = (0..1 << 15).map(nearest).collect();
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
        r.triangle(big(5.0, red), 1.0);
        r.triangle(big(9.0, blue), 1.0);
        assert!(r.px.iter().all(|p| *p == [255, 0, 0]));
        assert!(r.q.iter().all(|q| (q - 0.2).abs() < 1e-6));
        // Half through: red and blue, and the distance stays.
        r.triangle(big(2.0, blue), 0.5);
        assert!(r.px.iter().all(|p| *p == [127, 0, 127]), "{:?}", r.px[0]);
        assert!(r.q.iter().all(|q| (q - 0.2).abs() < 1e-6));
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
        assert!(r.px.iter().all(|p| *p == [127; 3]), "{:?}", r.px[0]);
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
            r.in_front();
            let c = [0.0; 3];
            r.triangle(
                [
                    corner(-5.0, -5.0, z, c),
                    corner(45.0, -5.0, z, c),
                    corner(-5.0, 45.0, z, c),
                ],
                1.0,
            );
            assert_eq!(r.px[27], want, "{z}");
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
        let (back, colours) = unpng(&png(&i, png_of(&i, 64).len()));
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
