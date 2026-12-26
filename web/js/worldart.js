// Surfaces and skies for the themes (themes.js), painted here with canvas
// rather than loaded: every picture is made from a few numbers and colours,
// the same one each time (the noise has a fixed seed).
//
// A surface is a square that tiles. A sky is a panorama (equirectangular,
// twice as wide as high: the horizon across the middle, straight up along
// the top edge); its lower half is the haze at the horizon, which the
// ground hides.

const DEG = Math.PI / 180;

/// A small seeded random number generator (mulberry32).
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- noise and colours

const PERM = (() => {
  const r = rng(1995);
  const p = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  return p;
})();

const hash3 = (x, y, z) => PERM[(PERM[(PERM[x & 255] + y) & 255] + z) & 255] / 255;
const ease = (t) => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const step = (a, b, t) => ease(clamp01((t - a) / (b - a)));

/// Smooth noise in space, 0 to 1.
function noise(x, y, z) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const u = ease(x - xi);
  const v = ease(y - yi);
  const w = ease(z - zi);
  const row = (j, k) => mix(hash3(xi, yi + j, zi + k), hash3(xi + 1, yi + j, zi + k), u);
  return mix(mix(row(0, 0), row(1, 0), v), mix(row(0, 1), row(1, 1), v), w);
}

function fbm(x, y, z, octaves) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(x, y, z);
    norm += amp;
    amp *= 0.5;
    x = x * 2.03 + 17.1;
    y = y * 2.03 + 9.2;
    z = z * 2.03 + 31.7;
  }
  return sum / norm;
}

/// '#rrggbb' or 0xrrggbb → [r, g, b] (0 to 255).
export function rgb(c) {
  const n = typeof c === 'string' ? parseInt(c.slice(1), 16) : c;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const blend = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const css = (c) => `rgb(${c.map((v) => Math.round(v)).join(',')})`;

/// Colours along a line: [[at, colour], …] in order of `at`.
function ramp(stops, t) {
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) return blend(stops[i - 1][1], stops[i][1], clamp01((t - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0])));
  }
  return stops[stops.length - 1][1];
}

// ---------------------------------------------------------------- canvases

function canvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

/// A sky from a function of the direction: colour(x, y, z, up, az) with
/// `up` the angle above the horizon and `az` the one around (degrees).
function sky(W, horizon, colour) {
  const H = W / 2;
  const [c, g] = canvas(W, H);
  g.fillStyle = css(horizon);
  g.fillRect(0, 0, W, H);
  const img = g.createImageData(W, H / 2);
  const d = img.data;
  for (let j = 0; j < H / 2; j++) {
    const up = (0.5 - (j + 0.5) / H) * Math.PI;
    const y = Math.sin(up);
    const r = Math.cos(up);
    for (let i = 0; i < W; i++) {
      const a = ((i + 0.5) / W - 0.5) * Math.PI * 2;
      const col = colour(r * Math.cos(a), y, r * Math.sin(a), up / DEG, a / DEG);
      const k = (j * W + i) * 4;
      d[k] = col[0];
      d[k + 1] = col[1];
      d[k + 2] = col[2];
      d[k + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return [c, g];
}

/// A square of n × n big pixels, each from colour(i, j).
function pixels(n, colour) {
  const [c, g] = canvas(n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      g.fillStyle = colour(i, j);
      g.fillRect(i, j, 1, 1);
    }
  }
  return c;
}

/// Specks over a surface, so that a flat colour does not look like plastic.
function specks(g, n, seed, amount) {
  const r = rng(seed);
  const img = g.getImageData(0, 0, n, n);
  const d = img.data;
  for (let k = 0; k < d.length; k += 4) {
    const v = (r() - 0.5) * amount;
    d[k] += v;
    d[k + 1] += v;
    d[k + 2] += v;
  }
  g.putImageData(img, 0, 0);
}

// ---------------------------------------------------------------- the pictures

const PAINTERS = {
  // ---- skies ----

  /// Fair-weather clouds on a blue sky.
  clouds({ horizon, top = '#2a63c4' }) {
    const h = rgb(horizon);
    const t = rgb(top);
    return sky(1024, h, (x, y, z, up) => {
      const base = blend(h, t, step(0, 62, up));
      // Flatter towards the horizon, as clouds seen from the side are.
      const s = 2.6;
      const d = fbm(x * s, y * s * 1.7, z * s, 5);
      const lit = fbm(x * s + 0.05, y * s * 1.7 + 0.22, z * s + 0.05, 4);
      const cover = step(0.5, 0.63, d) * step(1, 9, up);
      const shade = 236 + 19 * clamp01((d - lit) * 5 + 0.6) - 40 * step(0.62, 0.78, d);
      return blend(base, [shade, shade + 2, 255], cover);
    })[0];
  },

  /// A bright, glassy blue with soft beams of light.
  aero({ horizon }) {
    const h = rgb(horizon);
    const mid = rgb('#4bb0ea');
    const top = rgb('#0c58a8');
    return sky(1024, h, (x, y, z, up, az) => {
      const base = ramp([[0, h], [16, mid], [58, top], [90, rgb('#083f80')]], up);
      const beam = Math.max(0, Math.sin((az * 2 + up * 1.4) * DEG)) ** 6 + 0.8 * Math.max(0, Math.sin((az * 3 - up * 2.1 + 60) * DEG)) ** 9;
      const soft = fbm(x * 1.6, y * 1.6, z * 1.6, 3);
      // (Gone before the zenith: they go by the compass, and would all meet
      // there in a star, which a very wide view shows all the time.)
      const seen = step(2, 30, up) * (1 - step(46, 74, up));
      return blend(base, [255, 255, 255], clamp01(beam * 0.32 * soft * seen + 0.16 * step(0.5, 0.8, soft)));
    })[0];
  },

  /// Dusk over the sea front: a low sun, streaks of cloud lit from below
  /// and a skyline in the haze.
  sunset({ horizon, sun = -146 }) {
    const h = rgb(horizon);
    const W = 2048;
    const stops = [[0, h], [7, rgb('#ff8f7c')], [17, rgb('#f0668c')], [33, rgb('#9d4a9c')], [58, rgb('#4b2f86')], [90, rgb('#251b5c')]];
    const [c, g] = sky(W, h, (x, y, z, up, az) => {
      let off = Math.abs(az - sun);
      if (off > 180) off = 360 - off;
      const from = Math.hypot(off, up - 7);
      const base = blend(ramp(stops, up + off * 0.045), rgb('#ffe2a0'), 0.62 * Math.exp(-from / 13));
      const d = fbm(x * 2.2, y * 11, z * 2.2, 5);
      const cover = step(0.52, 0.7, d) * step(2, 9, up) * (1 - 0.6 * step(35, 75, up));
      const lit = blend(rgb('#ffc58a'), rgb('#7a3f8e'), clamp01(up / 38 + (d - 0.6) * 1.4));
      const col = blend(base, lit, cover * 0.75);
      return from < 4.6 ? blend([255, 246, 214], col, step(4.2, 4.6, from)) : col;
    });
    // The towers, a few degrees high, paler the farther they are.
    const r = rng(6);
    const perDeg = W / 360;
    for (const [far, tall, alpha] of [[1, 3.2, 0.32], [0, 4.6, 0.5]]) {
      for (let a = 0; a < 360; ) {
        const w = 0.8 + r() * 2.2;
        const crowd = noise(a / 22, far * 9, 3);
        const up = tall * (0.25 + 0.9 * r() * r() + 0.9 * step(0.45, 0.8, crowd));
        if (crowd > 0.3) {
          const x0 = a * perDeg;
          const y0 = W / 4 - up * perDeg;
          g.fillStyle = `rgba(74, 38, 104, ${alpha})`;
          g.fillRect(x0, y0, w * perDeg, up * perDeg);
          // Lit windows.
          g.fillStyle = `rgba(255, 226, 150, ${alpha})`;
          for (let y = y0 + 2; y < W / 4 - 3; y += 3) for (let x = x0 + 1; x < x0 + w * perDeg - 1; x += 3) if (r() < 0.16) g.fillRect(x, y, 1, 1);
        }
        a += w * (0.7 + r() * 0.9);
      }
    }
    // The haze over their feet.
    const mist = g.createLinearGradient(0, W / 4 - 3 * perDeg, 0, W / 4);
    mist.addColorStop(0, `rgba(${h.join(',')}, 0)`);
    mist.addColorStop(1, `rgb(${h.join(',')})`);
    g.fillStyle = mist;
    g.fillRect(0, W / 4 - 3 * perDeg, W, 3 * perDeg + 1);
    return c;
  },

  /// A black night with a few stars.
  night({ horizon }) {
    const h = rgb(horizon);
    const W = 1024;
    const [c, g] = canvas(W, W / 2);
    g.fillStyle = css(h);
    g.fillRect(0, 0, W, W / 2);
    const r = rng(42);
    for (let i = 0; i < 260; i++) {
      // Even over the dome (fewer near the top edge, which is one point).
      const up = Math.asin(0.06 + 0.94 * r());
      const v = 90 + Math.floor(r() * 165);
      g.fillStyle = `rgb(${v},${v},${Math.min(255, v + 20)})`;
      const s = r() < 0.16 ? 3 : 2;
      g.fillRect(Math.floor(r() * W), Math.floor((0.5 - up / Math.PI) * (W / 2)), s, s);
    }
    return c;
  },

  /// White with a few grey clouds, for one ink on paper.
  engraved({ horizon }) {
    const h = rgb(horizon);
    return sky(1024, h, (x, y, z, up) => {
      const d = fbm(x * 2.4, y * 5.4, z * 2.4, 4);
      const v = 255 - 74 * step(0.54, 0.7, d) * step(3, 10, up) - 60 * step(48, 90, up);
      return [v, v, v];
    })[0];
  },

  /// Clouds in big steps, one colour on another.
  pixelclouds({ horizon, sky: blue, cloud }) {
    const W = 1024;
    const [c, g] = canvas(W, W / 2);
    const b = rgb(blue);
    for (let j = 0; j < W / 4; j += 4) {
      g.fillStyle = css(blend(b, rgb(horizon), step(16, 1, 90 - (j / (W / 4)) * 90)));
      g.fillRect(0, j, W, 4);
    }
    g.fillStyle = css(rgb(horizon));
    g.fillRect(0, W / 4, W, W / 4);
    const r = rng(8);
    const px = 5;
    for (let k = 0; k < 22; k++) {
      const cx = Math.floor((k + r() * 0.7) * (W / 22));
      const cy = Math.floor((W / 4) * (0.44 + r() * 0.42));
      const lumps = 3 + Math.floor(r() * 3);
      g.fillStyle = cloud;
      for (let i = 0; i < lumps; i++) {
        const w = 5 + Math.floor(r() * 4);
        const tall = i === 0 || i === lumps - 1 ? 2 : 3 + Math.floor(r() * 3);
        const x = cx + i * 5 * px;
        for (const wrap of [0, -W]) {
          g.fillRect(x + wrap, cy - tall * px, w * px, tall * px);
          g.fillRect(x + wrap + px, cy - (tall + 1) * px, (w - 2) * px, px);
        }
      }
    }
    return c;
  },

  /// A flat blue with square clouds on one level, and a square sun.
  blocksky({ horizon, blue = '#76a4ff', sun = [60, 38] }) {
    const h = rgb(horizon);
    const b = rgb(blue);
    const sx = Math.cos(sun[1] * DEG) * Math.cos(sun[0] * DEG);
    const sy = Math.sin(sun[1] * DEG);
    const sz = Math.cos(sun[1] * DEG) * Math.sin(sun[0] * DEG);
    const side = [-Math.sin(sun[0] * DEG), 0, Math.cos(sun[0] * DEG)];
    const rise = [side[1] * sz - side[2] * sy, side[2] * sx - side[0] * sz, side[0] * sy - side[1] * sx];
    return sky(1024, h, (x, y, z, up) => {
      let col = blend(h, b, step(0, 26, up));
      const f = x * sx + y * sy + z * sz;
      if (f > 0.9) {
        const u = Math.abs(x * side[0] + z * side[2]) / f;
        const v = Math.abs(x * rise[0] + y * rise[1] + z * rise[2]) / f;
        const m = Math.max(u, v);
        if (m < 0.17) col = blend(col, [255, 250, 200], m < 0.1 ? 1 : 0.25);
      }
      // The clouds: a sheet of squares overhead, fading into the distance.
      if (up > 4) {
        const cx = Math.floor((x / y) * 5);
        const cz = Math.floor((z / y) * 5);
        const n = noise(cx * 0.31 + 40, 0.5, cz * 0.22 + 7) + 0.25 * noise(cx * 0.9, 3.5, cz * 0.9);
        if (n > 0.72) col = blend(col, [255, 255, 255], 0.82 * step(4, 17, up));
      }
      return col;
    })[0];
  },

  // ---- surfaces ----

  /// Bricks, every other row shifted by half.
  brick({ brick, dark, mortar }) {
    const n = 256;
    const [c, g] = canvas(n);
    g.fillStyle = mortar;
    g.fillRect(0, 0, n, n);
    const r = rng(95);
    const a = rgb(brick);
    const b = rgb(dark);
    const w = n / 4;
    const h = n / 8;
    for (let j = 0; j < 8; j++) {
      for (let i = -1; i < 4; i++) {
        const x = i * w + (j % 2 ? w / 2 : 0);
        const col = blend(a, b, r() * 0.8);
        for (const at of [x, x + n]) {
          g.fillStyle = css(col);
          g.fillRect(at + 2, j * h + 2, w - 4, h - 4);
          g.fillStyle = 'rgba(255,255,255,0.22)';
          g.fillRect(at + 2, j * h + 2, w - 4, 3);
          g.fillStyle = 'rgba(0,0,0,0.25)';
          g.fillRect(at + 2, j * h + h - 5, w - 4, 3);
        }
      }
    }
    specks(g, n, 3, 26);
    return c;
  },

  /// Large raised blocks.
  blocks({ a, b }) {
    const n = 128;
    const [c, g] = canvas(n);
    const r = rng(12);
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) {
        const x = i * 64;
        const y = j * 64;
        g.fillStyle = css(blend(rgb(a), rgb(b), r()));
        g.fillRect(x, y, 64, 64);
        g.fillStyle = 'rgba(255,255,255,0.4)';
        g.fillRect(x, y, 64, 4);
        g.fillRect(x, y, 4, 64);
        g.fillStyle = 'rgba(0,0,0,0.4)';
        g.fillRect(x, y + 60, 64, 4);
        g.fillRect(x + 60, y, 4, 64);
      }
    }
    specks(g, n, 4, 18);
    return c;
  },

  /// Boards side by side.
  planks({ a, b }) {
    const n = 128;
    const [c, g] = canvas(n);
    const r = rng(21);
    for (let i = 0; i < 4; i++) {
      g.fillStyle = css(blend(rgb(a), rgb(b), r()));
      g.fillRect(0, i * 32, n, 32);
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.fillRect(0, i * 32 + 30, n, 2);
      g.fillStyle = 'rgba(0,0,0,0.12)';
      for (let k = 0; k < 5; k++) g.fillRect(r() * n, i * 32 + 4 + r() * 22, 20 + r() * 50, 1);
      g.fillStyle = '#3a2512';
      for (const x of [6, n - 10]) g.fillRect(x, i * 32 + 13, 4, 4);
    }
    specks(g, n, 5, 16);
    return c;
  },

  /// Smooth plaster with bands along it (the colour comes from the house).
  deco() {
    const n = 256;
    const [c, g] = canvas(n);
    g.fillStyle = '#f4f4f4';
    g.fillRect(0, 0, n, n);
    // World height runs up the picture: the bands go level around a house.
    for (const [y, h, col] of [[26, 7, '#ffffff'], [33, 3, '#c9c9c9'], [44, 7, '#ffffff'], [51, 3, '#c9c9c9'], [62, 7, '#ffffff'], [69, 3, '#c9c9c9']]) {
      g.fillStyle = col;
      g.fillRect(0, y, n, h);
    }
    specks(g, n, 9, 12);
    return c;
  },

  /// Uneven light over whatever colour is under it.
  grain({ from = 0.85 }) {
    const n = 128;
    const [c, g] = canvas(n);
    const img = g.createImageData(n, n);
    const TAU = Math.PI * 2;
    const r = rng(77);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        // Noise around two circles, so that the edges meet.
        const u = (i / n) * TAU;
        const v = (j / n) * TAU;
        const s = fbm(Math.cos(u) * 1.6 + 5, Math.sin(u) * 1.6 + Math.cos(v) * 1.6 + 9, Math.sin(v) * 1.6 + 3, 4);
        const k = (j * n + i) * 4;
        img.data[k] = img.data[k + 1] = img.data[k + 2] = 255 * clamp01(from + (1 - from) * (s * 1.5 + (r() - 0.5) * 0.7));
        img.data[k + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  },

  /// A palm's trunk: rings.
  palmbark() {
    const n = 64;
    const [c, g] = canvas(n);
    for (let j = 0; j < 8; j++) {
      const y = j * 8;
      const grad = g.createLinearGradient(0, y, 0, y + 8);
      grad.addColorStop(0, '#c4a27c');
      grad.addColorStop(0.75, '#9b7a58');
      grad.addColorStop(1, '#5e4632');
      g.fillStyle = grad;
      g.fillRect(0, y, n, 8);
    }
    specks(g, n, 6, 26);
    return c;
  },

  /// Rows of roof tiles.
  slats() {
    const n = 64;
    const [c, g] = canvas(n);
    for (let j = 0; j < 4; j++) {
      const grad = g.createLinearGradient(0, j * 16, 0, j * 16 + 16);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.8, '#cfcfcf');
      grad.addColorStop(1, '#8a8a8a');
      g.fillStyle = grad;
      g.fillRect(0, j * 16, n, 16);
    }
    return c;
  },

  // ---- in big pixels (16 to a side) ----

  /// Patches of a few colours.
  pixels({ colors }) {
    const r = rng(16);
    return pixels(16, () => colors[Math.floor(r() ** 1.3 * colors.length)]);
  },

  /// Four boards with ragged ends.
  pixelplanks({ a, b, gap }) {
    const r = rng(17);
    const seams = [11, 3, 14, 7];
    return pixels(16, (i, j) => {
      const row = Math.floor(j / 4);
      if (j % 4 === 3 || i === seams[row]) return gap;
      return css(blend(rgb(a), rgb(b), r() < 0.4 ? 1 : r() * 0.4));
    });
  },

  /// Round stones in mortar.
  pixelcobble({ a, b, gap }) {
    const r = rng(18);
    // Stones: the nearest of a few middles (wrapping), its edge the mortar.
    const mid = [[2, 2], [8, 1], [13, 4], [5, 7], [10, 8], [1, 11], [7, 13], [14, 12]];
    const shade = mid.map(() => r());
    const wrap = (d) => Math.min(Math.abs(d), 16 - Math.abs(d));
    return pixels(16, (i, j) => {
      const by = mid.map(([x, y], k) => [Math.hypot(wrap(i - x), wrap(j - y)), k]).sort((p, q) => p[0] - q[0]);
      if (by[1][0] - by[0][0] < 1.1) return gap;
      return css(blend(rgb(a), rgb(b), clamp01(shade[by[0][1]] + (r() - 0.5) * 0.4)));
    });
  },

  /// A box: a frame around boards.
  pixelcrate() {
    const r = rng(19);
    return pixels(16, (i, j) => {
      const edge = i < 2 || i > 13 || j < 2 || j > 13;
      if (i === 2 || i === 13 || j === 2 || j === 13) return '#6b4a22';
      if (edge) return r() < 0.5 ? '#b98f54' : '#a97f46';
      return i === j || i === 15 - j ? '#8a6433' : r() < 0.5 ? '#9c7440' : '#92693a';
    });
  },

  /// Bark: uneven upright lines.
  pixellog() {
    const r = rng(20);
    const cols = Array.from({ length: 16 }, () => r());
    return pixels(16, (i) => (cols[i] + (r() - 0.5) * 0.5 > 0.55 ? '#6e5532' : r() < 0.3 ? '#4a381e' : '#5b4626'));
  },
};

export const PAINTER_NAMES = Object.keys(PAINTERS);

const painted = new Map();

/// The picture `name` (a canvas), painted once per set of options.
export function paint(name, opts = {}) {
  const key = `${name} ${JSON.stringify(opts)}`;
  if (!painted.has(key)) painted.set(key, PAINTERS[name](opts || {}));
  return painted.get(key);
}
