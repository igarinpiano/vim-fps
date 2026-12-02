// The gun in your hands: a rubber-band gun made of a poster tube, corrugated
// cardboard, kitchen foil, bamboo skewers, rubber bands and hot glue. (Guns
// lying on the ground and other players' guns keep their plain models.)
//
// Every word on it is drawn as text (canvas fillText) when the game starts,
// not taken from an image: the print of the sender on the tube and the
// address label (whose name, address and postal code are blacked out).
//
// The words face the side you see in your hands (the left of the tube and
// its top); the seam of the wrapped image is on the right, out of sight.

import * as THREE from '../vendor/three.module.min.js';

/// The sender's print on the tube, as on it.
export const TUBE_PRINT = ['〒380-0844 長野市諏訪町503.', '長野県剣道連盟', 'TEL.026-237-8939 FAX026-235-8266'];

/// The address label: what is on it is hidden (● for each character).
export const LABEL_LINES = ['〒●●●-●●●●', '●●●●●●●●●●●●●', '●●●●様'];

/// The round stamp next to the label.
export const STAMP_TEXT = '料金別納郵便';

const MINCHO = '"Hiragino Mincho ProN","Yu Mincho","YuMincho","Noto Serif JP","Noto Serif CJK JP","IPAMincho","IPAexMincho","MS Mincho",serif';
// The federation's name is printed in a brush (kaisho) face; a mincho where
// the system has none.
const KAISHO = `"HG正楷書体-PRO","HGP正楷書体","AR P楷書体M","Yuji Syuku","Klee One",${MINCHO}`;

/// A small seeded random generator, so every start draws the same tube.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function texture(c, aniso, repeatX = 1, repeatY = 1) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  if (repeatX !== 1 || repeatY !== 1) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeatX, repeatY);
  }
  return t;
}

/// Characters of `text` spread evenly over `width` from x0 (baseline y).
function spread(ctx, text, x0, width, y) {
  const chars = [...text];
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0);
  const gap = chars.length > 1 ? (width - total) / (chars.length - 1) : 0;
  let x = x0;
  chars.forEach((ch, i) => {
    ctx.fillText(ch, x, y);
    x += widths[i] + gap;
  });
}

/// Paper fibre and dirt: speckles over the whole canvas.
function speckle(ctx, w, h, rand, n, light, dark) {
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = rand() < 0.5 ? light : dark;
    ctx.globalAlpha = 0.05 + rand() * 0.12;
    const s = 1 + rand() * 2.5;
    ctx.fillRect(rand() * w, rand() * h, s, s * (0.5 + rand()));
  }
  ctx.globalAlpha = 1;
}

/// An irregular blob (torn paper, smeared glue) around (x, y).
function blob(ctx, x, y, rx, ry, rand) {
  ctx.beginPath();
  const n = 9;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const k = 0.6 + rand() * 0.5;
    const px = x + Math.cos(a) * rx * k;
    const py = y + Math.sin(a) * ry * k;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

/// The image wrapped round the poster tube. x: along the tube from the
/// muzzle (0) to the rear (w); y: round it, from the right side (0) over the
/// top (h/4), the left (h/2) and the bottom (3h/4) back to the right.
/// `len`, `r`: the tube's length and radius (metres of the model).
function tubeTexture(len, r, aniso, seed) {
  const W = 2048;
  const circ = 2 * Math.PI * r;
  const H = Math.round((W * circ) / len);
  const s = W / len; // pixels per metre, both ways
  const c = canvas(W, H);
  const ctx = c.getContext('2d');
  const rand = rng(seed);
  // Where on the canvas a point is: d metres from the muzzle, at angle phi
  // (radians from the left side; + over the top, - under the bottom).
  const X = (d) => d * s;
  const Y = (phi) => ((Math.PI - phi) / (2 * Math.PI)) * H;
  const deg = Math.PI / 180;
  // Text a little smaller on a short tube.
  const k = Math.max(0.7, Math.min(1, len / 0.74));

  // Kraft, a little darker towards both ends (handled more).
  ctx.fillStyle = '#c9b08a';
  ctx.fillRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, 'rgba(90,70,40,0.28)');
  g.addColorStop(0.08, 'rgba(90,70,40,0)');
  g.addColorStop(0.9, 'rgba(90,70,40,0)');
  g.addColorStop(1, 'rgba(90,70,40,0.3)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  speckle(ctx, W, H, rand, 9000, '#efe3cc', '#7a6444');

  // The spiral seams of a wound tube: straight slanted lines on the canvas.
  const pitch = 2.3 * 2 * r * s;
  ctx.strokeStyle = 'rgba(105,85,55,0.55)';
  ctx.lineWidth = 1.6;
  for (let x0 = -pitch * 2; x0 < W + pitch; x0 += pitch) {
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.lineTo(x0 + pitch, H);
    ctx.stroke();
  }

  // Torn outer paper (light patches), mostly towards the rear.
  for (let i = 0; i < 14; i++) {
    const d = len * (0.25 + 0.75 * Math.sqrt(rand()));
    const phi = (rand() * 2 - 1) * Math.PI;
    ctx.fillStyle = rand() < 0.5 ? 'rgba(218,204,178,0.6)' : 'rgba(210,194,166,0.55)';
    blob(ctx, X(d), Y(phi), (0.004 + rand() * 0.012) * s, (0.003 + rand() * 0.008) * s, rand);
  }

  // The round stamp near the rear, on top.
  {
    const cx = X(len * 0.79);
    const cy = Y(78 * deg);
    const rad = 0.0125 * s * k;
    ctx.strokeStyle = 'rgba(95,80,95,0.45)';
    ctx.lineWidth = Math.max(1.5, rad * 0.07);
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - rad * 0.95, cy);
    ctx.lineTo(cx + rad * 0.95, cy);
    ctx.stroke();
    ctx.fillStyle = 'rgba(95,80,95,0.45)';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const chars = [...STAMP_TEXT];
    ctx.font = `${Math.round(rad * 0.48)}px ${MINCHO}`;
    ctx.fillText(chars.slice(0, 2).join(''), cx, cy - rad * 0.45);
    ctx.font = `${Math.round(rad * 0.4)}px ${MINCHO}`;
    ctx.fillText(chars.slice(2).join(''), cx, cy + rad * 0.45);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // Two strips of blue tape on top at the rear.
  for (const phi of [70, 62]) {
    const x = X(len * 0.85);
    const y = Y(phi * deg);
    const lw = 0.04 * s;
    const lh = 0.0035 * s;
    ctx.fillStyle = '#3d5fb8';
    ctx.fillRect(x, y - lh / 2, lw, lh);
    ctx.fillStyle = 'rgba(220,235,255,0.7)';
    ctx.fillRect(x, y - lh * 0.12, lw, lh * 0.24);
    ctx.strokeStyle = 'rgba(30,40,80,0.5)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y - lh / 2, lw, lh);
  }

  // Pink tape at the muzzle, on top (under the skewer there).
  ctx.fillStyle = '#ef7d98';
  ctx.fillRect(X(0.004), Y(96 * deg), 0.032 * s, 0.009 * s);
  ctx.fillStyle = 'rgba(255,220,230,0.5)';
  ctx.fillRect(X(0.004), Y(93 * deg), 0.032 * s, 0.0015 * s);

  // The slot on top by the catch.
  {
    const x = X(len * 0.55);
    const y = Y(90 * deg);
    ctx.fillStyle = '#16110b';
    ctx.fillRect(x, y - 0.004 * s, 0.028 * s, 0.008 * s);
    ctx.fillStyle = '#d6b98a';
    ctx.fillRect(x + 0.002 * s, y - 0.0012 * s, 0.006 * s, 0.0024 * s);
  }

  // The sender's print near the muzzle (black ink, a little worn).
  {
    const x0 = X(len * 0.075);
    const wide = 0.105 * s * k;
    const yc = Y(40 * deg);
    const line = 0.015 * s * k; // height of the big line
    ctx.fillStyle = 'rgba(28,24,20,0.92)';
    ctx.font = `${Math.round(line * 0.55)}px ${MINCHO}`;
    spread(ctx, TUBE_PRINT[0], x0, wide * 0.97, yc - line * 0.85);
    ctx.font = `bold ${Math.round(line)}px ${KAISHO}`;
    spread(ctx, TUBE_PRINT[1], x0, wide, yc + line * 0.4);
    ctx.font = `${Math.round(line * 0.52)}px ${MINCHO}`;
    spread(ctx, TUBE_PRINT[2], x0, wide, yc + line * 1.3);
  }

  // The address label, wrapped half round the tube.
  {
    const lw = 0.15 * s * k;
    const x0 = X(len * 0.585) - lw / 2;
    const yTop = Y(95 * deg);
    const yBot = Y(-45 * deg);
    ctx.fillStyle = '#ebe8df';
    ctx.fillRect(x0, yTop, lw, yBot - yTop);
    ctx.fillStyle = 'rgba(120,115,100,0.12)';
    ctx.fillRect(x0, yTop, lw, (yBot - yTop) * 0.08);
    ctx.strokeStyle = 'rgba(120,110,90,0.5)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x0, yTop, lw, yBot - yTop);
    // A torn corner patched with cardboard (top, towards the muzzle).
    ctx.fillStyle = '#b89d74';
    ctx.fillRect(x0 - 0.008 * s, yTop - 0.004 * s, lw * 0.32, 0.016 * s);
    ctx.fillStyle = '#1b140c';
    blob(ctx, x0 + lw * 0.04, yTop + 0.002 * s, 0.003 * s, 0.003 * s, rand);
    const ch = 0.0065 * s * k;
    ctx.fillStyle = '#1d1d1d';
    ctx.font = `${Math.round(ch)}px ${MINCHO}`;
    ctx.fillText(LABEL_LINES[0], x0 + lw * 0.28, yTop + 0.02 * s * k);
    spread(ctx, LABEL_LINES[1], x0 + lw * 0.2, lw * 0.6, yTop + 0.032 * s * k);
    ctx.font = `${Math.round(ch * 1.9)}px ${MINCHO}`;
    spread(ctx, LABEL_LINES[2], x0 + lw * 0.15, lw * 0.76, yTop + 0.072 * s * k);
    // Pencil marks.
    ctx.strokeStyle = 'rgba(70,70,70,0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0 + lw * 0.32, yTop + 0.056 * s * k);
    ctx.lineTo(x0 + lw * 0.5, yTop + 0.057 * s * k);
    ctx.moveTo(x0 + lw * 0.45, yTop + 0.05 * s * k);
    ctx.lineTo(x0 + lw * 0.445, yTop + 0.064 * s * k);
    ctx.stroke();
  }

  // Hot glue smeared over the joints and dents.
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = 'rgba(245,245,238,0.28)';
    const d = rand() < 0.5 ? len * (0.95 + rand() * 0.05) : len * rand();
    blob(ctx, X(d), rand() * H, (0.003 + rand() * 0.01) * s, (0.002 + rand() * 0.006) * s, rand);
  }
  return texture(c, aniso);
}

/// Corrugated cardboard (the stock), ridges along the length.
function corrugatedTexture(aniso) {
  const c = canvas(64, 256);
  const ctx = c.getContext('2d');
  const rand = rng(7);
  ctx.fillStyle = '#b9a789';
  ctx.fillRect(0, 0, 64, 256);
  const g = ctx.createLinearGradient(0, 0, 64, 0);
  g.addColorStop(0, 'rgba(60,45,25,0.5)');
  g.addColorStop(0.18, 'rgba(255,245,225,0.25)');
  g.addColorStop(0.5, 'rgba(255,245,225,0.05)');
  g.addColorStop(0.85, 'rgba(60,45,25,0.2)');
  g.addColorStop(1, 'rgba(60,45,25,0.5)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 256);
  speckle(ctx, 64, 256, rand, 600, '#f3e7d0', '#5b4a32');
  return texture(c, aniso, 18, 1);
}

/// Crumpled kitchen foil (the grip).
function foilTexture(aniso) {
  const c = canvas(256, 256);
  const ctx = c.getContext('2d');
  const rand = rng(11);
  ctx.fillStyle = '#c9ccd0';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 260; i++) {
    const v = Math.round(150 + rand() * 105);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    const x = rand() * 256;
    const y = rand() * 256;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let j = 0; j < 3; j++) ctx.lineTo(x + (rand() - 0.5) * 50, y + (rand() - 0.5) * 50);
    ctx.closePath();
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(90,92,96,0.35)';
  for (let i = 0; i < 70; i++) {
    ctx.lineWidth = 0.5 + rand();
    ctx.beginPath();
    const x = rand() * 256;
    const y = rand() * 256;
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 60, y + (rand() - 0.5) * 60);
    ctx.stroke();
  }
  return texture(c, aniso, 1, 1);
}

/// The end of a roll of corrugated cardboard (the bottom of the grip).
function spiralTexture(aniso) {
  const c = canvas(128, 128);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#9c8a6a';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#4a3d2a';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let a = 0; a < Math.PI * 2 * 7; a += 0.1) {
    const rr = 4 + a * 1.32;
    const x = 64 + Math.cos(a) * rr;
    const y = 64 + Math.sin(a) * rr;
    if (a === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  // The flutes between the layers.
  ctx.strokeStyle = 'rgba(230,215,185,0.6)';
  ctx.lineWidth = 0.8;
  for (let a = 0; a < Math.PI * 2 * 7; a += 0.18) {
    const rr = 4.6 + a * 1.32;
    ctx.beginPath();
    ctx.arc(64 + Math.cos(a) * rr, 64 + Math.sin(a) * rr, 0.6, 0, Math.PI * 2);
    ctx.stroke();
  }
  return texture(c, aniso);
}

/// The materials every cardboard gun shares (made once).
function sharedMaterials(aniso) {
  return {
    inside: new THREE.MeshLambertMaterial({ color: 0x5e4a2f, side: THREE.BackSide }),
    kraft: new THREE.MeshLambertMaterial({ color: 0xc4a77b }),
    patch: new THREE.MeshLambertMaterial({ color: 0xa88a5f }),
    tape: new THREE.MeshLambertMaterial({ color: 0x7c7f83 }),
    darkTape: new THREE.MeshLambertMaterial({ color: 0x2d2a27 }),
    corrugated: new THREE.MeshLambertMaterial({ map: corrugatedTexture(aniso), side: THREE.DoubleSide }),
    corrugatedInside: new THREE.MeshLambertMaterial({ color: 0x6d5c43, side: THREE.BackSide }),
    foil: new THREE.MeshPhongMaterial({ map: foilTexture(aniso), color: 0xffffff, specular: 0x9a9a9a, shininess: 70 }),
    rollEnd: new THREE.MeshLambertMaterial({ map: spiralTexture(aniso) }),
    skewer: new THREE.MeshLambertMaterial({ color: 0xdcbd8c }),
    band: new THREE.MeshLambertMaterial({ color: 0xd98a4e }),
    glue: new THREE.MeshPhongMaterial({ color: 0xf4f3ec, transparent: true, opacity: 0.72, shininess: 90, specular: 0xffffff, depthWrite: false }),
  };
}

let shared = null;

/// A tube along z from zFront to zFront + len, radius r: its outer face
/// takes the wrapped image (see tubeTexture). `bevel`: how much farther
/// back the top of the rear end reaches than its bottom (the rear end of
/// the poster tube is cut slanting and pressed a little flat).
function tubeGeometry(r, len, zFront, bevel = 0, squash = 1) {
  // thetaStart π/2: the seam on the right side (+x), out of sight.
  const geo = new THREE.CylinderGeometry(r, r, len, 28, Math.ceil(len / 0.03), true, Math.PI / 2, Math.PI * 2);
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    // x: from the muzzle along the tube; y: round it (texture's y).
    uv.setXY(i, 1 - v, u);
  }
  geo.rotateX(-Math.PI / 2); // top (v = 1) to the front (-z)
  const pos = geo.attributes.position;
  // Pressed flat over the last 8 cm, the end ring cut slanting.
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    const t = Math.max(0, Math.min(1, (z - (len / 2 - 0.08)) / 0.08));
    pos.setX(i, pos.getX(i) * (1 - (1 - squash) * t * t));
    if (z > len / 2 - 1e-6) pos.setZ(i, z + bevel * (pos.getY(i) / r));
  }
  geo.translate(0, 0, zFront + len / 2);
  geo.computeVertexNormals();
  return geo;
}

/// A rod from a to b (arrays [x, y, z]).
function rod(radius, a, b, mat, seg = 6) {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, seg), mat);
  m.position.copy(va).add(vb).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.sub(va).normalize());
  return m;
}

/// A dab of hot glue.
function glue(mat, x, y, z, rx, ry = rx, rz = rx) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 7), mat);
  m.position.set(x, y, z);
  m.scale.set(rx, ry, rz);
  return m;
}

/// One cardboard gun. opts: { len, r, front (z of the muzzle), con
/// (length of the thin tube to the stock), stock (length of the stock),
/// grip (length of the grip), seed }. Returns { group, muzzle (z), top (y
/// of the top of the tube) }.
export function cardboardGun(opts, aniso = 4) {
  if (!shared) shared = sharedMaterials(aniso);
  const M = shared;
  const { len, r, front, con = 0.08, stock = 0.19, grip = 0.13, seed = 1 } = opts;
  const rear = front + len;
  const g = new THREE.Group();

  // The poster tube, open at both ends.
  const tubeMat = new THREE.MeshLambertMaterial({ map: tubeTexture(len, r, aniso, seed) });
  const bevel = 0.022;
  g.add(new THREE.Mesh(tubeGeometry(r, len, front, bevel, 0.9), tubeMat));
  g.add(new THREE.Mesh(tubeGeometry(r * 0.94, len, front, bevel, 0.9), M.inside));

  // The thin tube to the stock, a band of grey tape round it, glue where
  // it meets the poster tube.
  const yc = -r * 0.5;
  const rc = 0.0135;
  g.add(rod(rc, [0, yc, rear - 0.02], [0, yc, rear + con + 0.01], M.kraft, 12));
  g.add(rod(rc + 0.0012, [0, yc, rear + con * 0.25], [0, yc, rear + con * 0.65], M.tape, 12));
  g.add(glue(M.glue, 0, yc + 0.004, rear - 0.004, 0.02, 0.014, 0.016));
  g.add(glue(M.glue, 0.006, -r * 0.2, rear - 0.01, 0.012, 0.01, 0.012));

  // The stock: corrugated cardboard rolled into a hollow wedge, skewers
  // pushed through it and glued.
  {
    const z0 = rear + con - 0.01;
    const geo = new THREE.CylinderGeometry(0.04, 0.05, stock, 20, 1, true);
    geo.rotateX(-Math.PI / 2);
    // Its top about level with the thin tube, deeper than it is wide.
    const sy = yc + rc - 0.05;
    const outer = new THREE.Mesh(geo, M.corrugated);
    outer.position.set(0, sy, z0 + stock / 2);
    outer.scale.set(0.5, 1, 1);
    const inner = new THREE.Mesh(geo, M.corrugatedInside);
    inner.position.copy(outer.position);
    inner.scale.set(0.45, 0.92, 0.999);
    // The front end, closed round the thin tube.
    const cap = new THREE.Mesh(new THREE.CircleGeometry(0.04, 20), M.patch);
    cap.position.set(0, sy, z0 + 0.001);
    cap.rotation.y = Math.PI;
    cap.scale.set(0.5, 1, 1);
    g.add(outer, inner, cap);
    // Glue round the open end.
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.0035, 5, 24), M.glue);
    rim.position.set(0, sy, z0 + stock - 0.001);
    rim.scale.set(0.5, 1, 1);
    g.add(rim);
    const rand = rng(seed * 31 + 5);
    for (let i = 0; i < 6; i++) {
      const t = 0.15 + rand() * 0.75;
      const z = z0 + stock * t;
      const rad = 0.04 + 0.01 * t;
      const y = sy + (rand() * 1.4 - 0.7) * rad;
      const half = 0.5 * rad * Math.sqrt(Math.max(0.1, 1 - ((y - sy) / rad) ** 2)) + 0.012;
      g.add(rod(0.0026, [-half, y, z], [half, y, z], M.skewer));
      g.add(glue(M.glue, -half + 0.01, y, z, 0.005, 0.004, 0.005));
    }
  }

  // The grip: a roll of corrugated cardboard wrapped in foil, slanting
  // back, dark tape and glue where it meets the tube.
  {
    const pivot = new THREE.Group();
    pivot.position.set(0, -r * 0.7, rear - len * 0.24);
    pivot.rotation.x = -0.5;
    const rg = 0.021;
    const geo = new THREE.CylinderGeometry(rg, rg * 1.04, grip, 16, 1, false);
    const m = new THREE.Mesh(geo, [M.foil, M.darkTape, M.rollEnd]);
    m.position.y = -grip / 2;
    const tape = new THREE.Mesh(new THREE.CylinderGeometry(rg + 0.0015, rg + 0.0015, 0.022, 16, 1, true), M.darkTape);
    tape.position.y = -0.008;
    pivot.add(m, tape);
    g.add(pivot);
    g.add(glue(M.glue, 0, -r * 0.82, rear - len * 0.24, 0.024, 0.01, 0.022));
  }

  // The trigger: skewers under the tube in front of the grip, held by
  // rubber bands.
  {
    const zt = rear - len * 0.37;
    const y0 = -r - 0.004;
    g.add(rod(0.0028, [0, y0, zt - 0.032], [0, y0, zt + 0.03], M.skewer));
    g.add(rod(0.0028, [0, y0, zt - 0.026], [0, y0 - 0.04, zt - 0.018], M.skewer));
    g.add(rod(0.0028, [0, y0, zt + 0.024], [0, y0 - 0.03, zt + 0.03], M.skewer));
    for (const dz of [-0.012, 0.01]) {
      const band = new THREE.Mesh(new THREE.TorusGeometry(r * 0.98, 0.0016, 4, 28), M.band);
      band.position.set(0, -0.002, zt + dz);
      band.scale.set(0.9, 1.04, 1);
      g.add(band);
    }
  }

  // The catch: a cardboard strip round the tube, a skewer through it from
  // side to side with a cross skewer at each end.
  {
    const zb = rear - len * 0.41;
    const strip = new THREE.Mesh(new THREE.CylinderGeometry(r + 0.0018, r + 0.0018, 0.026, 28, 1, true), M.patch);
    strip.rotation.x = Math.PI / 2;
    strip.position.z = zb;
    g.add(strip);
    const w = r + 0.016;
    g.add(rod(0.003, [-w, 0, zb], [w, 0, zb], M.skewer));
    for (const x of [-w + 0.003, w - 0.003]) g.add(rod(0.0028, [x, 0, zb - 0.026], [x, 0, zb + 0.026], M.skewer));
    g.add(glue(M.glue, -r - 0.002, 0, zb, 0.005, 0.006, 0.008));
  }

  // Where the rubber band is tied: short skewer stubs in a slanting row
  // round the front half, glued.
  {
    const zk = rear - len * 0.68;
    const rand = rng(seed * 17 + 3);
    for (let i = 0; i < 5; i++) {
      const phi = (100 - i * 24) * (Math.PI / 180); // from the left, over the top
      const z = zk + i * 0.008;
      const dx = -Math.cos(phi);
      const dy = Math.sin(phi);
      const out = 0.012 + rand() * 0.008;
      g.add(rod(0.0026, [dx * (r - 0.004), dy * (r - 0.004), z], [dx * (r + out), dy * (r + out), z + (rand() - 0.5) * 0.008], M.skewer));
      g.add(glue(M.glue, dx * r, dy * r, z, 0.005, 0.005, 0.006));
    }
  }

  // A skewer along the top of the muzzle, sticking out in front.
  g.add(rod(0.0028, [0, r + 0.001, front + 0.045], [0, r + 0.001, front - 0.018], M.skewer));
  g.add(glue(M.glue, 0, r, front + 0.02, 0.004, 0.003, 0.012));

  return { group: g, muzzle: front, top: r };
}
