// 3D view (three.js): the map, players, pickups, grenades, tracers and the
// gun in your hands.

import * as THREE from '../vendor/three.module.min.js';
import { quality } from './quality.js';
import { PERSPECTIVE_MAX, isFisheye, lensStrength, lensScale, maxAngle } from './lens.js';
import { cardboardGun } from './cardboard.js';
import { Post } from './post.js';
import { World } from './world.js';

/// How the world looks. A theme (themes.js: `world`) goes over these, item
/// by item.
export const PLAIN = {
  // The haze far away; the sky too, unless it has a colour of its own.
  fog: 0x8ec5f5,
  sky: null,
  // Light from the sky and off the ground: [sky, ground, strength], and
  // the sun: [colour, strength, x, y, z].
  hemi: [0xdff0ff, 0x6b8a4a, 1.6],
  sun: [0xffffff, 1.6, 60, 100, 30],
  // The ground by height, and beyond the fence. `checker`: how bright
  // every other square of it is.
  low: 0x5e9b3e,
  mid: 0x7fb24f,
  high: 0xb6b27a,
  outer: 0x5f9a40,
  checker: 0.95,
  // The solids, tree crowns (`crown`: their shape), tanks.
  wall: 0xd9d0b8,
  roof: 0x9a5a3a,
  rock: 0x8b8d90,
  cover: 0xb9a774,
  crate: 0x9c7240,
  trunk: 0x6b4a2b,
  fence: 0x6f7a80,
  leaves: 0x2f7a35,
  crown: 'cone',
  tank: 0x5b6b3a,
  // Each building in one of these instead of `wall` / `roof`.
  tints: null,
  roofTints: null,
  // Everybody in one colour (looks without colours); null: each their own.
  player: null,
  head: 'ball',
  // The ring's wall, bullets, shells, explosions.
  ring: 0xff5a2a,
  ringOpacity: 0.3,
  tracer: 0xfff2a8,
  shell: 0xffb040,
  explosion: 0xffa040,
  // What is written over things (see LABELS), the marks over enemies.
  labels: null,
  marks: { seen: 0xff3030, spotted: 0xffd400 },
  // What is done to the finished picture (post.js), or null.
  post: null,
};

/// The solids by kind (one with another name is drawn as a wall).
const KINDS = ['wall', 'roof', 'rock', 'cover', 'crate', 'trunk', 'fence'];

/// Name plates, health bars, the words on pickups and signs.
export const LABELS = {
  font: 'system-ui, sans-serif',
  text: '#fff',
  paper: 'rgba(0,0,0,0.5)',
  // A line around the plate, or null.
  edge: null,
  bar: { back: 'rgba(0,0,0,0.65)', empty: '#3a3a3a', high: '#45d14a', mid: '#f2c230', low: '#f04030' },
  damage: '#ffffff',
  head: '#ff4040',
  // An outline around damage numbers, or null.
  damageEdge: null,
};

/// How near the camera sees (metres), and how much smaller the gun in the
/// hands is made, about the eye. That leaves the picture as it is, but its
/// muzzle ends closer than you can get to a wall (0.4 m) and never goes into
/// one. (The camera then sees nearer by as much, not to cut into the gun.)
const NEAR = 0.05;
const IN_HANDS = 0.45;

/// Labels are on a layer of their own: over a processed picture (post.js)
/// they are drawn last, as they are, so that they can be read.
const LABEL_LAYER = 1;

/// The ring's wall: how high its middle is, and how tall it is: from below
/// the ground to far over everyone's head.
const WALL = { middle: 30, height: 160 };

/// What is see-through is drawn from the back to the front, with the two
/// halves of the ring's wall in their places among it: what is behind the
/// far half first, and what is in front of all of it last. (None of it goes
/// into the depth buffer: a name plate would leave a hole in the wall as
/// large as its box, the clear part too.)
export const DRAWN = { behind: 1, far: 2, inside: 3, near: 4, before: 5 };

/// When a see-through thing at `at` is drawn (DRAWN), seen from `eye`.
/// ring: {x, z, r}, or null.
export function drawnWhen(ring, eye, at) {
  if (!ring) return DRAWN.before;
  const [dx, dz] = [at.x - eye.x, at.z - eye.z];
  const [ex, ez] = [eye.x - ring.x, eye.z - ring.z];
  const a = dx * dx + dz * dz;
  const b = ex * dx + ez * dz;
  const d = b * b - a * (ex * ex + ez * ez - ring.r * ring.r);
  if (a < 1e-9 || d <= 0) return DRAWN.before;
  // Whether the way there goes through the wall at t (0: the eye, 1: there),
  // and not over it.
  const through = (t) => t > 0 && t < 1 && Math.abs(eye.y + (at.y - eye.y) * t - WALL.middle) < WALL.height / 2;
  const half = Math.sqrt(d);
  if (through((half - b) / a)) return DRAWN.behind;
  return through((-half - b) / a) ? DRAWN.inside : DRAWN.before;
}

/// Surfaces a user texture can go on (textures.js): the solids by kind,
/// the ground, tree crowns, tanks. (`sky` is the scene's background.)
const TILED = ['ground', 'wall', 'roof', 'rock', 'cover', 'crate', 'trunk', 'fence'];

/// Texture coordinates from where a surface is in the world, so an image
/// tiles at one size whatever the size of the box it is on (the boxes are
/// instances of one unit cube). `flat`: always from above (the ground).
function worldUv(mat, flat) {
  mat.userData.texSize = { value: 4 };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.texSize = mat.userData.texSize;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float texSize;').replace(
      '#include <uv_vertex>',
      `#include <uv_vertex>
#ifdef USE_MAP
{
  vec4 wp = vec4( position, 1.0 );
  #ifdef USE_INSTANCING
  wp = instanceMatrix * wp;
  #endif
  wp = modelMatrix * wp;
  vec3 an = abs( normal );
  vec2 wuv = ${flat ? 'wp.xz' : '( an.y > 0.5 ? wp.xz : ( an.x > 0.5 ? wp.zy : wp.xy ) )'};
  vMapUv = wuv / texSize;
}
#endif`,
    );
  };
  mat.customProgramCacheKey = () => (flat ? 'world-uv-flat' : 'world-uv-box');
  return mat;
}

const PICKUP_STYLE = {
  ar: [0x2f6fd6, 'AR'],
  smg: [0x2f6fd6, 'SMG'],
  sg: [0x2f6fd6, 'SG'],
  sr: [0x2f6fd6, 'SR'],
  medkit: [0xd83a3a, '+'],
  grenade: [0x3f7d2c, 'G'],
  ammo: [0xc9a227, '弾'],
};

/// The cardboard guns seen in the world (other players' hands, the ground):
/// how much smaller than the one in your hands, and from how far away they
/// are a plain box.
const WORLD_GUN = { hands: 0.6, ground: 0.85, item: 1.9 };

/// Where there are more guns in a picture than are all drawn as they are
/// (quality.js) those that look as small as from so many m (with a field of
/// view of 90 degrees: through a scope they are nearer) are drawn coarsely.
const SMALL = 60;

/// Marks what several objects use, so that none of them takes it along
/// (see free). Returns it.
function shared(x) {
  x.userData.shared = true;
  return x;
}

/// Frees what the graphics card holds for an object taken off the scene.
function free(root) {
  root.traverse((o) => {
    // (Sprites all have one geometry between them.)
    if (o.geometry && !o.isSprite && !o.geometry.userData.shared) o.geometry.dispose();
    if (o.material && !o.material.userData.shared) {
      const { map } = o.material;
      if (map && !map.userData.shared) map.dispose();
      o.material.dispose();
    }
    if (o.isInstancedMesh) o.dispose();
  });
}

/// Every mesh under `root` merged into a few meshes, for the copies of a gun
/// in the world (a few draw calls instead of one per part). Plain coloured
/// Lambert parts become one vertex-coloured mesh (per side); the rest, one
/// mesh per material.
function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  const solid = {};
  const bucketOf = (mat) => {
    let key = mat;
    if (mat.isMeshLambertMaterial && !mat.map && !mat.transparent) {
      key = `solid${mat.side}`;
      solid[key] ||= new THREE.MeshLambertMaterial({ vertexColors: true, side: mat.side });
    }
    if (!buckets.has(key)) buckets.set(key, { mat: solid[key] || mat, pos: [], nor: [], uv: [], col: [], colored: !!solid[key] });
    return buckets.get(key);
  };
  const m4 = new THREE.Matrix4();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const geo = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()).applyMatrix4(m4.multiplyMatrices(inv, o.matrixWorld));
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const n = geo.attributes.position.count;
    const ranges = Array.isArray(o.material) && geo.groups.length ? geo.groups : [{ start: 0, count: n, materialIndex: 0 }];
    for (const r of ranges) {
      const mat = mats[r.materialIndex];
      if (!mat) continue;
      const b = bucketOf(mat);
      const end = Math.min(n, r.start + r.count);
      for (let i = r.start; i < end; i++) {
        b.pos.push(geo.attributes.position.getX(i), geo.attributes.position.getY(i), geo.attributes.position.getZ(i));
        b.nor.push(geo.attributes.normal.getX(i), geo.attributes.normal.getY(i), geo.attributes.normal.getZ(i));
        b.uv.push(geo.attributes.uv ? geo.attributes.uv.getX(i) : 0, geo.attributes.uv ? geo.attributes.uv.getY(i) : 0);
        if (b.colored) b.col.push(mat.color.r, mat.color.g, mat.color.b);
      }
    }
    geo.dispose();
  });
  const out = new THREE.Group();
  for (const b of buckets.values()) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    if (b.colored) geo.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
    geo.computeBoundingSphere();
    out.add(new THREE.Mesh(geo, b.mat));
  }
  return out;
}

/// The same gun for where it is a few points large: its outline and its
/// colours, without what nobody could make out. (Corners near each other
/// become one, and what has no size then is left out.)
function coarse(merged, long) {
  const cell = long / 28;
  const spots = new Map();
  const faces = new Map();
  for (const { geometry, material } of merged.children) {
    if (material.transparent) continue;
    const { position, color } = geometry.attributes;
    for (let i = 0; i < position.count; i += 3) {
      const corners = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(position, i + k));
      const at = corners.map((corner) => {
        const p = corner.toArray();
        const key = p.map((v) => Math.round(v / cell)).join();
        const s = spots.get(key) || { key, sum: [0, 0, 0], n: 0 };
        spots.set(key, s);
        p.forEach((v, c) => (s.sum[c] += v));
        s.n++;
        return s;
      });
      if (at[0] === at[1] || at[1] === at[2] || at[0] === at[2]) continue;
      const first = at.indexOf(at.reduce((a, b) => (a.key < b.key ? a : b)));
      const turned = [0, 1, 2].map((k) => at[(first + k) % 3]);
      const tint = color ? [color.getX(i), color.getY(i), color.getZ(i)] : material.color.toArray();
      // (What lies on top of each other is the mean of it, by size.)
      const key = turned.map((s) => s.key).join(' ');
      const f = faces.get(key) || { at: turned, tint: [0, 0, 0], size: 0 };
      faces.set(key, f);
      const size = new THREE.Triangle(...corners).getArea();
      tint.forEach((v, c) => (f.tint[c] += v * size));
      f.size += size;
    }
  }
  const [pos, col] = [[], []];
  for (const { at, tint, size } of faces.values()) {
    for (const s of at) {
      pos.push(...s.sum.map((v) => v / s.n));
      col.push(...tint.map((v) => v / size));
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
}

function playerColor(id) {
  const hues = [0.0, 0.58, 0.12, 0.33, 0.8, 0.5, 0.05, 0.68, 0.22, 0.9];
  return new THREE.Color().setHSL(hues[id % hues.length], 0.65, 0.5);
}

/// A label's material: see-through (DRAWN). Over a processed picture the
/// canvas has no depth of the world to go by: the label looks it up in the
/// small picture's. `over`: in front of everything.
const behind = { depth: { value: null }, box: { value: new THREE.Vector4() }, on: { value: 0 } };
function labelMaterial(tex, over = false) {
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: !over, depthWrite: false, transparent: true, fog: false });
  if (over) return mat;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { behindDepth: behind.depth, behindBox: behind.box, behindOn: behind.on });
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D behindDepth;\nuniform vec4 behindBox;\nuniform float behindOn;')
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
if ( behindOn > 0.5 && gl_FragCoord.z > texture2D( behindDepth, gl_FragCoord.xy * behindBox.xy + behindBox.zw ).x ) discard;`,
      );
  };
  mat.customProgramCacheKey = () => 'label';
  return mat;
}

function labelSprite(text, style, { color = style.text, paper = style.paper, edge = null, scale = 1, over = false } = {}) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = `28px ${style.font}`;
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 16;
  c.width = w;
  c.height = 40;
  ctx.font = font;
  if (paper) {
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, w, 40);
    if (style.edge) {
      ctx.strokeStyle = style.edge;
      ctx.lineWidth = 3;
      ctx.strokeRect(1.5, 1.5, w - 3, 37);
    }
  }
  ctx.textBaseline = 'middle';
  if (edge) {
    ctx.strokeStyle = edge;
    ctx.lineWidth = 6;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, 8, 21);
  }
  ctx.fillStyle = color;
  ctx.fillText(text, 8, 21);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(labelMaterial(tex, over));
  s.layers.set(LABEL_LAYER);
  s.scale.set((w / 40) * 0.45 * scale, 0.45 * scale, 1);
  return s;
}

/// A name plate over a player: the name, and a health bar when the health
/// is known (watching, offline practice). Redrawn only when it changes.
function makePlate() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 76;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(labelMaterial(tex));
  s.layers.set(LABEL_LAYER);
  s.userData = { canvas: c, tex, key: null };
  s.scale.set(2.5, (2.5 * 76) / 256, 1);
  return s;
}

function drawPlate(s, name, hp, showName, showHp, style) {
  const bar = showHp && hp != null;
  const key = `${showName ? name : ''}|${bar ? Math.round(hp) : ''}`;
  if (s.userData.key === key && s.userData.style === style) return;
  s.userData.key = key;
  s.userData.style = style;
  const c = s.userData.canvas;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (showName) {
    g.font = `600 26px ${style.font}`;
    const w = Math.min(c.width - 4, Math.ceil(g.measureText(name).width) + 16);
    g.fillStyle = style.paper;
    g.fillRect((c.width - w) / 2, 2, w, 34);
    if (style.edge) {
      g.strokeStyle = style.edge;
      g.lineWidth = 3;
      g.strokeRect((c.width - w) / 2 + 1.5, 3.5, w - 3, 31);
    }
    g.fillStyle = style.text;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(name, c.width / 2, 20, c.width - 12);
  }
  if (bar) {
    const v = Math.max(0, Math.min(100, hp)) / 100;
    const x = 28;
    const y = 46;
    const w = c.width - 56;
    g.fillStyle = style.bar.back;
    g.fillRect(x - 3, y - 3, w + 6, 22);
    g.fillStyle = style.bar.empty;
    g.fillRect(x, y, w, 16);
    g.fillStyle = v > 0.6 ? style.bar.high : v > 0.3 ? style.bar.mid : style.bar.low;
    g.fillRect(x, y, w * v, 16);
  }
  s.visible = showName || bar;
  s.userData.tex.needsUpdate = true;
}

/// The triangle over an enemy: white, to be tinted, in a black line, or in
/// two colours of a look.
const triangles = new Map();
function triangle(fill, line) {
  const key = `${fill} ${line}`;
  if (triangles.has(key)) return triangles.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.fillStyle = fill;
  g.strokeStyle = line;
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(4, 6);
  g.lineTo(28, 6);
  g.lineTo(16, 26);
  g.closePath();
  g.stroke();
  g.fill();
  const tex = shared(new THREE.CanvasTexture(c));
  triangles.set(key, tex);
  return tex;
}

/// How large a ▼ is on the screen, at whatever distance.
const MARKER = 0.035;
function makeMarker() {
  const mat = new THREE.SpriteMaterial({ map: triangle('#ffffff', '#000000'), depthTest: false, transparent: true, sizeAttenuation: false, fog: false });
  const s = new THREE.Sprite(mat);
  s.scale.set(MARKER, MARKER, 1);
  s.renderOrder = 10;
  s.layers.set(LABEL_LAYER);
  return s;
}

/// mark: a colour, or [fill, line].
function paintMarker(s, mark, size) {
  s.scale.set(MARKER * size, MARKER * size, 1);
  const two = Array.isArray(mark);
  s.material.map = two ? triangle(...mark) : triangle('#ffffff', '#000000');
  s.material.color.setHex(two ? 0xffffff : mark);
}

/// Boxes, triangles and the like as one geometry: [{ geo, at: [x, y, z],
/// uv: [across, up] (how often a texture repeats on it) }].
function joined(parts) {
  const pos = [];
  const nor = [];
  const uv = [];
  for (const { geo, at = [0, 0, 0], uv: k = [1, 1] } of parts) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i) + at[0], p.getY(i) + at[1], p.getZ(i) + at[2]);
      nor.push(g.attributes.normal.getX(i), g.attributes.normal.getY(i), g.attributes.normal.getZ(i));
      uv.push(g.attributes.uv.getX(i) * k[0], g.attributes.uv.getY(i) * k[1]);
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return out;
}

/// Tree crowns, all one metre high and one in radius (each tree stretches
/// its own: 5 m high, 1.8 to 3 m in radius, from 2 or 3 m over the ground).
export const CROWNS = {
  cone: () => new THREE.ConeGeometry(1, 1, 7),
  // A round, leafy tree.
  ball: () => {
    const geo = new THREE.IcosahedronGeometry(1, 1);
    geo.scale(1, 0.5, 1);
    geo.computeVertexNormals();
    return geo;
  },
  // Blocks: a wide layer and a narrower one on top of it.
  box: () =>
    joined([
      { geo: new THREE.BoxGeometry(1.8, 0.6, 1.8), at: [0, -0.2, 0], uv: [1, 0.66] },
      { geo: new THREE.BoxGeometry(1.1, 0.4, 1.1), at: [0, 0.3, 0], uv: [0.6, 0.45] },
    ]),
  // A palm: fronds arching out from the top of the trunk (which stands
  // about 7 m high), a stub of green below them.
  palm: () => {
    const TOP = 0.4;
    const FRONDS = 9;
    const JOINTS = 6;
    const pos = [];
    const uv = [];
    const tri = (...p) => {
      for (const q of p) {
        pos.push(...q);
        uv.push(0, 0);
      }
    };
    for (let f = 0; f < FRONDS; f++) {
      const a = (f / FRONDS) * Math.PI * 2 + (f % 3) * 0.13;
      const long = 1.12 - (f % 3) * 0.14;
      const lift = 0.11 - (f % 2) * 0.05;
      // Along the frond: how far out, how high; its two sides hang down
      // from the rib.
      const at = (t, side) => {
        const out = long * t;
        const wide = 0.2 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.88)) * side;
        const y = TOP + lift * Math.sin(Math.min(1, t * 2) * Math.PI * 0.5) - 0.42 * t * t * t - 0.1 * t - Math.abs(side) * 0.035;
        return [Math.cos(a) * out - Math.sin(a) * wide, y, Math.sin(a) * out + Math.cos(a) * wide];
      };
      for (let j = 0; j < JOINTS; j++) {
        const t0 = j / JOINTS;
        const t1 = (j + 1) / JOINTS;
        for (const side of [-1, 1]) {
          tri(at(t0, 0), at(t1, 0), at(t0, side));
          tri(at(t1, 0), at(t1, side), at(t0, side));
        }
      }
    }
    const leaf = new THREE.BufferGeometry();
    leaf.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    leaf.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    leaf.computeVertexNormals();
    // (As wide as the trunk for a crown 2.4 m in radius.)
    return joined([{ geo: leaf }, { geo: new THREE.CylinderGeometry(0.09, 0.17, 0.24, 6), at: [0, TOP - 0.1, 0] }]);
  },
};

/// Whether a camera draws the labels along with the world.
function showLabels(camera, on) {
  camera.layers.set(0);
  if (on) camera.layers.enable(LABEL_LAYER);
}

/// How high the trunk of a tree ([x, z, radius, bottom] of its crown) is
/// drawn, at most to `top`: a crown that is a cone is too narrow near its
/// tip to hide it, so it ends where it still fits (0.6 m square, in a cone of
/// seven sides 5 m high).
export function trunkTop([, , r, base], top) {
  return Math.min(top, base + 5 - (5 * 0.45) / (r * Math.cos(Math.PI / 7)));
}

const UP = new THREE.Vector3(0, 1, 0);

/// The directions of the cube's faces, in the order of CubeCamera's
/// cameras (and of the faces of its render target): +x −x +y −y +z −z.
const FACE_AXES = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/// All the bullets in the air, drawn at once: hundreds of them are no more
/// work for the graphics card than one.
class Streaks {
  constructor(scene) {
    this.scene = scene;
    this.lines = null;
    this.room = 0;
  }

  /// Each from where it was 15 ms ago to where it is now.
  show(bullets, color) {
    if (bullets.length > this.room || !this.lines) {
      if (!bullets.length) return;
      if (this.lines) {
        this.scene.remove(this.lines);
        free(this.lines);
      }
      this.room = Math.max(64, bullets.length * 2);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.room * 6), 3).setUsage(THREE.DynamicDrawUsage));
      this.lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9 }));
      this.lines.frustumCulled = false;
      this.scene.add(this.lines);
    }
    const { geometry, material } = this.lines;
    const at = geometry.attributes.position;
    let i = 0;
    for (const { from, vel, g, t, life } of bullets) {
      for (const then of [Math.max(0, t - 0.015), t]) {
        const s = Math.min(then, life);
        at.setXYZ(i++, from.x + vel.x * s, from.y + vel.y * s - 0.5 * g * s * s, from.z + vel.z * s);
      }
    }
    at.clearUpdateRanges();
    at.addUpdateRange(0, i * 3);
    at.needsUpdate = true;
    geometry.setDrawRange(0, i);
    material.color.setHex(color);
    this.lines.visible = i > 0;
  }
}

/// What there are many of, the players' bodies and heads and all the guns,
/// each kind drawn at once: a thousand of them are a few calls to the graphics
/// card, not thousands.
class Crowd {
  constructor(scene) {
    this.scene = scene;
    this.kinds = new Map();
  }

  /// A kind of thing. parts: the meshes it is made of ({ geometry, material }).
  /// tinted: each in a colour of its own.
  kind(name, parts, tinted = false) {
    const had = this.kinds.get(name);
    if (had) {
      for (const mesh of had.meshes) {
        this.scene.remove(mesh);
        free(mesh);
      }
    }
    const k = { parts, tinted, n: 0, room: 0, meshes: [], at: null, tint: null };
    this.kinds.set(name, k);
    this.grow(k);
  }

  grow(k) {
    k.room = Math.max(32, k.room * 2);
    const roomy = (old, size) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(k.room * size), size).setUsage(THREE.DynamicDrawUsage);
      if (old) a.array.set(old.array);
      return a;
    };
    k.at = roomy(k.at, 16);
    if (k.tinted) k.tint = roomy(k.tint, 3);
    for (const old of k.meshes) {
      this.scene.remove(old);
      old.dispose();
    }
    k.meshes = k.parts.map(({ geometry, material }) => {
      const mesh = new THREE.InstancedMesh(geometry, material, 0);
      mesh.instanceMatrix = k.at;
      mesh.instanceColor = k.tint;
      // (Who is in the picture is looked at one by one: see Renderer.muster.)
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      return mesh;
    });
  }

  clear() {
    for (const k of this.kinds.values()) k.n = 0;
  }

  /// One more, at x, y, z, turned by an angle (its cosine and sine), this tall
  /// and this long.
  put(name, x, y, z, c, s, scale, tall, long, color = null) {
    const k = this.kinds.get(name);
    if (k.n === k.room) this.grow(k);
    const sx = scale;
    const sy = scale * tall;
    const sz = scale * long;
    k.at.array.set([c * sx, 0, -s * sx, 0, 0, sy, 0, 0, s * sz, 0, c * sz, 0, x, y, z, 1], k.n * 16);
    if (color) color.toArray(k.tint.array, k.n * 3);
    k.n += 1;
  }

  /// One more, by where it is in the world (a matrix).
  lay(name, { elements }) {
    const k = this.kinds.get(name);
    if (k.n === k.room) this.grow(k);
    k.at.array.set(elements, k.n * 16);
    k.n += 1;
  }

  /// That was all of them.
  done() {
    for (const k of this.kinds.values()) {
      for (const mesh of k.meshes) {
        mesh.count = k.n;
        mesh.visible = k.n > 0;
      }
      for (const a of [k.at, k.tint]) {
        if (!a || !k.n) continue;
        a.clearUpdateRanges();
        a.addUpdateRange(0, k.n * a.itemSize);
        a.needsUpdate = true;
      }
    }
  }
}

export class Renderer {
  /// `fixed`: { w, h } to draw at, whatever the canvas is shown at.
  constructor(canvas, settings, fixed = null) {
    this.s = settings;
    this.fixed = fixed;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(PLAIN.fog, 70, 230);
    this.camera = new THREE.PerspectiveCamera(80, 1, NEAR, 600);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    // The small second view (the wipe while watching with the automatic camera).
    this.insetCamera = new THREE.PerspectiveCamera(80, 16 / 9, NEAR, 600);
    this.insetCamera.rotation.order = 'YXZ';
    // In the scene, so the gun it carries for an inset view is drawn.
    this.scene.add(this.insetCamera);
    this.hemi = new THREE.HemisphereLight();
    this.sun = new THREE.DirectionalLight();
    this.scene.add(this.hemi, this.sun);
    this.mapGroup = new THREE.Group();
    this.scene.add(this.mapGroup);
    this.players = new Map();
    this.pickups = new Map();
    this.words = new Map();
    // ... and the list they were made from (setPickups).
    this.lying = [];
    this.grenades = new Map();
    this.tanks = new Map();
    this.effects = [];
    // The map on the field (and how high its ground is: world.js), and the
    // meshes whose instances have colours of their own (houses), with those
    // colours.
    this.map = null;
    this.ground = null;
    this.tinted = [];
    // Materials a texture can go on, and the textures set (slot -> {tex,
    // size, tint}). Their colours come with the look (setLook).
    this.mats = {};
    this.textures = new Map();
    for (const kind of TILED) {
      const flat = kind === 'ground';
      this.mats[kind] = worldUv(new THREE.MeshLambertMaterial({ vertexColors: flat }), flat);
    }
    this.mats.leaves = new THREE.MeshLambertMaterial();
    this.mats.tank = new THREE.MeshLambertMaterial();
    for (const mat of Object.values(this.mats)) shared(mat);
    // The ring: a wall of light around the circle, in two halves (DRAWN):
    // the far one shows its inside, the near one (seen from outside the
    // circle) its outside.
    this.ring = new THREE.Group();
    this.circle = null;
    const wall = new THREE.CylinderGeometry(1, 1, 1, 128, 1, true);
    for (const [side, order] of [[THREE.BackSide, DRAWN.far], [THREE.FrontSide, DRAWN.near]]) {
      const half = new THREE.Mesh(wall, new THREE.MeshBasicMaterial({ transparent: true, side, depthWrite: false, fog: false }));
      half.renderOrder = order;
      this.ring.add(half);
    }
    this.ring.visible = false;
    this.scene.add(this.ring);
    this.streaks = new Streaks(this.scene);
    // The see-through things whose place among it changes. (Looked at for
    // every view that is drawn, the small one and each side of a wide one.)
    this.seeThrough = new Set();
    const eye = new THREE.Vector3();
    const at = new THREE.Vector3();
    this.crowd = new Crowd(this.scene);
    this.scene.onBeforeRender = (r, scene, camera) => {
      eye.setFromMatrixPosition(camera.matrixWorld);
      this.muster(camera, eye);
      for (const o of this.seeThrough) o.renderOrder = drawnWhen(this.circle, eye, at.setFromMatrixPosition(o.matrixWorld));
    };
    this.buildViewmodel();
    this.setLook(null);
    this.resize();
    if (!fixed) {
      // (Not by the window's word alone: some browsers inside an app make the
      // page lower without one. Before the next picture, as a new size empties
      // the canvas.)
      const sized = () => {
        this.unsized = true;
        this.stale = true;
      };
      window.addEventListener('resize', sized);
      this.sizes = new ResizeObserver(sized);
      this.sizes.observe(this.renderer.domElement);
    }
  }

  /// Gives everything back, the graphics context too.
  dispose() {
    this.clear();
    if (this.sizes) this.sizes.disconnect();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  /// Draws at the size the canvas is shown at: what is left of the window
  /// beside the task bar and the like.
  resize() {
    this.unsized = false;
    const r = this.renderer;
    const el = r.domElement;
    const w = this.fixed ? this.fixed.w : Math.max(1, el.clientWidth);
    const h = this.fixed ? this.fixed.h : Math.max(1, el.clientHeight);
    const ratio = this.fixed ? 1 : Math.min(quality(this.s).ratio, window.devicePixelRatio || 1);
    const size = `${w} ${h} ${ratio}`;
    if (size === this.size) return;
    this.size = size;
    // (Setting the size empties the canvas.)
    this.stale = true;
    r.setPixelRatio(ratio);
    r.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /// How the world looks: a theme's `world` (themes.js) over PLAIN, or null
  /// for PLAIN alone.
  setLook(world) {
    if (this.look && this.world === world) return;
    this.world = world;
    const look = { ...PLAIN, ...(world || {}) };
    look.labels = { ...LABELS, ...(look.labels || {}) };
    look.labels.bar = { ...LABELS.bar, ...(look.labels.bar || {}) };
    this.look = look;
    this.scene.fog.color.setHex(look.fog);
    this.sky = new THREE.Color(look.sky ?? look.fog);
    this.hemi.color.setHex(look.hemi[0]);
    this.hemi.groundColor.setHex(look.hemi[1]);
    this.hemi.intensity = look.hemi[2];
    this.sun.color.setHex(look.sun[0]);
    this.sun.intensity = look.sun[1];
    this.sun.position.set(look.sun[2], look.sun[3], look.sun[4]);
    for (const { material } of this.ring.children) {
      material.color.setHex(look.ring);
      material.opacity = look.ringOpacity;
    }
    this.mats.leaves.side = look.crown === 'palm' ? THREE.DoubleSide : THREE.FrontSide;
    for (const slot of [...Object.keys(this.mats), 'sky']) this.applyTexture(slot);
    if (this.post) this.post.dispose();
    this.post = look.post ? new Post(this.renderer, look.post) : null;
    this.dressAll();
    // What has words on it is made again (name plates see to it themselves).
    for (const p of this.pickups.values()) this.drop(p);
    this.pickups.clear();
    for (const { material } of this.words.values()) {
      material.map.dispose();
      material.dispose();
    }
    this.words.clear();
    this.setPickups(this.lying);
    if (this.map) this.buildField(this.map);
    this.stale = true;
  }

  /// Takes an object off the scene for good.
  drop(obj) {
    this.scene.remove(obj);
    obj.traverse((o) => this.seeThrough.delete(o));
    free(obj);
  }

  /// Takes the field away.
  dropField() {
    for (const o of this.mapGroup.children) {
      this.seeThrough.delete(o);
      free(o);
    }
    this.mapGroup.clear();
    this.tinted = [];
  }

  clear() {
    this.dropField();
    this.map = null;
    this.ground = null;
    for (const p of this.players.values()) this.drop(p.group);
    this.players.clear();
    for (const p of this.pickups.values()) this.drop(p);
    this.pickups.clear();
    this.lying = [];
    for (const g of this.grenades.values()) this.drop(g);
    this.grenades.clear();
    for (const t of this.tanks.values()) this.drop(t.group);
    this.tanks.clear();
    this.setRing(null);
    this.clearEffects();
  }

  /// Bullets on their way, smoke, numbers: gone.
  clearEffects() {
    for (const e of this.effects) if (e.obj) this.drop(e.obj);
    this.effects = [];
    this.streaks.show([], this.look.tracer);
    this.flashTime = 0;
    if (this.flash) this.flash.visible = false;
  }

  buildMap(map) {
    this.clear();
    this.map = map;
    this.ground = new World(map);
    this.buildField(map);
  }

  buildField(map) {
    this.dropField();
    const look = this.look;
    // Outside the fence: flat ground, as a frame around the field only. (One
    // plane under everything showed through wherever the field dips below
    // it, down to -2.5 m: over the feet, and in deep dips over the eyes.)
    const outerMat = new THREE.MeshLambertMaterial({ color: look.outer });
    const inner = map.half;
    const outerHalf = map.half + 200;
    const band = outerHalf - inner;
    for (const [w, d, x, z] of [
      [outerHalf * 2, band, 0, -(inner + band / 2)],
      [outerHalf * 2, band, 0, inner + band / 2],
      [band, inner * 2, -(inner + band / 2), 0],
      [band, inner * 2, inner + band / 2, 0],
    ]) {
      const outer = new THREE.Mesh(new THREE.PlaneGeometry(w, d), outerMat);
      outer.rotation.x = -Math.PI / 2;
      outer.position.set(x, -0.05, z);
      this.mapGroup.add(outer);
    }

    // The terrain: one vertex per height sample, coloured by height, with a
    // faint grid so slopes and movement are easy to read.
    const n = map.grid;
    const geo = new THREE.PlaneGeometry(map.half * 2, map.half * 2, n - 1, n - 1);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const low = new THREE.Color(look.low);
    const mid = new THREE.Color(look.mid);
    const high = new THREE.Color(look.high);
    const c = new THREE.Color();
    for (let k = 0; k < pos.count; k++) {
      // PlaneGeometry rows run from -z to +z after the rotation, matching
      // the row-major (z, then x) height grid.
      const i = k % n;
      const j = Math.floor(k / n);
      const y = map.heights[j * n + i];
      pos.setY(k, y);
      const t = Math.max(0, Math.min(1, y / 9));
      if (t < 0.5) c.copy(low).lerp(mid, t * 2);
      else c.copy(mid).lerp(high, (t - 0.5) * 2);
      const checker = (i + j) % 2 ? 1 : look.checker;
      colors[k * 3] = c.r * checker;
      colors[k * 3 + 1] = c.g * checker;
      colors[k * 3 + 2] = c.b * checker;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const terrain = new THREE.Mesh(geo, this.mats.ground);
    this.mapGroup.add(terrain);

    // Solids and tree crowns: instanced, one mesh per kind and 100 m tile
    // (a draw call for each instead of one per box, of which the field holds
    // well over a thousand; tiles out of view are still skipped).
    const TILE = 100;
    const tile = (x, z) => `${Math.floor((x + map.half) / TILE)},${Math.floor((z + map.half) / TILE)}`;
    const box = new THREE.BoxGeometry(1, 1, 1);
    const byKind = new Map();
    const tintOf = this.houseTints(map);
    for (const s of map.solids) {
      const kind = KINDS.includes(s.kind) ? s.kind : 'wall';
      const key = `${kind}|${tile((s.min.x + s.max.x) / 2, (s.min.z + s.max.z) / 2)}`;
      if (!byKind.has(key)) byKind.set(key, []);
      byKind.get(key).push(s);
    }
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const topOf = (s, kind) => {
      if (kind !== 'trunk' || (CROWNS[look.crown] || CROWNS.cone) !== CROWNS.cone) return s.max.y;
      const tree = map.trees.find(([x, z]) => Math.abs((s.min.x + s.max.x) / 2 - x) < 0.01 && Math.abs((s.min.z + s.max.z) / 2 - z) < 0.01);
      return tree ? trunkTop(tree, s.max.y) : s.max.y;
    };
    for (const [key, list] of byKind) {
      const kind = key.split('|')[0];
      const inst = new THREE.InstancedMesh(box, this.mats[kind], list.length);
      list.forEach((s, i) => {
        const top = topOf(s, kind);
        v.set((s.min.x + s.max.x) / 2, (s.min.y + top) / 2, (s.min.z + s.max.z) / 2);
        sc.set(s.max.x - s.min.x, top - s.min.y, s.max.z - s.min.z);
        inst.setMatrixAt(i, m4.compose(v, q, sc));
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.mapGroup.add(inst);
      if (kind === 'wall' ? look.tints : kind === 'roof' && look.roofTints) {
        list.forEach((s, i) => inst.setColorAt(i, tintOf(s, kind)));
        this.tinted.push({ inst, kind, colors: inst.instanceColor });
      }
    }
    for (const kind of ['wall', 'roof']) this.applyTexture(kind);
    // Signs (firing range distances).
    for (const l of map.labels || []) {
      const s = labelSprite(l.text, look.labels, { paper: look.labels.edge ? look.labels.paper : 'rgba(20,40,120,0.8)', scale: 2.2 });
      s.position.set(l.pos.x, this.ground.height(l.pos.x, l.pos.z) + l.pos.y, l.pos.z);
      this.mapGroup.add(s);
      this.seeThrough.add(s);
    }
    const leaves = this.mats.leaves;
    const crown = (CROWNS[look.crown] || CROWNS.cone)();
    const treeTiles = new Map();
    for (const t of map.trees) {
      const key = tile(t[0], t[1]);
      if (!treeTiles.has(key)) treeTiles.set(key, []);
      treeTiles.get(key).push(t);
    }
    for (const list of treeTiles.values()) {
      const crowns = new THREE.InstancedMesh(crown, leaves, list.length);
      list.forEach(([x, z, r, base], i) => {
        // (Palms each turned another way: they are not round.)
        if (look.crown === 'palm') q.setFromAxisAngle(UP, x * 7.3 + z * 3.1);
        crowns.setMatrixAt(i, m4.compose(v.set(x, base + 2.5, z), q, sc.set(r, 5, r)));
      });
      crowns.instanceMatrix.needsUpdate = true;
      crowns.computeBoundingSphere();
      this.mapGroup.add(crowns);
    }
  }

  /// The colour of each house, when houses have their own (look.tints):
  /// (solid, kind) → THREE.Color. A house is what stands under one roof.
  houseTints(map) {
    const { tints, roofTints, wall } = this.look;
    const roofs = map.solids.filter((s) => s.kind === 'roof');
    const colour = (list, i) => new THREE.Color(list[(i * 5 + Math.floor(i / list.length)) % list.length]);
    return (s, kind) => {
      if (kind === 'roof') return colour(roofTints, roofs.indexOf(s) * 3 + 1);
      const x = (s.min.x + s.max.x) / 2;
      const z = (s.min.z + s.max.z) / 2;
      const i = roofs.findIndex((r) => x > r.min.x - 0.1 && x < r.max.x + 0.1 && z > r.min.z - 0.1 && z < r.max.z + 0.1);
      return i < 0 ? new THREE.Color(wall) : colour(tints, i);
    };
  }

  /// Puts an image on a surface (a slot of textures.js), or with image =
  /// null takes it off again. `size`: metres one copy covers. `pixel`: in
  /// big, sharp pixels. `tint`: the surface's own colour shines through (an
  /// image otherwise takes its place).
  setTexture(slot, image, size, { pixel = false, tint = false } = {}) {
    const old = this.textures.get(slot);
    if (old) {
      old.tex.dispose();
      this.textures.delete(slot);
    }
    if (image) {
      const tex = new THREE.Texture(image);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      if (slot === 'sky') tex.mapping = THREE.EquirectangularReflectionMapping;
      else {
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
        if (pixel) tex.magFilter = THREE.NearestFilter;
      }
      this.textures.set(slot, { tex, size, tint });
    }
    this.applyTexture(slot);
  }

  applyTexture(slot) {
    const t = this.textures.get(slot);
    if (slot === 'sky') {
      this.scene.background = t ? t.tex : this.sky;
      return;
    }
    const mat = this.mats[slot];
    if (!mat) return;
    mat.map = t ? t.tex : null;
    // The image takes the place of the surface's own colours (they would
    // tint it), unless it is made to go with them.
    const own = !t || t.tint;
    if (slot === 'ground') mat.vertexColors = own;
    else {
      const houses = this.tinted.filter((h) => h.kind === slot);
      for (const h of houses) h.inst.instanceColor = own ? h.colors : null;
      mat.color.setHex(own && !houses.length ? this.look[slot] : 0xffffff);
    }
    if (mat.userData.texSize) mat.userData.texSize.value = (t && t.size) || 4;
    else if (t) {
      // Ordinary texture coordinates (tree crowns, tanks): repeat instead.
      const n = slot === 'leaves' ? 3 : 1;
      t.tex.repeat.set(n, n);
    }
    mat.needsUpdate = true;
  }

  /// Tanks on the field: [{id, x, y, z, yaw, aim, pitch, hp, driver}].
  /// `mine`: the tank you drive (its name plate is not shown). `label(t)`
  /// gives the text over a tank.
  setTanks(list, maxHp, mine, label) {
    const seen = new Set();
    for (const t of list) {
      seen.add(t.id);
      let m = this.tanks.get(t.id);
      if (!m) {
        m = this.buildTank();
        this.scene.add(m.group);
        this.tanks.set(t.id, m);
      }
      m.group.position.set(t.x, t.y, t.z);
      m.hull.rotation.y = t.yaw;
      m.turret.rotation.y = t.aim;
      m.gun.rotation.x = t.pitch;
      const own = t.id === mine;
      // From inside, only the gun is in view (the hull would fill it).
      m.hull.visible = !own;
      m.body.visible = !own;
      drawPlate(m.plate, label(t), (t.hp / (maxHp || 400)) * 100, this.s.get('nameplates') && !own, this.s.get('hpbars') && !own, this.look.labels);
      const ls = this.labelScale || 1;
      m.plate.scale.set(3.2 * ls, ((3.2 * 76) / 256) * ls, 1);
    }
    for (const [id, m] of this.tanks) {
      if (!seen.has(id)) {
        this.drop(m.group);
        this.tanks.delete(id);
      }
    }
  }

  buildTank() {
    const body = this.mats.tank;
    const dark = new THREE.MeshLambertMaterial({ color: 0x2c3122 });
    const B = (w, h, d, mat, x, y, z) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      return m;
    };
    const group = new THREE.Group();
    // The hull points along -Z, as players do.
    const hull = new THREE.Group();
    hull.add(B(2.6, 0.9, 4.2, body, 0, 0.95, 0), B(0.7, 0.9, 4.5, dark, -1.45, 0.45, 0), B(0.7, 0.9, 4.5, dark, 1.45, 0.45, 0));
    hull.add(B(2.6, 0.35, 0.9, body, 0, 0.75, -2.3));
    const turret = new THREE.Group();
    const turretBody = new THREE.Group();
    turretBody.add(B(2.0, 0.7, 2.3, body, 0, 1.75, 0.1), B(0.7, 0.2, 0.7, dark, 0.45, 2.2, 0.5));
    turret.add(turretBody);
    const gun = new THREE.Group();
    gun.position.set(0, 1.8, -0.9);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 3.2, 12), dark);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.z = -1.6;
    const brake = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.4, 12), dark);
    brake.rotation.x = Math.PI / 2;
    brake.position.z = -3.2;
    gun.add(barrel, brake);
    turret.add(gun);
    const plate = makePlate();
    plate.position.y = 3.5;
    group.add(hull, turret, plate);
    this.seeThrough.add(plate);
    return { group, hull, turret, body: turretBody, gun, plate };
  }

  /// The ring's wall: {x, z, r}, or null for none.
  setRing(ring) {
    this.circle = ring || null;
    this.ring.visible = !!ring;
    if (!ring) return;
    this.ring.position.set(ring.x, WALL.middle, ring.z);
    this.ring.scale.set(ring.r, WALL.height, ring.r);
  }

  /// A tank shell: a glowing ball flying its arc until it reaches `to`.
  shell(from, to, vel, gravity = 9.81) {
    const speedXZ = Math.hypot(vel.x, vel.z);
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    if (speed < 1) return;
    const flight = speedXZ > 1 ? Math.hypot(to.x - from.x, to.z - from.z) / speedXZ : Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / speed;
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), new THREE.MeshBasicMaterial({ color: this.look.shell, fog: false }));
    m.position.set(from.x, from.y, from.z);
    this.scene.add(m);
    this.effects.push({ obj: m, t: 0, life: Math.max(0.03, flight), kind: 'shell', from, vel, g: gravity });
  }

  /// A number rising from where a hit landed.
  /// `of`: who was hit (not shown in the small view through their eyes).
  damageNumber(pos, dmg, head, of = null) {
    const text = String(Math.round(dmg));
    const style = this.look.labels;
    const s = labelSprite(text, style, { color: head ? style.head : style.damage, paper: null, edge: style.damageEdge, scale: head ? 1.6 : 1.2, over: true });
    s.renderOrder = 11;
    s.position.set(pos.x + (Math.random() - 0.5) * 0.4, pos.y, pos.z);
    this.scene.add(s);
    const anim = this.s.get('uianim');
    this.effects.push({ obj: s, t: 0, life: anim ? 0.9 : 0.6, kind: anim ? 'rise' : 'static', y: pos.y, of });
  }

  /// Hide one player's body (the one a spectator looks through).
  hidePlayer(id) {
    const p = this.players.get(id);
    if (p) p.group.visible = false;
  }

  /// One model per gun (and items), each with its own sight picture when
  /// aiming down sights.
  buildViewmodel() {
    const black = new THREE.MeshLambertMaterial({ color: 0x111316 });
    const glass = new THREE.MeshBasicMaterial({ color: 0x9fd0ff, transparent: true, opacity: 0.18, depthWrite: false });
    const red = new THREE.MeshBasicMaterial({ color: 0xff2a2a });
    const B = (w, h, d, mat, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      return m;
    };
    const Cyl = (r, len, mat, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 14), mat);
      m.rotation.x = Math.PI / 2;
      m.position.set(x, y, z);
      return m;
    };
    const ring = (r, tube, mat, y, z) => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 6, 24), mat);
      m.position.set(0, y, z);
      return m;
    };
    const models = {};
    // The guns are the cardboard rubber-band gun (cardboard.js), long or
    // short; each keeps its own sight on top of the tube.
    const aniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const muzzles = {};
    const gun = (kind, opts) => {
      const c = cardboardGun(opts, aniso);
      muzzles[kind] = c.muzzle;
      return c;
    };
    const kraftDark = new THREE.MeshLambertMaterial({ color: 0x9a7f57 });
    // AR: holographic sight (rectangular frame) on a cardboard block.
    {
      const { group: g, top } = gun('ar', { len: 0.74, r: 0.035, front: -0.6, con: 0.09, stock: 0.2, grip: 0.13, seed: 1 });
      g.add(B(0.04, 0.042 - top + 0.004, 0.06, kraftDark, 0, (0.042 + top - 0.004) / 2, -0.05));
      // Holo frame: two posts and a hood around a window.
      g.add(B(0.006, 0.05, 0.05, black, -0.026, 0.075, -0.05), B(0.006, 0.05, 0.05, black, 0.026, 0.075, -0.05));
      g.add(B(0.058, 0.006, 0.05, black, 0, 0.1, -0.05), B(0.058, 0.012, 0.07, black, 0, 0.048, -0.05));
      const pane = B(0.046, 0.04, 0.002, glass, 0, 0.075, -0.05);
      pane.renderOrder = DRAWN.before;
      g.add(pane);
      models.ar = { group: g, sight: 0.075, ads: 'holo' };
    }
    // SMG: short, ring sight and a front post.
    {
      const { group: g, top } = gun('smg', { len: 0.5, r: 0.032, front: -0.38, con: 0.06, stock: 0.16, grip: 0.12, seed: 2 });
      g.add(ring(0.018, 0.004, black, 0.075, -0.02), B(0.01, 0.057 - top + 0.003, 0.01, black, 0, (0.057 + top - 0.003) / 2, -0.02));
      g.add(B(0.008, 0.07 - top + 0.003, 0.008, black, 0, (0.07 + top - 0.003) / 2, -0.33));
      models.smg = { group: g, sight: 0.075, ads: 'ring' };
    }
    // SG: bead sight on the muzzle.
    {
      const { group: g, top, muzzle } = gun('sg', { len: 0.7, r: 0.034, front: -0.56, con: 0.08, stock: 0.19, grip: 0.13, seed: 3 });
      const bead = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffe9a0 }));
      bead.position.set(0, 0.048, muzzle + 0.03);
      g.add(bead, B(0.006, 0.048 - top, 0.006, black, 0, (0.048 + top) / 2, muzzle + 0.03));
      models.sg = { group: g, sight: 0.048, ads: 'bead' };
    }
    // SR: long, a big scope on two mounts.
    {
      const { group: g, top } = gun('sr', { len: 0.94, r: 0.034, front: -0.82, con: 0.07, stock: 0.18, grip: 0.13, seed: 4 });
      g.add(Cyl(0.03, 0.34, black, 0, 0.09, -0.02), Cyl(0.038, 0.06, black, 0, 0.09, -0.19), Cyl(0.036, 0.05, black, 0, 0.09, 0.15));
      const mount = 0.064 - top + 0.004;
      g.add(B(0.02, mount, 0.02, black, 0, top - 0.004 + mount / 2, -0.1), B(0.02, mount, 0.02, black, 0, top - 0.004 + mount / 2, 0.08));
      models.sr = { group: g, sight: 0.09, ads: 'scope' };
    }
    // Items.
    {
      const g = new THREE.Group();
      g.add(B(0.16, 0.11, 0.06, new THREE.MeshLambertMaterial({ color: 0xd83a3a })));
      g.add(B(0.07, 0.02, 0.062, new THREE.MeshBasicMaterial({ color: 0xffffff })), B(0.02, 0.07, 0.062, new THREE.MeshBasicMaterial({ color: 0xffffff })));
      models.medkit = { group: g, sight: 0, ads: null };
    }
    {
      const g = new THREE.Group();
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8), new THREE.MeshLambertMaterial({ color: 0x3a5a26 }));
      g.add(ball, B(0.02, 0.03, 0.02, black, 0, 0.05, 0), B(0.06, 0.008, 0.012, black, 0.025, 0.06, 0));
      models.grenade = { group: g, sight: 0, ads: null };
    }
    const vm = new THREE.Group();
    for (const m of Object.values(models)) {
      m.group.visible = false;
      vm.add(m.group);
    }
    const flash = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffd36b }));
    flash.visible = false;
    vm.add(flash);
    vm.scale.setScalar(0.6);
    this.flash = flash;
    this.muzzles = muzzles;
    this.models = models;
    this.viewmodel = vm;
    this.hands = new THREE.Group();
    this.hands.scale.setScalar(IN_HANDS);
    this.hands.add(vm);
    this.camera.add(this.hands);
    this.vmHip = new THREE.Vector3(0.16, -0.14, -0.34);
    this.vmTarget = new THREE.Vector3();
    void red;
  }

  /// Which model is in your hands ('ar', 'sr', 'medkit', ...).
  setHeld(kind) {
    if (this.held === kind) return;
    this.held = kind;
    for (const [k, m] of Object.entries(this.models)) m.group.visible = k === kind;
    const muzzle = this.muzzles[kind];
    this.flash.position.set(0, 0, muzzle != null ? muzzle - 0.04 : -0.5);
  }

  /// Where a gun's model reaches (in the units of the one in your hands):
  /// rear (z of the end of the stock), lie (how high it must be lifted to
  /// lie on its right side on the ground).
  worldGunInfo(kind) {
    this.gunInfo ||= {};
    if (!this.gunInfo[kind]) {
      const src = this.models[kind].group;
      const box = new THREE.Box3();
      const flat = mergeByMaterial(src);
      for (const m of flat.children) {
        shared(m.geometry);
        shared(m.material);
      }
      box.setFromObject(flat);
      // Lying on its right side: x goes down (y' = -x).
      this.gunInfo[kind] = { rear: box.max.z, lie: box.max.x, merged: flat, box };
    }
    return this.gunInfo[kind];
  }

  /// The cardboard guns of a kind in the world, as part of the crowd: as they
  /// are (`kind`), and for where there are very many of them and they look
  /// small (`kind` with a ~).
  armWith(kind) {
    if (this.crowd.kinds.has(kind)) return;
    const { merged, box } = this.worldGunInfo(kind);
    this.crowd.kind(kind, merged.children);
    this.crowd.kind(`${kind}~`, [coarse(merged, box.max.z - box.min.z)]);
  }

  /// A medkit or a grenade in a player's hands, as others see it.
  worldItem(kind) {
    const m = this.worldGunInfo(kind).merged.clone();
    m.scale.setScalar(WORLD_GUN.item);
    m.position.set(-0.14, 0, -0.06);
    return m;
  }

  /// Sight style of what is held while aiming (for the HUD reticle).
  adsStyle() {
    const m = this.models[this.held];
    return m ? m.ads : null;
  }

  ensurePlayer(id, name) {
    let p = this.players.get(id);
    if (p) {
      if (name && p.name !== name) p.name = name;
      return p;
    }
    // (Their body, their head and their gun: see muster. What is in `gun` is
    // the item they use.)
    const group = new THREE.Group();
    const gun = new THREE.Group();
    gun.position.set(0.25, 1.25, -0.35);
    group.add(gun);
    const label = makePlate();
    label.position.y = 2.15;
    group.add(label);
    this.seeThrough.add(label);
    this.scene.add(group);
    // long: how long the plain gun is.
    p = { group, gun, gunKey: null, long: 1, label, name: name || `#${id}`, marker: null, sneak: false };
    this.dress(id, p);
    this.players.set(id, p);
    return p;
  }

  /// A player's colour (the look's).
  dress(id, p) {
    const { player } = this.look;
    p.color = player != null ? new THREE.Color(player) : playerColor(id);
  }

  /// What players are made of, in this look.
  dressAll() {
    const { player, head } = this.look;
    this.crowd.kind('body', [{ geometry: new THREE.BoxGeometry(0.62, 1.45, 0.4), material: new THREE.MeshLambertMaterial() }], true);
    const round = head === 'box' ? new THREE.BoxGeometry(0.46, 0.46, 0.46) : new THREE.SphereGeometry(0.25, 12, 8);
    this.crowd.kind('head', [{ geometry: round, material: new THREE.MeshLambertMaterial({ color: player ?? 0xf0c9a0 }) }]);
    for (const [id, p] of this.players) this.dress(id, p);
  }

  /// Everybody in the picture of this camera takes their place in the crowd.
  muster(camera, eye) {
    const { crowd } = this;
    // (Only the labels are drawn now.)
    if (!camera.layers.isEnabled(0)) return;
    crowd.clear();
    const view = (this.view ||= { frustum: new THREE.Frustum(), m: new THREE.Matrix4(), ball: new THREE.Sphere(new THREE.Vector3(), 2.5) });
    view.frustum.setFromProjectionMatrix(view.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem);
    const guns = [];
    for (const p of this.players.values()) {
      if (!p.group.visible) continue;
      const { x, y, z } = p.group.position;
      view.ball.center.set(x, y + 1, z);
      if (!view.frustum.intersectsSphere(view.ball)) continue;
      const { 0: c, 8: s } = p.group.matrixWorld.elements;
      crowd.put('body', x, y + (p.sneak ? 0.5 : 0.725), z, c, s, 1, p.sneak ? 0.69 : 1, 1, p.color);
      crowd.put('head', x, y + (p.sneak ? 1.22 : 1.67), z, c, s, 1, 1, 1);
      if (p.item) continue;
      // The gun: to the right of them (gx), and in front (gz).
      const gx = p.gun.position.x;
      const gy = y + p.gun.position.y;
      const plain = p.gunKey === 'plain';
      const gz = p.gun.position.z + (plain ? 0 : this.stockAt(p.gunKey));
      const [ax, az] = [x + c * gx + s * gz, z - s * gx + c * gz];
      if (plain) crowd.put('plain', ax, gy, az, c, s, 1, 1, p.long);
      else guns.push({ kind: p.gunKey, x: ax, y: gy, z: az, c, s, on: null });
    }
    for (const g of this.pickups.values()) {
      const { gun } = g.userData;
      if (!gun) continue;
      view.ball.center.copy(g.position);
      if (view.frustum.intersectsSphere(view.ball)) guns.push({ kind: gun.kind, ...gun.at, on: gun.matrix });
    }
    const wide = 1 / camera.projectionMatrix.elements[5];
    const most = quality(this.s).guns;
    for (const g of guns) {
      const fine = guns.length <= most || Math.hypot(g.x - eye.x, g.y - eye.y, g.z - eye.z) * wide < SMALL;
      const kind = fine ? g.kind : `${g.kind}~`;
      if (g.on) crowd.lay(kind, g.on);
      else crowd.put(kind, g.x, g.y, g.z, g.c, g.s, WORLD_GUN.hands, 1, 1);
    }
    crowd.done();
  }

  /// How far in front of their hands a cardboard gun is, so that its stock is
  /// at the shoulder.
  stockAt(kind) {
    return 0.3 - this.worldGunInfo(kind).rear * WORLD_GUN.hands;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (p) {
      this.drop(p.group);
      this.players.delete(id);
    }
  }

  /// mark: null, 'seen' (in view) or 'spotted' (marked with *, shows through walls).
  /// mark: 'spotted' or 'seen' for a ▼ over them, `size` times as large.
  /// plate: how large their name and health are.
  setPlayer(id, st, name, mark = null, size = 1, plate = 1) {
    const p = this.ensurePlayer(id, name);
    drawPlate(p.label, p.name, st.hp, this.s.get('nameplates'), this.s.get('hpbars'), this.look.labels);
    const ls = (this.labelScale || 1) * plate;
    if (!p.label.userData.base) p.label.userData.base = p.label.scale.clone();
    p.label.scale.copy(p.label.userData.base).multiplyScalar(ls);
    if (mark && !p.marker) {
      p.marker = makeMarker();
      p.group.add(p.marker);
    }
    if (p.marker) p.marker.visible = !!mark && st.alive;
    if (mark) paintMarker(p.marker, this.look.marks[mark], size);
    // The item they are using, the cardboard gun of their kind (:set
    // cardboard), or a box as long as the gun.
    const item = st.tank == null && this.models[st.item] ? st.item : null;
    const key = item || (this.s.get('cardboard') && this.muzzles[st.gun] != null ? st.gun : 'plain');
    if (p.gunKey !== key) {
      p.gun.clear();
      if (item) p.gun.add(this.worldItem(item));
      else if (key !== 'plain') this.armWith(key);
      else if (!this.crowd.kinds.has(key)) this.crowd.kind(key, [{ geometry: new THREE.BoxGeometry(0.08, 0.1, 0.6), material: new THREE.MeshLambertMaterial({ color: 0x222222 }) }]);
      p.gunKey = key;
      p.item = !!item;
    }
    if (key === 'plain') p.long = ({ ar: 0.6, smg: 0.4, sg: 0.65, sr: 0.9 }[st.gun] || 0.5) / 0.6;
    // Inside a tank there is no body to see.
    p.group.visible = st.alive && st.tank == null;
    p.group.position.set(st.x, st.y, st.z);
    p.group.rotation.y = st.yaw;
    const sneak = st.sneak;
    p.sneak = sneak;
    p.gun.position.y = sneak ? 0.85 : 1.25;
    p.gun.position.x = st.ads ? 0.12 : 0.25;
    p.label.position.y = sneak ? 1.85 : 2.3;
    if (p.marker) p.marker.position.y = sneak ? 2.5 : 2.95;
  }

  /// What a thing on the ground is called: the same words are one picture.
  word(text) {
    let s = this.words.get(text);
    if (!s) {
      s = labelSprite(text, this.look.labels, { scale: 0.9 });
      shared(s.material);
      this.words.set(text, s);
    }
    return s.clone();
  }

  setPickups(list) {
    this.lying = list;
    const seen = new Set();
    const cardboard = !!this.s.get('cardboard');
    for (const pk of list) {
      seen.add(pk.id);
      const had = this.pickups.get(pk.id);
      // Kept, unless :set cardboard changed what a gun on the ground is.
      if (had && (had.userData.cardboard === cardboard || this.muzzles[pk.kind] == null)) continue;
      if (had) this.drop(had);
      const [col, text] = PICKUP_STYLE[pk.kind] || [0xffffff, '?'];
      const g = new THREE.Group();
      g.userData.cardboard = cardboard;
      let gun = null;
      if (cardboard && this.muzzles[pk.kind] != null) {
        // The cardboard gun lying on its right side (the words up), turned
        // its own way. (Drawn with the crowd: see muster.)
        this.armWith(pk.kind);
        gun = new THREE.Object3D();
        gun.rotation.set(0, 0, -Math.PI / 2);
        gun.position.y = this.worldGunInfo(pk.kind).lie * WORLD_GUN.ground;
        gun.scale.setScalar(WORLD_GUN.ground);
        const turn = new THREE.Group();
        turn.rotation.y = (pk.id * 2.399963) % (Math.PI * 2);
        turn.add(gun);
        g.add(turn);
      } else {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.35, 0.5), new THREE.MeshLambertMaterial({ color: col }));
        m.position.y = 0.25;
        g.add(m);
      }
      const label = this.word(text);
      label.position.y = 0.85;
      g.add(label);
      this.seeThrough.add(label);
      g.position.set(pk.x, this.ground ? this.ground.height(pk.x, pk.z) : 0, pk.z);
      this.scene.add(g);
      // (It lies still: there may be hundreds, and where each part of them is
      // need not be worked out again for every picture.)
      g.updateMatrixWorld(true);
      g.updateMatrixWorld = () => {};
      if (gun) {
        const { x, y, z } = new THREE.Vector3().setFromMatrixPosition(gun.matrixWorld);
        g.userData.gun = { kind: pk.kind, at: { x, y, z }, matrix: gun.matrixWorld };
      }
      this.pickups.set(pk.id, g);
    }
    for (const [id, g] of this.pickups) {
      if (!seen.has(id)) {
        this.drop(g);
        this.pickups.delete(id);
      }
    }
  }

  setGrenades(list) {
    const seen = new Set();
    for (const g of list) {
      seen.add(g.id);
      let m = this.grenades.get(g.id);
      if (!m) {
        m = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), new THREE.MeshLambertMaterial({ color: 0x2d4a1e }));
        this.scene.add(m);
        this.grenades.set(g.id, m);
      }
      m.position.set(g.x, g.y, g.z);
    }
    for (const [id, m] of this.grenades) {
      if (!seen.has(id)) {
        this.drop(m);
        this.grenades.delete(id);
      }
    }
  }

  /// A bullet: with `vel`, a short streak flying the same falling arc as
  /// on the server (x = x0 + v·t + ½·g·t²) until it reaches `to`; without it
  /// (an older server), a straight flash.
  tracer(from, to, mine, vel, gravity = 9.81) {
    const speedXZ = vel ? Math.hypot(vel.x, vel.z) : 0;
    if (!vel || Math.hypot(vel.x, vel.y, vel.z) < 1) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(from.x, from.y - (mine ? 0.15 : 0), from.z),
        new THREE.Vector3(to.x, to.y, to.z),
      ]);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: this.look.tracer, transparent: true, opacity: 0.85 }));
      this.scene.add(line);
      this.effects.push({ obj: line, t: 0, life: 0.06, kind: 'tracer' });
      return;
    }
    const flight =
      speedXZ > 1
        ? Math.hypot(to.x - from.x, to.z - from.z) / speedXZ
        : Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / Math.hypot(vel.x, vel.y, vel.z);
    // Start at the muzzle for your own shots (a little below the eye).
    const start = { x: from.x, y: from.y - (mine ? 0.12 : 0), z: from.z };
    this.effects.push({ obj: null, t: 0, life: Math.max(0.03, flight), kind: 'bullet', from: start, vel, g: gravity });
  }

  explosion(pos) {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 10),
      new THREE.MeshBasicMaterial({ color: this.look.explosion, transparent: true, opacity: 0.8, depthWrite: false }),
    );
    m.position.set(pos.x, pos.y + 0.5, pos.z);
    this.seeThrough.add(m);
    const anim = this.s.get('uianim');
    m.scale.setScalar(anim ? 0.5 : 4);
    this.scene.add(m);
    this.effects.push({ obj: m, t: 0, life: anim ? 0.45 : 0.25, kind: anim ? 'boom' : 'static' });
  }

  muzzle() {
    this.flash.visible = true;
    this.flashTime = 0.04;
  }

  updateEffects(dt) {
    if (this.flashTime > 0) {
      this.flashTime -= dt;
      if (this.flashTime <= 0) this.flash.visible = false;
    }
    for (const e of this.effects) {
      e.t += dt;
      if (e.kind === 'shell') {
        const tt = Math.min(e.t, e.life);
        e.obj.position.set(e.from.x + e.vel.x * tt, e.from.y + e.vel.y * tt - 0.5 * e.g * tt * tt, e.from.z + e.vel.z * tt);
      }
      if (e.kind === 'rise') {
        e.obj.position.y = e.y + e.t * 1.2;
        e.obj.material.opacity = 1 - (e.t / e.life) ** 2;
      }
      if (e.kind === 'boom') {
        const k = e.t / e.life;
        e.obj.scale.setScalar(0.5 + 6 * k);
        e.obj.material.opacity = 0.8 * (1 - k);
      }
    }
    this.effects = this.effects.filter((e) => {
      if (e.t >= e.life) {
        if (e.obj) this.drop(e.obj);
        return false;
      }
      return true;
    });
    this.streaks.show(this.effects.filter((e) => e.kind === 'bullet'), this.look.tracer);
  }

  /// cam: {x,y,z,yaw,pitch,fov}, vm: {ads 0..1, hide, bob, kick}
  /// insets (optional): small views drawn over the first —
  /// {cam, rect: {x, y, w, h} in CSS pixels from the top left, hide: the id
  /// of the player whose eyes it looks through}.
  render(cam, vm, insets = []) {
    if (this.unsized) this.resize();
    this.stale = false;
    // The fog starts farther away the higher the camera (the sky view).
    const lift = Math.max(0, cam.lift || 0);
    this.scene.fog.near = 70 + lift;
    this.scene.fog.far = 230 + lift * 1.6;
    this.camera.position.set(cam.x, cam.y, cam.z);
    this.camera.rotation.set(cam.pitch, cam.yaw, 0);
    // (Wider than a flat camera can go, it only carries the gun in your
    // hands and gives the direction; renderFisheye draws the view.)
    const flat = Math.min(cam.fov, PERSPECTIVE_MAX);
    const near = vm.hide ? NEAR : NEAR * IN_HANDS;
    if (Math.abs(this.camera.fov - flat) > 1e-3 || this.camera.near !== near) {
      this.camera.fov = flat;
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
    this.viewmodel.visible = !vm.hide;
    this.poseViewmodel(vm, this.camera.aspect);
    const wide = isFisheye(cam.fov);
    const { camera, scene, renderer: r } = this;
    if (this.post) {
      // Labels over the finished picture need a flat view to be drawn in.
      const crisp = this.post.crisp && !wide;
      showLabels(camera, !crisp);
      const view = this.post.frame('main', null, false, (v) => {
        if (wide) return this.renderFisheye(cam, v);
        camera.setViewOffset(v.w, v.h, v.x, v.y, v.width, v.height);
        r.render(scene, camera);
        camera.clearViewOffset();
        return undefined;
      });
      if (crisp) this.renderLabels(view);
    } else {
      showLabels(camera, true);
      if (wide) this.renderFisheye(cam);
      else r.render(scene, camera);
    }
    for (const inset of insets) this.renderInset(inset);
  }

  /// Only the labels, over a processed picture (`view`: what Post.frame
  /// returned), hidden where the world is in front of them.
  renderLabels(view) {
    const { camera, scene, renderer: r } = this;
    const w = view.nx * view.w;
    const h = view.ny * view.h;
    behind.depth.value = view.small.depthTexture;
    behind.box.value.set(1 / w, 1 / h, view.ox / w, view.oy / h);
    behind.on.value = 1;
    const background = scene.background;
    scene.background = null;
    r.autoClear = false;
    r.clearDepth();
    camera.layers.set(LABEL_LAYER);
    r.render(scene, camera);
    r.autoClear = true;
    scene.background = background;
    behind.on.value = 0;
  }

  /// Where the gun in the hands sits: at the hip, or (ads 1) with its
  /// sight on the middle of the view; bob and kick move it.
  /// `aspect`: of the picture. An item is held out to the right; on an upright
  /// screen, where that is outside, in front.
  poseViewmodel(vm, aspect) {
    const m = this.models[this.held];
    // Aiming: the sight's centre sits exactly on the screen centre.
    const sight = m ? m.sight * this.viewmodel.scale.y : 0;
    const ads = m && m.ads ? vm.ads || 0 : 0;
    this.vmTarget.set(0, -sight, m && m.ads === 'scope' ? -0.22 : -0.32);
    this.viewmodel.position.lerpVectors(this.vmHip, this.vmTarget, ads);
    if (m && !m.ads && aspect < 1) this.viewmodel.position.x = -0.035;
    this.viewmodel.position.y += vm.bob || 0;
    this.viewmodel.position.z += vm.kick || 0;
    this.viewmodel.rotation.z = (1 - ads) * 0.04;
  }

  /// A view wider than a flat camera can show (lens.js): the six directions
  /// around the eye go into a cube, and a pass over the screen looks each
  /// pixel's direction up in it. (The faces the screen cannot reach are
  /// skipped: looking ahead at a little over 120°, the one behind you.)
  /// `view`: the part of the screen asked for, when it is not drawn on the
  /// canvas itself (see Post.frame).
  renderFisheye(cam, view = null) {
    const r = this.renderer;
    const buf = r.getDrawingBufferSize(this.fishBuf || (this.fishBuf = new THREE.Vector2()));
    const s = lensStrength(cam.fov);
    const scale = lensScale(cam.fov);
    // A face has 1.5 times as many pixels per degree in its middle as the
    // middle of the screen (the faces have no antialiasing of their own).
    const want = (buf.y / 2) * (s / scale) * 2 * 1.5;
    const size = Math.max(128, Math.min(r.capabilities.maxCubemapSize || 2048, 2048, Math.ceil(want / 64) * 64));
    if (!this.fish || this.fish.size !== size) this.buildFisheye(size);
    const f = this.fish;
    const cube = f.cubeCamera;
    if (cube.coordinateSystem !== r.coordinateSystem) {
      cube.coordinateSystem = r.coordinateSystem;
      cube.updateCoordinateSystem();
    }
    cube.position.set(cam.x, cam.y, cam.z);
    cube.updateMatrixWorld();
    this.camera.updateMatrixWorld();
    // The faces in view: those that come within the widest angle on screen
    // of where you look (a face reaches 54.7° from its axis, at its corners).
    const reach = maxAngle(cam.fov, buf.x / Math.max(1, buf.y)) + 0.96 + 0.05;
    const look = this.fishLook || (this.fishLook = new THREE.Vector3());
    this.camera.getWorldDirection(look);
    const axes = FACE_AXES;
    const prevTarget = r.getRenderTarget();
    for (let i = 0; i < 6; i++) {
      const a = axes[i];
      const dot = look.x * a[0] + look.y * a[1] + look.z * a[2];
      if (Math.acos(Math.max(-1, Math.min(1, dot))) > reach) continue;
      r.setRenderTarget(f.target, i);
      r.render(this.scene, cube.children[i]);
    }
    r.setRenderTarget(prevTarget);
    const u = f.quad.material.uniforms;
    u.aspect.value = buf.x / Math.max(1, buf.y);
    u.reach.value.set(view ? view.width / view.w : 1, view ? view.height / view.h : 1);
    u.scale.value = scale;
    u.invS.value = 1 / s;
    u.rot.value.setFromMatrix4(this.camera.matrixWorld);
    r.render(f.scene, f.camera);
  }

  buildFisheye(size) {
    if (this.fish) {
      this.fish.target.dispose();
      this.fish.target = null;
    }
    const target = new THREE.WebGLCubeRenderTarget(size, {
      colorSpace: THREE.SRGBColorSpace,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    if (this.fish) {
      this.fish.size = size;
      this.fish.target = target;
      this.fish.cubeCamera.renderTarget = target;
      this.fish.quad.material.uniforms.cube.value = target.texture;
      return;
    }
    const cubeCamera = new THREE.CubeCamera(NEAR * IN_HANDS, this.camera.far, target);
    // (Its six cameras share its layers.)
    showLabels(cubeCamera, true);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        cube: { value: target.texture },
        aspect: { value: 1 },
        reach: { value: new THREE.Vector2(1, 1) },
        scale: { value: 1 },
        invS: { value: 1 },
        rot: { value: new THREE.Matrix3() },
        outside: { value: new THREE.Color(0x101010) },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: `
        uniform samplerCube cube;
        uniform float aspect;
        uniform vec2 reach;
        uniform float scale;
        uniform float invS;
        uniform mat3 rot;
        uniform vec3 outside;
        varying vec2 vUv;
        void main() {
          vec2 p = (vUv * 2.0 - 1.0) * reach * vec2(aspect, 1.0);
          float rho = length(p);
          float th = atan(rho * scale) * invS;
          if (th > 3.14159265) {
            gl_FragColor = vec4(outside, 1.0);
          } else {
            vec2 d = rho > 1e-6 ? p / rho : vec2(0.0);
            vec3 v = vec3(d * sin(th), -cos(th));
            gl_FragColor = vec4(textureCube(cube, rot * v).rgb, 1.0);
          }
          #include <colorspace_fragment>
        }`,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.add(quad);
    this.fish = { size, target, cubeCamera, quad, scene, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
  }

  /// `vm` (optional): the gun in that player's hands, as in render() —
  /// {held: 'ar' | ..., ads, kick, flash: the muzzle flash shows, hide}.
  renderInset({ cam, rect, hide, vm = null }) {
    const r = this.renderer;
    const c = this.insetCamera;
    c.position.set(cam.x, cam.y, cam.z);
    c.rotation.set(cam.pitch, cam.yaw, 0);
    // The small view stays a flat camera (a fisheye there would be unreadable).
    const pose = vm && !vm.hide && vm.held;
    c.fov = Math.min(cam.fov, PERSPECTIVE_MAX);
    c.near = pose ? NEAR * IN_HANDS : NEAR;
    c.aspect = rect.w / rect.h;
    c.updateProjectionMatrix();
    const body = hide != null ? this.players.get(hide) : null;
    const shown = body && body.group.visible;
    if (body) body.group.visible = false;
    // (And the numbers of the hits on them, right before their eyes.)
    const numbers = hide != null ? this.effects.filter((e) => e.of === hide) : [];
    for (const e of numbers) e.obj.visible = false;
    const shownVm = this.viewmodel.visible;
    const held = this.held;
    const flash = this.flash.visible;
    if (pose) {
      // The gun goes to this camera for the one view, then back.
      c.add(this.hands);
      c.updateMatrixWorld();
      this.setHeld(vm.held);
      this.poseViewmodel(vm, c.aspect);
      this.flash.visible = !!vm.flash && this.muzzles[vm.held] != null;
    }
    this.viewmodel.visible = !!pose;
    const size = r.getSize(this.insetSize || (this.insetSize = new THREE.Vector2()));
    // (From the bottom up, as the graphics card counts.)
    const { x, w, h } = rect;
    const y = size.y - rect.y - h;
    showLabels(c, !(this.post && this.post.crisp));
    if (this.post) {
      this.post.frame('inset', { x, y, w, h }, true, (v) => {
        c.setViewOffset(v.w, v.h, v.x, v.y, v.width, v.height);
        r.render(this.scene, c);
        c.clearViewOffset();
      });
    } else {
      r.setScissorTest(true);
      r.setViewport(x, y, w, h);
      r.setScissor(x, y, w, h);
      r.render(this.scene, c);
      r.setScissorTest(false);
      r.setViewport(0, 0, size.x, size.y);
    }
    if (body) body.group.visible = shown;
    for (const e of numbers) e.obj.visible = true;
    if (pose) {
      this.camera.add(this.hands);
      this.setHeld(held);
      this.flash.visible = flash;
    }
    this.viewmodel.visible = shownVm;
  }
}
