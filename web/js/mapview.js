// The field seen from above: the ground, the buildings, rocks and trees.
// Drawn for the map window (m) and, larger and once per match, for the
// minimap (:set minimap), which then only turns and moves the picture.

/// The colours, unless a theme has its own (themes.js: `map`).
export const MAP_COLORS = {
  ground: '#6fae4a',
  wall: '#d9d0b8',
  roof: 'rgba(154,90,58,0.55)',
  rock: '#8b8d90',
  cover: '#b9a774',
  crate: '#9c7240',
  trunk: '#2f7a35',
  fence: '#555',
  // The ring: the circle now, the next one, and the field outside it.
  ring: '#ff4a1a',
  next: '#fff',
  out: 'rgba(255, 70, 20, 0.22)',
  shot: '#ff2020',
  tank: '#55632f',
  driven: '#1f3d12',
  you: '#fff',
  // Watching: the one followed and what the camera sees; the others (null:
  // everyone in a colour of their own).
  view: '#ffd400',
  wedge: 'rgba(255, 212, 0, 0.28)',
  player: null,
  pickup: { gun: '#2f6fd6', medkit: '#d83a3a', grenade: '#1d5a12', ammo: '#e0b52a' },
  // Told apart by their shape instead of their colour (few colours).
  signs: false,
  // The only colours there are, from dark to light (null: all of them).
  shades: null,
  // The field in blocks of so many pixels, some a little lighter or darker.
  pixel: 1,
};

export function mapColors(theme) {
  const own = (theme && theme.map) || {};
  return { ...MAP_COLORS, ...own, pickup: { ...MAP_COLORS.pickup, ...(own.pickup || {}) } };
}

/// The colour of what lies on the ground.
function pickupColor(col, kind) {
  return col.pickup[kind] || col.pickup.gun;
}

/// What lies on the ground, on a map: a dot, or a sign (`signs`).
const SIGNS = { gun: '◆', medkit: '✚', grenade: '○', ammo: '▪' };
export function paintPickup(ctx, x, y, r, col, kind) {
  ctx.fillStyle = ctx.strokeStyle = pickupColor(col, kind);
  ctx.beginPath();
  if (!col.signs) ctx.arc(x, y, r, 0, Math.PI * 2);
  else if (kind === 'medkit') {
    ctx.rect(x - r * 1.5, y - r * 0.5, r * 3, r);
    ctx.rect(x - r * 0.5, y - r * 1.5, r, r * 3);
  } else if (kind === 'grenade') {
    ctx.lineWidth = r * 0.6;
    ctx.arc(x, y, r * 1.1, 0, Math.PI * 2);
    ctx.stroke();
    return;
  } else if (kind === 'ammo') ctx.rect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6);
  else {
    ctx.moveTo(x, y - r * 1.7);
    ctx.lineTo(x + r * 1.7, y);
    ctx.lineTo(x, y + r * 1.7);
    ctx.lineTo(x - r * 1.7, y);
  }
  ctx.fill();
}

/// What is what on the map of a theme, in its colours (markup).
export function mapLegend(col) {
  const mark = (color, cls = '') => `<i class="${cls}" style="background:${color}"></i>`;
  const on = (kind) => (col.signs ? SIGNS[kind] : mark(pickupColor(col, kind)));
  return [
    '▲ 自分',
    `${on('gun')} 武器`,
    `${on('medkit')} 回復`,
    `${on('grenade')} グレネード`,
    `${on('ammo')} 弾薬`,
    `${mark(col.tank, 'sq')} 戦車`,
    `<i class="ring" style="border-color:${col.ring}"></i> リング (破線は次の円)`,
    '観戦中は扇が自分の視点',
    'Esc / m で閉じる',
  ].join(' · ');
}

/// The ground and everything built on it, on a square of W × W pixels.
export function paintField(ctx, map, W, col) {
  if (col.pixel > 1) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(blocks(map, Math.round(W / col.pixel), col), 0, 0, W, W);
    ctx.imageSmoothingEnabled = true;
    return;
  }
  const k = W / (map.half * 2);
  const at = (x) => (x + map.half) * k;
  ctx.fillStyle = col.ground;
  ctx.fillRect(0, 0, W, W);
  for (const s of map.solids) {
    ctx.fillStyle = col[s.kind] || '#999';
    ctx.fillRect(at(s.min.x), at(s.min.z), Math.max(1.5, (s.max.x - s.min.x) * k), Math.max(1.5, (s.max.z - s.min.z) * k));
  }
}

/// The field in blocks, a pixel each: painted once per map, size and
/// colours.
let blocked = null;
function blocks(map, n, col) {
  const key = `${n} ${JSON.stringify(col)}`;
  if (blocked && blocked.map === map && blocked.key === key) return blocked.c;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d');
  paintField(g, map, n, { ...col, pixel: 1 });
  for (let i = 0; i < n * n; i++) {
    const v = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
    if (v > 0.5) continue;
    g.fillStyle = v < 0.25 ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.1)';
    g.fillRect(i % n, Math.floor(i / n), 1, 1);
  }
  blocked = { map, key, c };
  return c;
}

/// The ring on a map: the field outside it tinted, the circle, and where
/// it goes next (dashed). `at` maps metres to pixels, `box` the area to
/// tint: [x, y, w, h].
export function paintRing(ctx, ring, k, at, box, col) {
  ctx.save();
  ctx.fillStyle = col.out;
  ctx.beginPath();
  ctx.rect(...box);
  ctx.arc(at(ring.x), at(ring.z), ring.r * k, 0, Math.PI * 2, true);
  ctx.fill('evenodd');
  ctx.strokeStyle = col.ring;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(at(ring.x), at(ring.z), ring.r * k, 0, Math.PI * 2);
  ctx.stroke();
  if (ring.t >= 0) {
    ctx.strokeStyle = col.next;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.arc(at(ring.nx), at(ring.nz), ring.nr * k, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/// A finished picture in these colours only, from dark to light: what is
/// between two of them becomes a pattern of dots, `px` pixels each.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export function inShades(ctx, W, H, shades, px = 2) {
  const rgb = shades.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
  const light = ([r, g, b]) => r * 0.299 + g * 0.587 + b * 0.114;
  const at = rgb.map(light);
  // For each lightness and place in the pattern, which of them.
  const pick = new Uint8Array(256 * 16);
  for (let v = 0; v < 256; v++) {
    let i = 0;
    while (i < at.length - 2 && v > at[i + 1]) i++;
    const f = (v - at[i]) / (at[i + 1] - at[i]);
    for (let b = 0; b < 16; b++) pick[v * 16 + b] = f > (BAYER[b] + 0.5) / 16 ? i + 1 : i;
  }
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  for (let y = 0, i = 0; y < H; y++) {
    const row = (Math.floor(y / px) & 3) * 4;
    for (let x = 0; x < W; x++, i += 4) {
      const c = rgb[pick[Math.round(light([d[i], d[i + 1], d[i + 2]])) * 16 + row + (Math.floor(x / px) & 3)]];
      d[i] = c[0];
      d[i + 1] = c[1];
      d[i + 2] = c[2];
    }
  }
  ctx.putImageData(img, 0, 0);
}

/// Metres from you to the edge of the minimap.
const RADAR_REACH = 52;
/// Pixels per metre of the picture of the field it is cut from.
const RADAR_SCALE = 3.5;

/// The minimap: what the map window (m) shows, around you, turned so that
/// up is where you look. As wide as RADAR_REACH; a flat one shows less
/// ahead and behind. Gunfire beyond its edge sits on the edge.
export class Radar {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.field = null;
    this.key = null;
  }

  /// The field as a picture, painted once per map and colours.
  picture(map, col) {
    const key = JSON.stringify(col);
    if (this.map === map && this.key === key) return this.field;
    this.map = map;
    this.key = key;
    const c = this.field || document.createElement('canvas');
    c.width = c.height = Math.round(map.half * 2 * RADAR_SCALE);
    paintField(c.getContext('2d'), map, c.width, col);
    this.field = c;
    return c;
  }

  /// The size it is shown at (px of the page); drawn twice as fine.
  resize(w, h) {
    this.canvas.width = Math.max(2, Math.round(w * 2));
    this.canvas.height = Math.max(2, Math.round(h * 2));
  }

  /// st: { map, x, z, yaw, col, round (a round one: the edge is a circle),
  /// pickups, shots: [{x, z}], tanks: [{x, z, yaw, mine, driven}], ring }.
  draw(st) {
    const { ctx, canvas } = this;
    const W = canvas.width;
    const H = canvas.height;
    const k = W / 2 / RADAR_REACH;
    const { col } = st;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = col.beyond || '#23303a';
    ctx.fillRect(0, 0, W, H);
    // From metres on the field to the canvas: you in the middle.
    const cos = Math.cos(st.yaw);
    const sin = Math.sin(st.yaw);
    ctx.setTransform(cos * k, sin * k, -sin * k, cos * k, W / 2 - (cos * st.x - sin * st.z) * k, H / 2 - (sin * st.x + cos * st.z) * k);
    const half = st.map.half;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.picture(st.map, col), -half, -half, half * 2, half * 2);
    // (Metres as they are from here: lines and dots are sized in pixels
    // through 1 / k.)
    const px = 1 / k;
    if (st.ring) {
      const r = st.ring;
      const R = RADAR_REACH * 1.5;
      ctx.fillStyle = col.out;
      ctx.beginPath();
      ctx.rect(st.x - R, st.z - R, R * 2, R * 2);
      ctx.arc(r.x, r.z, r.r, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
      ctx.strokeStyle = col.ring;
      ctx.lineWidth = 5 * px;
      ctx.beginPath();
      ctx.arc(r.x, r.z, r.r, 0, Math.PI * 2);
      ctx.stroke();
      if (r.t >= 0) {
        ctx.strokeStyle = col.next;
        ctx.lineWidth = 3 * px;
        ctx.setLineDash([10 * px, 9 * px]);
        ctx.beginPath();
        ctx.arc(r.nx, r.nz, r.nr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    const near = (p) => Math.abs(p.x - st.x) < RADAR_REACH * 1.5 && Math.abs(p.z - st.z) < RADAR_REACH * 1.5;
    for (const p of st.pickups) {
      if (near(p)) paintPickup(ctx, p.x, p.z, 6 * px, col, p.kind);
    }
    for (const t of st.tanks) {
      if (!near(t) || t.mine) continue;
      ctx.save();
      ctx.translate(t.x, t.z);
      ctx.rotate(-t.yaw);
      ctx.fillStyle = t.driven ? col.driven : col.tank;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 * px;
      ctx.fillRect(-1.6, -2.3, 3.2, 4.6);
      ctx.strokeRect(-1.6, -2.3, 3.2, 4.6);
      ctx.restore();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Gunfire: a ring where it came from, on the edge when it is farther.
    for (const s of st.shots) {
      const dx = s.x - st.x;
      const dz = s.z - st.z;
      let u = (cos * dx - sin * dz) * k;
      let v = (sin * dx + cos * dz) * k;
      const [eu, ev] = [W / 2 - 14, H / 2 - 14];
      const far = st.round ? Math.hypot(u / eu, v / ev) : Math.max(Math.abs(u) / eu, Math.abs(v) / ev);
      if (far > 1) {
        u /= far;
        v /= far;
      }
      ctx.fillStyle = col.shot;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(W / 2 + u, H / 2 + v, far > 1 ? 7 : 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    // You, in the middle.
    ctx.fillStyle = col.you;
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(W / 2, H / 2 - 17);
    ctx.lineTo(W / 2 + 12, H / 2 + 13);
    ctx.lineTo(W / 2, H / 2 + 7);
    ctx.lineTo(W / 2 - 12, H / 2 + 13);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
  }
}
