// What the themes put behind the windows of the title screen (#deco), and
// the pixel pictures they use: desktops, a sunset, a field of blocks, a
// sheet. All of it is drawn here, from shapes and a few numbers.

import { rng } from './worldart.js';

// ---------------------------------------------------------------- pixels

/// A pixel picture as inline SVG: rows of letters, a pixel each; `palette`
/// gives the letters their colours (one without stays clear).
export function pix(rows, palette, cls = '') {
  const runs = new Map();
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      const c = row[x];
      let n = 1;
      while (row[x + n] === c) n++;
      if (palette[c]) runs.set(c, `${runs.get(c) || ''}M${x} ${y}h${n}v1h-${n}z`);
      x += n;
    }
  });
  const w = Math.max(...rows.map((r) => r.length));
  return svg(w, rows.length, [...runs].map(([c, d]) => [palette[c], d]), cls);
}

/// Shapes on a grid of w × h pixels: [colour, path], …
function svg(w, h, shapes, cls = '') {
  return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges">${shapes.map(([fill, d]) => `<path fill="${fill}" d="${d}"/>`).join('')}</svg>`;
}

// Capitals, digits and a few signs, seven dots high.
const GLYPHS = {
  A: '.###. #...# #...# ##### #...# #...# #...#',
  B: '####. #...# #...# ####. #...# #...# ####.',
  C: '.###. #...# #.... #.... #.... #...# .###.',
  D: '####. #...# #...# #...# #...# #...# ####.',
  E: '##### #.... #.... ####. #.... #.... #####',
  F: '##### #.... #.... ####. #.... #.... #....',
  G: '.###. #...# #.... #.### #...# #...# .###.',
  H: '#...# #...# #...# ##### #...# #...# #...#',
  I: '### .#. .#. .#. .#. .#. ###',
  J: '..### ...#. ...#. ...#. ...#. #..#. .##..',
  K: '#...# #..#. #.#.. ##... #.#.. #..#. #...#',
  L: '#.... #.... #.... #.... #.... #.... #####',
  M: '#...# ##.## #.#.# #.#.# #...# #...# #...#',
  N: '#...# ##..# #.#.# #..## #...# #...# #...#',
  O: '.###. #...# #...# #...# #...# #...# .###.',
  P: '####. #...# #...# ####. #.... #.... #....',
  Q: '.###. #...# #...# #...# #.#.# #..#. .##.#',
  R: '####. #...# #...# ####. #.#.. #..#. #...#',
  S: '.#### #.... #.... .###. ....# ....# ####.',
  T: '##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..',
  U: '#...# #...# #...# #...# #...# #...# .###.',
  V: '#...# #...# #...# #...# #...# .#.#. ..#..',
  W: '#...# #...# #...# #.#.# #.#.# ##.## #...#',
  X: '#...# #...# .#.#. ..#.. .#.#. #...# #...#',
  Y: '#...# #...# .#.#. ..#.. ..#.. ..#.. ..#..',
  Z: '##### ....# ...#. ..#.. .#... #.... #####',
  0: '.###. #...# #..## #.#.# ##..# #...# .###.',
  1: '.#. ##. .#. .#. .#. .#. ###',
  2: '.###. #...# ....# ..##. .#... #.... #####',
  3: '.###. #...# ....# ..##. ....# #...# .###.',
  4: '...#. ..##. .#.#. #..#. ##### ...#. ...#.',
  5: '##### #.... ####. ....# ....# #...# .###.',
  6: '.###. #.... #.... ####. #...# #...# .###.',
  7: '##### ....# ...#. ..#.. ..#.. ..#.. ..#..',
  8: '.###. #...# #...# .###. #...# #...# .###.',
  9: '.###. #...# #...# .#### ....# ....# .###.',
  '-': '... ... ... ### ... ... ...',
  '!': '# # # # # . #',
  '?': '.###. #...# ....# ..##. ..#.. ..... ..#..',
  '.': '. . . . . . #',
  ':': '. # . . . # .',
  ' ': '... ... ... ... ... ... ...',
};

/// `text` in big dots, as inline SVG in the colour of the text (what the
/// letters above do not have is left out). Each word is a path of its own
/// (.w0, .w1, …) for themes.css to tell apart. `rough`: some of the dots
/// darker and lighter (.dark, .light), as if hewn from stone.
export function lettering(text, rough = false) {
  const words = [''];
  let dark = '';
  let light = '';
  let x = 0;
  const r = rng(7);
  for (const ch of String(text).toUpperCase()) {
    const rows = GLYPHS[ch] && GLYPHS[ch].split(' ');
    if (!rows) continue;
    if (ch === ' ' || ch === '-') words.push('');
    rows.forEach((row, y) => {
      for (const { index, 0: run } of row.matchAll(/#+/g)) {
        words[words.length - 1] += `M${x + index} ${y}h${run.length}v1h-${run.length}z`;
        for (let i = 0; rough && i < run.length * 4; i++) {
          const k = r();
          const dot = `M${x + index + Math.floor(i / 4) + (i % 2) / 2} ${y + (i % 4 > 1 ? 0.5 : 0)}h.5v.5h-.5z`;
          if (k < 0.3) dark += dot;
          else if (k > 0.72) light += dot;
        }
      }
    });
    if (ch === '-') words.push('');
    x += rows[0].length + 1;
  }
  const paths = words.filter(Boolean).map((d, i) => `<path class="w${i}" d="${d}"/>`).join('');
  return `<svg class="px" viewBox="0 0 ${Math.max(1, x - 1)} 7" fill="currentColor" shape-rendering="crispEdges">${paths}${rough ? `<path class="dark" d="${dark}"/><path class="light" d="${light}"/>` : ''}</svg>`;
}

/// A canvas in `el`, w × h big pixels, shown as large as the screen.
function screen(el, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  el.replaceChildren(c);
  return c.getContext('2d');
}

// ---------------------------------------------------------------- 95: a desktop

const G = '#c0c0c0';
const D = '#808080';

/// 32 × 32, in the sixteen colours.
const DESKTOP = [
  [
    'マイ コンピュータ',
    [
      ['#fff', 'M5 2h20v1H6v16H5z'],
      [G, 'M6 3h19v16H6z'],
      [D, 'M25 3h1v17H6v-1h19zM8 5h14v1H9v10H8zM10 20h11v1H10z'],
      ['#000', 'M26 2h1v19H6v-1h20z'],
      ['#008080', 'M9 6h13v10H9z'],
      ['#fff', 'M10 7h4v1h-3v3h-1zM22 5h1v12H8v-1h14z'],
      ['#0f0', 'M21 17h2v1h-2z'],
      ['#fff', 'M2 21h26v1H3v6H2z'],
      [G, 'M3 22h25v6H3z'],
      [D, 'M28 22h1v7H3v-1h25zM17 25h9v1h-9z'],
      ['#000', 'M29 21h1v9H3v-1h26zM17 24h9v1h-9z'],
      ['#0f0', 'M5 25h3v1H5z'],
    ],
  ],
  [
    'ネットワーク',
    [
      ['#fff', 'M2 2h15v1H3v11H2z'],
      [G, 'M3 3h14v11H3zM4 16h15v3H4z'],
      [D, 'M17 3h1v12H3v-1h14zM4 19h16v1H4z'],
      ['#000', 'M18 2h1v14H3v-1h15z'],
      ['#008080', 'M5 5h10v7H5z'],
      ['#fff', 'M6 6h3v1H7v2H6zM12 13h15v1H13v11h-1z'],
      [G, 'M13 14h14v11H13zM14 27h15v3H14z'],
      [D, 'M27 14h1v12H13v-1h14zM14 30h16v1H14z'],
      ['#000', 'M28 13h1v14H13v-1h15z'],
      ['#000080', 'M15 16h10v7H15z'],
      ['#0ff', 'M16 17h3v1h-2v2h-1z'],
      ['#ff0', 'M7 21h2v5h4v2H7z'],
    ],
  ],
  [
    'ごみ箱',
    [
      ['#fff', 'M11 2h6l3 3 3-1 1 5H8l-1-4 4 1z'],
      [D, 'M12 4h4v1h-4zM13 6h7v1h-7z'],
      [G, 'M7 8h18l-2 22H9z'],
      ['#fff', 'M5 7h22v1H5zM9 11h1l1 17h-1zM14 11h1v17h-1zM19 11h1l-1 17h-1z'],
      [D, 'M11 11h1l1 17h-1zM16 11h1v17h-1zM21 11h1l-1 17h-1zM6 9h20v1H6z'],
      ['#000', 'M5 6h22v1H5zM4 7h1v2h1v1h1l2 20h14l2-20h1V9h1V7h1v2h-1v1h-1l-2 21H8L6 11H5V9H4z'],
    ],
  ],
  [
    'マイ ブリーフ\nケース',
    [
      ['#000', 'M11 5h10v1h1v3h5v1h1v17h-1v1H5v-1H4V10h1V9h5V6h1z'],
      ['#808000', 'M5 10h22v17H5z'],
      ['#c0a040', 'M5 10h22v1H6v15H5z'],
      ['#008080', 'M12 7h8v2h-8z'],
      ['#5c5c00', 'M6 17h20v1H6z'],
      ['#ff0', 'M8 15h3v5H8zM21 15h3v5h-3z'],
      ['#000', 'M9 17h1v2H9zM22 17h1v2h-1z'],
    ],
  ],
  [
    'vim-fps への\nショートカット',
    [
      ['#fff', 'M3 3h25v1H4v22H3z'],
      [G, 'M4 4h24v22H4z'],
      ['#000', 'M28 3h1v24H4v-1h24z'],
      ['#000080', 'M5 5h22v4H5z'],
      [G, 'M24 6h2v2h-2zM21 6h2v2h-2z'],
      ['#000', 'M5 10h22v15H5z'],
      ['#0a0', 'M5 20h22v5H5z'],
      ['#c33', 'M18 14h4v7h-4z'],
      ['#fc9', 'M19 11h2v3h-2z'],
      ['#fff', 'M13 12h1v4h-1zM13 18h1v4h-1zM9 16h3v1H9zM15 16h3v1h-3zM2 20h10v10H2z'],
      ['#000', 'M2 20h10v1H3v8h8v-8h1v9H2zM5 22h5v5H9v-3H8v1H7v1H6v2H5v-3h1v-1h1v-1H5z'],
    ],
  ],
];

function desktop95(el) {
  el.innerHTML = `<ul class="icons">${DESKTOP.map(([label, shapes], i) => `<li${i === 4 ? ' class="on"' : ''}>${svg(32, 32, shapes)}<span>${label}</span></li>`).join('')}</ul>`;
}

// ---------------------------------------------------------------- 7: light on glass

function aero(el) {
  // Ribbons of light, each a crescent between two curves.
  const ribbon = (y, sway, thick, op) =>
    `<path opacity="${op}" fill="url(#g7b)" d="M-100 ${y}C300 ${y - sway} 800 ${y + sway} 1700 ${y - sway * 1.3}V${y - sway * 1.3 + thick * 0.4}C800 ${y + sway + thick * 1.6} 300 ${y - sway + thick * 1.6} -100 ${y + thick}z"/>`;
  el.innerHTML = `<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
<defs>
<radialGradient id="g7a" cx=".5" cy=".42" r=".75"><stop offset="0" stop-color="#9fe0ff"/><stop offset=".28" stop-color="#3fa4de"/><stop offset=".62" stop-color="#1665ab"/><stop offset="1" stop-color="#0a3468"/></radialGradient>
<linearGradient id="g7b"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".45" stop-color="#fff"/><stop offset="1" stop-color="#9fe8ff" stop-opacity="0"/></linearGradient>
<linearGradient id="g7c" x2="0" y2="1"><stop offset="0" stop-color="#b7f06a"/><stop offset="1" stop-color="#2f9a2f"/></linearGradient>
<filter id="f7"><feGaussianBlur stdDeviation="9"/></filter><filter id="f7s"><feGaussianBlur stdDeviation="2"/></filter>
</defs>
<rect width="1600" height="900" fill="url(#g7a)"/>
<g filter="url(#f7)">${ribbon(560, 150, 90, 0.22)}${ribbon(470, 210, 60, 0.3)}${ribbon(650, 120, 130, 0.16)}</g>
<g filter="url(#f7s)">${ribbon(540, 170, 14, 0.5)}${ribbon(500, 200, 8, 0.6)}${ribbon(610, 140, 10, 0.35)}</g>
<g fill="url(#g7c)" opacity=".85"><path d="M1330 900c10-150 40-260 130-340-30 110-50 220-60 340z"/><path d="M1290 900c-20-110-70-190-150-240 100 20 170 90 210 240z"/><path d="M1400 900c30-90 90-150 180-170-60 50-100 110-110 170z"/></g>
</svg>`;
}

// ---------------------------------------------------------------- gta6: the sea front at dusk

/// A palm as one path, its foot at (x, y), h high, its top `lean` to the
/// side.
function palm(x, y, h, lean, seed) {
  const r = rng(seed);
  const n = (v) => v.toFixed(1);
  const w = h * 0.016;
  const X = x + lean;
  const Y = y - h;
  const mid = x + lean * 0.18;
  let d = `M${n(x - w * 1.7)} ${n(y)}Q${n(mid - w)} ${n(y - h * 0.55)} ${n(X - w * 0.7)} ${n(Y)}h${n(w * 1.4)}Q${n(mid + w)} ${n(y - h * 0.55)} ${n(x + w * 1.7)} ${n(y)}z`;
  const FRONDS = 13;
  for (let i = 0; i < FRONDS; i++) {
    // From hanging on the left, over the top, to hanging on the right.
    const a = (-200 + (i / (FRONDS - 1)) * 220 + (r() - 0.5) * 12) * (Math.PI / 180);
    const long = h * (0.36 + r() * 0.1);
    const end = [X + Math.cos(a) * long, Y + Math.sin(a) * long * 0.62 + long * (0.2 + 0.4 * Math.abs(Math.cos(a)))];
    const bend = [X + Math.cos(a) * long * 0.62, Y + Math.sin(a) * long * 0.86 - long * 0.1];
    const at = (t) => [(1 - t) ** 2 * X + 2 * t * (1 - t) * bend[0] + t * t * end[0], (1 - t) ** 2 * Y + 2 * t * (1 - t) * bend[1] + t * t * end[1]];
    const LEAVES = 17;
    for (let k = 1; k <= LEAVES; k++) {
      const t = k / LEAVES;
      const p = at(t);
      const q = at(Math.max(0, t - 0.09));
      const dx = p[0] - q[0];
      const dy = p[1] - q[1];
      const len = Math.hypot(dx, dy) || 1;
      const leaf = long * 0.25 * Math.sin(Math.PI * Math.min(0.94, 0.1 + t * 0.88)) + long * 0.03;
      for (const side of [-1, 1]) {
        // Out from the rib and along it, pulled down a little.
        const ex = p[0] + ((-dy * side) / len) * leaf * 0.62 + (dx / len) * leaf * 0.75;
        const ey = p[1] + ((dx * side) / len) * leaf * 0.62 + (dy / len) * leaf * 0.75 + leaf * 0.22;
        d += `M${n(q[0])} ${n(q[1])}L${n(ex)} ${n(ey)}L${n(p[0])} ${n(p[1])}z`;
      }
    }
  }
  return d;
}

function seafront(el) {
  const r = rng(66);
  const HORIZON = 590;
  const towers = (far, base, tall, fill) => {
    let d = '';
    let lights = '';
    for (let x = -20; x < 1620; ) {
      const w = 26 + r() * 54;
      const middle = 1 - Math.min(1, Math.abs(x - 980) / 760);
      const h = base + tall * (0.25 + 0.75 * r()) * (0.35 + middle);
      d += `M${x | 0} ${HORIZON}v${-h | 0}h${(w * 0.72) | 0}v${h | 0}z`;
      if (r() > 0.6) d += `M${(x + w * 0.3) | 0} ${(HORIZON - h - 22 * r() - 8) | 0}h3v40h-3z`;
      for (let k = 0; k < h / 9; k++) if (r() < 0.75) lights += `M${(x + 4 + r() * (w * 0.72 - 8)) | 0} ${(HORIZON - 6 - r() * (h - 14)) | 0}h3v3h-3z`;
      x += w;
    }
    return `<path fill="${fill}" d="${d}"/><path fill="#ffe3a6" opacity="${far ? 0.35 : 0.75}" d="${lights}"/>`;
  };
  let glitter = '';
  for (let i = 0; i < 90; i++) {
    const t = r();
    const w = (16 + 130 * t) * (0.3 + r());
    glitter += `M${(560 + (r() - 0.5) * (150 + 460 * t) - w / 2) | 0} ${(HORIZON + 6 + 200 * t * t) | 0}h${w | 0}v${(1.5 + 3 * t).toFixed(1)}h${-w | 0}z`;
  }
  const clouds = Array.from({ length: 9 }, (_, i) => {
    const y = 110 + i * 46 + r() * 20;
    const x = r() * 1500 - 100;
    const w = 340 + r() * 620;
    return `<ellipse cx="${(x + w / 2) | 0}" cy="${y | 0}" rx="${(w / 2) | 0}" ry="${(7 + r() * 13) | 0}" fill="${i < 4 ? '#ff9fc0' : '#ffd0a0'}" opacity="${(0.2 + r() * 0.3).toFixed(2)}"/>`;
  }).join('');
  el.innerHTML = `<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMax slice">
<defs>
<linearGradient id="gsky" x2="0" y2="1"><stop offset="0" stop-color="#231a5e"/><stop offset=".3" stop-color="#6b2d8c"/><stop offset=".58" stop-color="#d84f8f"/><stop offset=".82" stop-color="#ff8b6e"/><stop offset="1" stop-color="#ffcf94"/></linearGradient>
<linearGradient id="gsea" x2="0" y2="1"><stop offset="0" stop-color="#f58a7e"/><stop offset=".3" stop-color="#b14b8c"/><stop offset="1" stop-color="#3a1d63"/></linearGradient>
<radialGradient id="gsun"><stop offset="0" stop-color="#fffbe6"/><stop offset=".6" stop-color="#ffe59a"/><stop offset="1" stop-color="#ffc06a"/></radialGradient>
<radialGradient id="gglow"><stop offset="0" stop-color="#ffe9a8" stop-opacity=".85"/><stop offset=".45" stop-color="#ffa070" stop-opacity=".35"/><stop offset="1" stop-color="#ff7a8a" stop-opacity="0"/></radialGradient>
<filter id="gsoft"><feGaussianBlur stdDeviation="12 3"/></filter>
</defs>
<rect width="1600" height="${HORIZON}" fill="url(#gsky)"/>
<circle cx="560" cy="500" r="430" fill="url(#gglow)"/>
<circle cx="560" cy="500" r="96" fill="url(#gsun)"/>
<g filter="url(#gsoft)">${clouds}</g>
${towers(true, 20, 120, '#c0588f')}${towers(false, 10, 190, '#7a3585')}
<rect y="${HORIZON}" width="1600" height="${900 - HORIZON}" fill="url(#gsea)"/>
<path fill="#ffe0a8" opacity=".75" d="${glitter}"/>
<path fill="#2a1148" d="M0 812c300-34 560-30 800-22s540 16 800-20v130H0z"/>
<g fill="#2a1148"><path d="${palm(150, 850, 560, 60, 3)}"/><path d="${palm(330, 850, 380, -40, 5)}"/><path d="${palm(1450, 850, 620, -80, 8)}"/><path d="${palm(1280, 850, 400, 46, 13)}"/><path d="${palm(1570, 850, 340, 20, 21)}"/><path d="${palm(20, 850, 330, -16, 34)}"/></g>
<path fill="#1c0b36" d="M0 846c400-20 1200-20 1600 0v54H0z"/>
</svg>`;
}

// ---------------------------------------------------------------- vim, mac

function tildes(el) {
  el.innerHTML = `<pre>${'~\n'.repeat(90)}</pre>`;
}

const MAC_ICONS = [
  [
    'VIM-FPS',
    [
      ['#000', 'M4 3h24v1h1v25h-1v1H4v-1H3V4h1z'],
      ['#fff', 'M4 4h24v25H4z'],
      ['#000', 'M9 4h13v9H9zM17 5h3v7h-3zM7 17h18v12H7z'],
      ['#fff', 'M17 5h3v7h-3zM8 18h16v11H8z'],
      ['#000', 'M10 20h12v1H10zM10 23h12v1H10zM10 26h8v1h-8zM26 27h1v1h-1z'],
    ],
  ],
  [
    'ゴミ箱',
    [
      ['#000', 'M13 1h6v1h1v1h7v1h1v2H4V4h1V3h7V2h1zM6 7h20v23h-1v1H7v-1H6z'],
      ['#fff', 'M13 2h6v1h-6zM6 4h20v1H6zM7 8h18v21H7z'],
      ['#000', 'M10 10h1v16h1v1h-1v-1h-1zM15 10h1v16h1v1h-1v-1h-1zM20 10h1v16h1v1h-1v-1h-1z'],
    ],
  ],
];

function desktopMac(el) {
  el.innerHTML = `<ul class="icons">${MAC_ICONS.map(([label, shapes]) => `<li>${svg(32, 32, shapes)}<span>${label}</span></li>`).join('')}</ul>`;
}

// ---------------------------------------------------------------- gameboy: hills in four shades

function hills(el) {
  const [k, d, l, w] = ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'];
  const W = 256;
  const H = 144;
  const g = screen(el, W, H);
  const r = rng(89);
  const rect = (c, x, y, ww, h) => {
    g.fillStyle = c;
    g.fillRect(Math.round(x), Math.round(y), Math.round(ww), Math.round(h));
  };
  rect(w, 0, 0, W, H);
  // Clouds.
  for (const [x, y, n] of [[14, 16, 3], [78, 30, 2], [130, 12, 4], [206, 26, 3]]) {
    for (let i = 0; i < n; i++) {
      const tall = i === 0 || i === n - 1 ? 5 : 8;
      rect(l, x + i * 8, y - tall, 9, tall);
      rect(l, x + i * 8 + 1, y - tall - 1, 7, 1);
    }
    rect(l, x - 2, y - 2, n * 8 + 5, 3);
  }
  // Two rows of round hills, outlined and dotted.
  const hill = (cx, top, rad, fill, line) => {
    for (let y = top; y < H; y++) {
      const half = rad * Math.sqrt(1 - Math.max(0, 1 - (y - top + 1) / rad) ** 2);
      rect(line, cx - half - 1, y, half * 2 + 2, 1);
      rect(fill, cx - half, y, half * 2, 1);
    }
  };
  hill(40, 84, 34, l, d);
  hill(118, 92, 28, l, d);
  hill(214, 78, 44, l, d);
  hill(80, 100, 26, d, k);
  hill(170, 104, 24, d, k);
  hill(250, 98, 28, d, k);
  // Bushes, then the ground: a line of grass over bricks.
  for (let x = 4; x < W; x += 30 + r() * 24) {
    for (const [dx, h] of [[0, 5], [5, 8], [10, 5]]) rect(k, x + dx, 124 - h, 6, h);
    for (const [dx, h] of [[1, 3], [6, 6], [11, 3]]) rect(d, x + dx, 124 - h, 4, h);
  }
  rect(k, 0, 123, W, H);
  rect(l, 0, 124, W, 3);
  for (let y = 128, row = 0; y < H; y += 6, row++) {
    for (let x = row % 2 ? -8 : 0; x < W; x += 16) {
      rect(d, x + 1, y, 14, 5);
      rect(l, x + 1, y, 13, 1);
    }
  }
}

// ---------------------------------------------------------------- minecraft: a land of blocks

function blockland(el) {
  const B = 8;
  const NX = 44;
  const NY = 25;
  const g = screen(el, NX * B, NY * B);
  const r = rng(64);
  const TILES = {
    grass: ['#5d9b37', '#69a83f', '#568f33', '#74b34a'],
    dirt: ['#866043', '#79553a', '#8f6a4b', '#6c4c34'],
    stone: ['#7f7f7f', '#767676', '#888888', '#6d6d6d'],
    log: ['#5b4626', '#6e5532', '#4a381e'],
    leaves: ['#3f7a26', '#356a1f', '#4a8a2e', '#2c5a19'],
    coal: ['#7f7f7f', '#2b2b2b', '#767676', '#3a3a3a'],
  };
  const block = (kind, bx, by) => {
    for (let y = 0; y < B; y++) {
      for (let x = 0; x < B; x++) {
        // Grass hangs over the dirt under it, raggedly.
        const list = kind === 'top' ? TILES[y < 2 || (y === 2 && r() < 0.55) ? 'grass' : 'dirt'] : TILES[kind];
        g.fillStyle = list[Math.floor(r() ** 1.3 * list.length)];
        g.fillRect(bx * B + x, by * B + y, 1, 1);
      }
    }
  };
  for (let y = 0; y < NY * B; y += 4) {
    const t = y / (NY * B * 0.75);
    g.fillStyle = `rgb(${121 + 70 * t}, ${166 + 46 * t}, 255)`;
    g.fillRect(0, y, NX * B, 4);
  }
  g.fillStyle = '#fffbe0';
  g.fillRect(4 * B, 2 * B, 3 * B, 3 * B);
  g.fillStyle = 'rgba(255, 255, 255, 0.9)';
  for (const [x, y, w] of [[11, 3, 7], [14, 2, 5], [25, 5, 6], [33, 2, 8], [35, 3, 4], [1, 7, 5]]) g.fillRect(x * B, y * B, w * B, B);
  // Far hills in the haze, then the land.
  const far = (x) => Math.round(13 + 2.4 * Math.sin(x * 0.27 + 2) + 1.6 * Math.sin(x * 0.61));
  g.fillStyle = '#9dbf9a';
  for (let x = 0; x < NX; x++) g.fillRect(x * B, far(x) * B, B, NY * B);
  const top = (x) => Math.round(18 - 3 * Math.exp(-(((x - 5) / 6) ** 2)) - 4.2 * Math.exp(-(((x - 39) / 7) ** 2)) + 0.8 * Math.sin(x * 0.8));
  for (let x = 0; x < NX; x++) {
    for (let y = top(x); y < NY; y++) block(y === top(x) ? 'top' : y < top(x) + 3 ? 'dirt' : r() < 0.06 ? 'coal' : 'stone', x, y);
  }
  for (const x of [3, 9, 32, 36, 41]) {
    const y = top(x);
    for (let i = 1; i <= 3; i++) block('log', x, y - i);
    for (const [dy, w] of [[4, 2], [5, 2], [6, 1]]) for (let dx = -w; dx <= w; dx++) if (r() < 0.95) block('leaves', x + dx, y - dy);
  }
}

// ---------------------------------------------------------------- rpg: the field

function field(el) {
  const T = 16;
  const NX = 28;
  const NY = 16;
  const g = screen(el, NX * T, NY * T);
  const r = rng(12);
  const dot = (c, x, y, w = 1, h = 1) => {
    g.fillStyle = c;
    g.fillRect(x, y, w, h);
  };
  const TILE = {
    grass(x, y) {
      dot('#00a800', x, y, T, T);
      for (const [i, j] of [[2, 3], [9, 1], [13, 7], [5, 9], [1, 13], [10, 13]]) {
        dot('#80d010', x + i, y + j, 1, 2);
        dot('#80d010', x + i + 2, y + j, 1, 2);
        dot('#80d010', x + i + 1, y + j + 1);
      }
    },
    wood(x, y) {
      dot('#00a800', x, y, T, T);
      for (const [i, j] of [[0, 0], [8, 0], [4, 7], [-4, 7], [12, 7]]) {
        const cut = (a, w) => [Math.max(0, a), Math.min(T, a + w) - Math.max(0, a)];
        const part = (c, a, b, w, h) => {
          const [p, q] = cut(i + a, w);
          if (q > 0) dot(c, x + p, y + j + b, q, h);
        };
        part('#005800', 1, 1, 6, 6);
        part('#005800', 0, 2, 8, 4);
        part('#00a844', 2, 1, 3, 2);
        part('#00a844', 1, 3, 2, 1);
        part('#7c3400', 3, 7, 2, 2);
      }
    },
    hill(x, y) {
      dot('#00a800', x, y, T, T);
      for (let j = 0; j < 14; j++) {
        const w = Math.floor(j / 2) + 1;
        dot('#c87c2c', x + 8 - w, y + 1 + j, w, 1);
        dot('#7c4008', x + 8, y + 1 + j, w, 1);
      }
      dot('#fcfcfc', x + 7, y + 1, 2, 2);
      dot('#fcfcfc', x + 6, y + 3, 3, 1);
    },
    sea(x, y) {
      dot('#0058f8', x, y, T, T);
      for (const [i, j] of [[1, 3], [9, 6], [3, 11], [11, 13]]) {
        dot('#a4e4fc', x + i, y + j, 2, 1);
        dot('#a4e4fc', x + i + 2, y + j - 1, 2, 1);
      }
    },
    sand(x, y) {
      dot('#f8d878', x, y, T, T);
      for (const [i, j] of [[3, 4], [11, 2], [7, 9], [13, 12], [2, 13]]) dot('#d8a038', x + i, y + j);
    },
    castle(x, y) {
      TILE.grass(x, y);
      dot('#bcbcbc', x + 1, y + 4, 14, 11);
      for (const i of [1, 5, 9, 13]) dot('#bcbcbc', x + i, y + 2, 2, 2);
      dot('#f83800', x + 7, y, 1, 4);
      dot('#f83800', x + 8, y, 3, 2);
      dot('#404040', x + 6, y + 9, 4, 6);
      for (const i of [3, 11]) dot('#404040', x + i, y + 7, 2, 2);
    },
    town(x, y) {
      TILE.grass(x, y);
      for (const [i, j] of [[1, 7], [9, 7]]) {
        for (let k = 0; k < 4; k++) dot('#d82800', x + i + 2 - Math.min(2, k), y + j - 3 + k, 2 + 2 * Math.min(2, k), 1);
        dot('#fcfcfc', x + i, y + j + 1, 6, 5);
        dot('#7c3400', x + i + 2, y + j + 3, 2, 3);
      }
    },
  };
  // Land where the sum of a few waves is high; woods and hills on it.
  const wave = (x, y, a, b) => Math.sin(x * a + b) + Math.sin(y * a * 1.3 + b * 2) + Math.sin((x + y) * a * 0.7 + b);
  for (let j = 0; j < NY; j++) {
    for (let i = 0; i < NX; i++) {
      const land = wave(i, j, 0.34, 1.1) + 0.55;
      const rough = wave(i, j, 0.62, 4) + (r() - 0.5) * 0.6;
      const kind = land < -0.35 ? 'sea' : land < 0 ? 'sand' : rough > 1.25 ? 'hill' : rough > 0.45 ? 'wood' : 'grass';
      TILE[kind](i * T, j * T);
    }
  }
  TILE.castle(4 * T, 3 * T);
  TILE.town(22 * T, 11 * T);
}

// ---------------------------------------------------------------- excel: the program around the sheet

const SHEET_ROWS = [
  ['氏名', '部署', '発射数', '命中数', '命中率', 'キル', 'デス', 'K/D', '評価', '備考'],
  ['佐藤', '営業一課', '1,204', '361', '30%', '18', '7', '2.57', 'A', ''],
  ['鈴木', '経理部', '986', '217', '22%', '11', '9', '1.22', 'B', 'リロード多め'],
  ['高橋', '開発部', '2,310', '993', '43%', '34', '6', '5.67', 'S', 'マウス禁止'],
  ['田中', '総務部', '412', '58', '14%', '3', '12', '0.25', 'D', '要フォロー'],
  ['伊藤', '開発部', '1,877', '701', '37%', '26', '8', '3.25', 'A', ''],
  ['渡辺', '人事部', '640', '134', '21%', '7', '10', '0.70', 'C', ''],
  ['山本', '営業二課', '1,530', '490', '32%', '19', '11', '1.73', 'B', 'リング外 2 回'],
  ['中村', '開発部', '2,044', '899', '44%', '31', '5', '6.20', 'S', 'jj で退出'],
  ['小林', '法務部', '295', '31', '11%', '1', '14', '0.07', 'E', '#N/A'],
  ['合計', '', '11,298', '3,884', '34%', '150', '82', '1.83', '', '=SUM(…)'],
];

/// The name of a sheet's column (0 is A).
export function columnName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function sheet(el) {
  const cols = Array.from({ length: 40 }, (_, i) => `<i>${columnName(i)}</i>`).join('');
  const rows = Array.from({ length: 70 }, (_, i) => `<i>${i + 1}</i>`).join('');
  const table = SHEET_ROWS.map((row) => `<tr>${row.map((c) => `<td${/^[-\d.,%]+$/.test(c) ? ' class="n"' : ''}>${c}</td>`).join('')}</tr>`).join('');
  el.innerHTML = `<div class="xl-title"><b></b><span>射撃実績_最終版2.xlsx  —  保存しました</span></div>
<div class="xl-tabs"><b>ファイル</b><span class="on">ホーム</span><span>挿入</span><span>ページ レイアウト</span><span>数式</span><span>データ</span><span>校閲</span><span>表示</span><span>射撃</span></div>
<div class="xl-bar"><span class="xl-name">A1</span><i>fx</i><span class="xl-f">=VIM.FPS("マウス禁止")</span></div>
<div class="xl-cols">${cols}</div><div class="xl-rows">${rows}</div>
<div class="xl-grid"><table>${table}</table></div>
<div class="xl-sheets"><span class="on">戦場</span><span>集計</span><span>Sheet3</span><i>+</i></div>`;
}

const DECO = {
  95: desktop95,
  7: aero,
  gta6: seafront,
  vim: tildes,
  mac: desktopMac,
  gameboy: hills,
  minecraft: blockland,
  rpg: field,
  excel: sheet,
};

/// Fills `el` (#deco) with what the theme `name` has behind the windows.
export function decorate(el, name) {
  if (el.dataset.of === name) return;
  el.dataset.of = name;
  el.replaceChildren();
  if (DECO[name]) DECO[name](el);
}
