// The automatic camera for watching ("the director"): a third-person,
// broadcast-style view. It picks whoever is in the thick of it, frames them
// with one of a few shots (circling from above, over the shoulder, a duel
// with the enemy in the distance, a high crane), and flies smoothly to the
// next player when the action moves.
//
// Pure: positions in, a camera pose out (no DOM, no three.js).

import { rayBox } from './world.js';

/// The shots, and the field of view each uses (degrees); `tall`: on an upright
/// screen, where two of them need more of it.
export const SHOTS = {
  orbit: { fov: 62, tall: 62 },
  chase: { fov: 72, tall: 72 },
  duel: { fov: 56, tall: 70 },
  crane: { fov: 66, tall: 74 },
};

/// How long one shot is held before the director looks for the next (s).
const HOLD = [7, 12];
/// The least time on a subject before hotter action elsewhere may cut in (s),
/// and how much hotter it must be. (The way there is time without a player to
/// see: not for every fight on a crowded field.)
const MIN_HOLD = 5;
const HOTTER = 5;
/// Somebody else this near (m) makes a player worth a look, and the squares
/// they are looked up in.
export const NEAR = 70;
const SQUARE = 8;
export const FEW = 200;
/// After the subject falls, stay on the scene this long (s).
const LINGER = 1.2;
/// An enemy this close makes a pair worth framing together (m); one they
/// are trading fire with (for so long, s), from farther still.
const RIVAL_RANGE = 120;
const FOE_RANGE = 260;
const FIGHT = 6;
/// The shots that show both sides of a fight.
const BOTH = new Set(['duel', 'crane']);
/// When something is in the way: swing around the player by these angles
/// (radians), and come in by these factors. In a house (under a roof) that
/// does not help: go in, `close` to them (m). `cost`: what each gives away of
/// the shot; the least comes first.
const SWING = [0, 0.6, -0.6, 1.2, -1.2, 2.1, -2.1, Math.PI];
const PULL = [1, 0.7, 0.45];
const CLOSE = [3.6, 2.2];
const INDOORS = 2.1; // how high the camera is there (m)
/// Or from higher up and farther back, which keeps an enemy in the picture.
const LIFT = [
  [1.25, 1.6],
  [1.5, 2.3],
];
const WAYS = [
  { swing: 0, pull: 1, lift: 1, cost: 0 },
  ...LIFT.flatMap(([pull, lift], j) => [0, 0.25, -0.25].map((swing, i) => ({ swing, pull, lift, cost: 0.03 + 0.02 * i + 0.04 * j }))),
  ...PULL.flatMap((pull, j) => SWING.map((swing, i) => ({ swing, pull, lift: 1, cost: 0.02 * i + 0.05 * j }))),
  ...CLOSE.flatMap((close, j) => SWING.map((swing, i) => ({ swing, close, cost: 0.3 + 0.02 * i + 0.05 * j }))),
];
/// How often to look for a better place (s), and how much better it must be
/// to go there (of the picture).
const LOOK_AGAIN = 0.2;
const BETTER = 0.12;
/// The player is kept this far inside the picture (of the way to its edge).
const INSIDE = 0.6;
/// How much room their body takes around the chest (m): to each side, up, down.
const BODY = { side: 0.45, up: 0.75, down: 1.25 };
/// The fastest it goes around the player to a better place, and the fastest
/// it turns (radians/s).
const ROUND = 4;
const PAN = 4;
/// How fast it turns to the next one, on average (radians/s).
const TURN = 2.2;
/// An enemy once shown with them stays so for this long (s), alive.
const STAY = 3;
/// How far things are looked for around a place (m).
const REACH = 12;
/// A tree's crown is a cone this high (render.js: buildMap).
const CROWN = 5;
/// Heat (recent shooting, hits, kills) halves every this many seconds.
const HEAT_HALF = 4;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (k) => k * k * (3 - 2 * k);
const wrap = (a) => {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
};

/// What stands on the field, by squares of it: what is near a place is asked
/// for many times a second.
class Things {
  constructor(world) {
    this.size = 16;
    this.squares = new Map();
    const put = (thing, x0, x1, z0, z1) => {
      for (let i = Math.floor(x0 / this.size); i <= Math.floor(x1 / this.size); i++) {
        for (let j = Math.floor(z0 / this.size); j <= Math.floor(z1 / this.size); j++) {
          const key = `${i},${j}`;
          if (!this.squares.has(key)) this.squares.set(key, []);
          this.squares.get(key).push(thing);
        }
      }
    };
    for (const s of world.solids) put({ lo: s.min, hi: s.max }, s.min.x, s.max.x, s.min.z, s.max.z);
    for (const [x, z, r, base] of (world.map && world.map.trees) || []) {
      put({ x, z, r, base, lo: { x: x - r, y: base, z: z - r }, hi: { x: x + r, y: base + CROWN, z: z + r } }, x - r, x + r, z - r, z + r);
    }
  }

  /// Those within `r` of `p`.
  near(p, r) {
    const out = new Set();
    for (let i = Math.floor((p.x - r) / this.size); i <= Math.floor((p.x + r) / this.size); i++) {
      for (let j = Math.floor((p.z - r) / this.size); j <= Math.floor((p.z + r) / this.size); j++) {
        for (const t of this.squares.get(`${i},${j}`) || []) {
          if (t.lo.x < p.x + r && t.hi.x > p.x - r && t.lo.z < p.z + r && t.hi.z > p.z - r) out.add(t);
        }
      }
    }
    return [...out];
  }
}

/// Whether a ray (from `o` along the unit `d`) meets one of `things` before
/// `max` metres.
function meets(things, o, d, max) {
  for (const t of things) {
    const at = rayBox(o, d, t.lo, t.hi, max);
    if (at !== null && (t.r === undefined || meetsCrown(t, o, d, at, max))) return true;
  }
  return false;
}

/// The same for a crown (a cone), from where the ray comes to its box.
function meetsCrown(t, o, d, from, max) {
  for (let k = from; k <= max; k += 0.4) {
    const y = o.y + d.y * k - t.base;
    const out = Math.hypot(o.x + d.x * k - t.x, o.z + d.z * k - t.z);
    if (y >= 0 && y <= CROWN && out <= t.r * (1 - y / CROWN)) return true;
    if (out > t.r * 1.5 && k > from + t.r * 3) return false;
  }
  return false;
}

/// The way from `a` to `b`: { yaw, pitch, dist }, and back.
function wayTo(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const flat = Math.hypot(dx, dz);
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, flat), dist: Math.hypot(flat, dy) };
}
function along(a, { yaw, pitch, dist }) {
  const c = Math.cos(pitch) * dist;
  return { x: a.x - Math.sin(yaw) * c, y: a.y + Math.sin(pitch) * dist, z: a.z - Math.cos(yaw) * c };
}

export class Director {
  /// world: a World (world.js), rand: () => [0, 1).
  constructor(world, rand = Math.random) {
    this.world = world;
    this.things = new Things(world);
    this.aspect = 16 / 9; // the picture's width to its height (see update)
    // Where in it there is nothing over them (from −1 to 1 across and down):
    // for the subject, and for the enemy farther off.
    this.free = { left: -1, right: 1, top: -1, bottom: 1 };
    this.beyond = { left: -1, right: 1, top: -1, bottom: 1 };
    this.rand = rand;
    this.kept = null; // the one player to stay with, if any (see keep)
    this.waits = false;
    this.reset();
  }

  reset() {
    this.heat = new Map();
    this.foes = new Map(); // id -> { id, t }: whom they last traded fire with
    this.subject = null;
    this.gone = false; // whether they have fallen (or left)
    this.rival = null;
    this.rivalAt = -Infinity; // since when it is that one
    this.rivalFights = false; // whether they have traded fire
    this.shot = 'orbit';
    this.since = 0; // when this subject got the camera
    this.cutAt = 0; // when to look for the next shot
    this.pending = null; // { id, at }: a cut waiting for its moment
    this.pos = null; // the camera, and the point it looks at
    this.look = null;
    this.turned = null; // which way it looked the frame before
    this.fov = SHOTS.orbit.fov;
    this.fly = null; // { from, lookFrom, fovFrom, t, dur, arc }
    this.angle = 0;
    this.spin = 0.3;
    this.side = 1;
    this.heading = 0;
    this.want = null; // where the shot wants the camera (kept to linger on)
    this.way = WAYS[0]; // where the camera is around the player
    this.lookedAt = -1; // when it last looked for a better place
    this.at = null; // the player as the camera follows them (smoothed)
    this.fighting = false; // whether they are trading fire now
    this.still = false; // nothing moves (a replay stands): do not go round
    this.t = 0;
  }

  /// The time is another now (a replay went somewhere else): the same player,
  /// from where they are then, and whom they are up against.
  jump() {
    const { subject } = this;
    const since = this.t;
    this.reset();
    Object.assign(this, { subject, since, t: since, cutAt: since + 7, shot: 'duel' });
  }

  bump(id, v) {
    this.heat.set(id, Math.min(12, (this.heat.get(id) || 0) + v));
  }

  /// Things that happened: ('shot', id), ('hit', attacker, victim),
  /// ('kill', killer, victim).
  note(kind, a, b) {
    if (kind === 'shot') this.bump(a, 0.6);
    else if (kind === 'hit') {
      if (a === b) return;
      this.bump(a, 2.5);
      this.bump(b, 2);
      this.foes.set(a, { id: b, t: this.t });
      this.foes.set(b, { id: a, t: this.t });
    } else if (kind === 'kill') {
      if (a !== b) this.bump(a, 5);
      this.heat.delete(b);
      // The one we watched fell: after a moment, go to whoever got them.
      if (b === this.subject) this.pending = { id: a !== b ? a : null, at: this.t + LINGER };
    }
  }

  /// Begin from this camera pose (the view on screen), so the first shot
  /// is flown to rather than cut to.
  start(cam) {
    this.pos = { x: cam.x, y: cam.y, z: cam.z };
    const c = Math.cos(cam.pitch);
    this.look = { x: cam.x - Math.sin(cam.yaw) * c * 10, y: cam.y + Math.sin(cam.pitch) * 10, z: cam.z - Math.cos(cam.yaw) * c * 10 };
    this.turned = { yaw: cam.yaw, pitch: cam.pitch };
    this.fov = cam.fov;
  }

  /// Cut to this player now (n / N, :follow).
  force(id) {
    this.pending = { id, at: this.t, forced: true };
  }

  /// Stay with this player whatever happens elsewhere (:follow), or with
  /// nobody in particular (null). waits: who falls is back in a moment, and
  /// the camera waits for them; else it shows others until they are.
  keep(id, waits = true) {
    this.kept = id;
    this.waits = waits;
  }

  /// How far it is from `p` to the next one, or NEAR when nobody is as near as
  /// that. (Everybody is asked for it in every picture, so they are looked up
  /// by where they stand: in squares, from theirs outwards.)
  gap(p, players) {
    let best = NEAR;
    const to = (q) => {
      if (q.id !== p.id) best = Math.min(best, Math.hypot(q.x - p.x, q.z - p.z));
    };
    // (Few of them are looked at sooner than the squares.)
    if (players.length < FEW) {
      players.forEach(to);
      return best;
    }
    const key = (x, z) => (x + 4096) * 8192 + z;
    const at = (v) => Math.floor(v / SQUARE);
    if (!this.squares) {
      this.squares = new Map();
      for (const q of players) {
        const k = key(at(q.x), at(q.z));
        const there = this.squares.get(k);
        if (there) there.push(q);
        else this.squares.set(k, [q]);
      }
    }
    const [cx, cz] = [at(p.x), at(p.z)];
    // (Whoever is outside of the squares looked at is farther than r of them.)
    for (let r = 0; (r - 1) * SQUARE < best; r++) {
      for (let x = cx - r; x <= cx + r; x++) {
        const edge = Math.abs(x - cx) === r;
        for (let z = cz - r; z <= cz + r; z += edge || !r ? 1 : 2 * r) {
          const there = this.squares.get(key(x, z));
          if (there) there.forEach(to);
        }
      }
    }
    return best;
  }

  /// How much is going on around a player.
  score(p, players) {
    let s = this.heat.get(p.id) || 0;
    s += (1 - this.gap(p, players) / NEAR) * 2.5;
    if (p.ads) s += 0.6;
    if (p.mv) s += 0.2;
    return s;
  }

  /// Whom `p` is trading fire with, or null.
  foeOf(p, players) {
    const foe = this.foes.get(p.id);
    if (!foe || this.t - foe.t >= FIGHT) return null;
    const q = players.find((x) => x.id === foe.id);
    return q && Math.hypot(q.x - p.x, q.z - p.z) < FOE_RANGE ? q : null;
  }

  /// The enemy to frame with the subject: whom they are trading fire with,
  /// else the nearest one.
  pickRival(p, players) {
    const foe = this.foeOf(p, players);
    // (Not from one to the next with every shot; but someone who only stands
    // near gives way to whom they fight.)
    const now = p.id === this.subject && this.t - this.rivalAt < STAY ? players.find((q) => q.id === this.rival) : null;
    if (now && (this.rivalFights || !foe) && Math.hypot(now.x - p.x, now.z - p.z) < FOE_RANGE) return now;
    if (foe) return foe;
    // Of the nearest few, one they could shoot at.
    const near = players
      .filter((q) => q.id !== p.id)
      .map((q) => ({ q, d: Math.hypot(q.x - p.x, q.z - p.z) }))
      .filter((n) => n.d < RIVAL_RANGE)
      .sort((a, b) => a.d - b.d)
      .slice(0, 5);
    const eye = (q) => ({ x: q.x, y: q.y + (q.sneak ? 1.2 : 1.6), z: q.z });
    const open = near.find(({ q }) => this.world.lineOfSight(eye(p), eye(q)));
    return open ? open.q : near.length ? near[0].q : null;
  }

  pickSubject(players, avoid) {
    let best = null;
    for (const p of players) {
      // A little noise, and a turn for someone else, keep the picture varied.
      // (Rather someone near: the way there is short.)
      const far = this.pos ? Math.min(4, Math.hypot(p.x - this.pos.x, p.z - this.pos.z) / 40) : 0;
      const s = this.score(p, players) + this.rand() * 0.8 - (p.id === avoid ? 1.5 : 0) - far;
      if (!best || s > best.s) best = { p, s };
    }
    return best ? best.p : null;
  }

  pickShot(hasRival, fighting = false) {
    const pool = fighting ? ['duel', 'duel', 'duel', 'crane'] : hasRival ? ['duel', 'duel', 'orbit', 'chase', 'crane'] : ['orbit', 'orbit', 'chase', 'crane'];
    const other = pool.filter((s) => s !== this.shot);
    const from = other.length ? other : pool;
    return from[Math.floor(this.rand() * from.length) % from.length];
  }

  /// Give `p` the camera with a new shot. `quick`: fly there in less time.
  cut(p, players, quick = false) {
    const changed = p.id !== this.subject;
    this.subject = p.id;
    this.gone = false;
    if (changed) {
      this.since = this.t;
      // (Whom the one before was up against is not theirs.)
      this.rival = null;
      this.rivalAt = -Infinity;
      this.rivalFights = false;
    }
    const rival = this.pickRival(p, players);
    // (Where nothing moves, the picture is of both of them.)
    this.shot = this.still && rival ? 'duel' : this.pickShot(!!rival, !!this.foeOf(p, players));
    this.cutAt = this.t + HOLD[0] + this.rand() * (HOLD[1] - HOLD[0]);
    this.pending = null;
    this.spin = (this.rand() < 0.5 ? -1 : 1) * (this.shot === 'crane' ? 0.12 : 0.3);
    this.side = this.rand() < 0.5 ? -1 : 1;
    this.heading = p.yaw;
    this.way = WAYS[0];
    this.lookedAt = -1;
    if (this.pos) {
      // Start circling from the side the camera is already on.
      this.angle = Math.atan2(this.pos.x - p.x, this.pos.z - p.z);
      this.fly = { from: { ...this.pos }, view: wayTo(this.pos, this.look), fovFrom: this.fov, t: 0, dur: 0, arc: 0, turn: null, lift: 0, quick };
    } else this.angle = p.yaw + 0.6;
  }

  /// What is wrong with a place for the camera, looking from there at `look`:
  /// how much of the picture is taken up by something right in front of it,
  /// from 0 to 1, and more when `p`, or `rival` when they are to be shown as
  /// well, cannot be seen. (null: under the ground.)
  fault(pos, look, p, fov, rival = null) {
    if (pos.y < this.world.height(pos.x, pos.z) + 0.8) return null;
    const up = p.sneak ? 1.3 : 1.75;
    const dist = Math.hypot(p.x - pos.x, p.y + up - pos.y, p.z - pos.z);
    const things = this.things.near({ x: (p.x + pos.x) / 2, z: (p.z + pos.z) / 2 }, REACH + dist / 2);
    let bad = 0;
    // Head and chest.
    for (const [y, cost] of [[up, 0.7], [up - 0.6, 0.3]]) {
      const w = wayTo(pos, { x: p.x, y: p.y + y, z: p.z });
      const d = along({ x: 0, y: 0, z: 0 }, { ...w, dist: 1 });
      if (meets(things, pos, d, w.dist - 0.05) || this.world.rayTerrain(pos, d, w.dist - 0.05) !== null) bad += cost;
    }
    // The picture, in 5 × 5 places.
    const { yaw, pitch } = wayTo(pos, look);
    const v = Math.tan((fov * Math.PI) / 360);
    const h = v * this.aspect;
    const [sy, cy, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
    if (rival) {
      const w = wayTo(pos, { x: rival.x, y: rival.y + (rival.sneak ? 1.2 : 1.6), z: rival.z });
      const d = along({ x: 0, y: 0, z: 0 }, { ...w, dist: 1 });
      // Where they are in the picture, from −1 to 1 across and down.
      const x = -Math.tan(clamp(wrap(w.yaw - yaw), -1.5, 1.5)) / h;
      const y = -Math.tan(clamp(w.pitch - pitch, -1.5, 1.5)) / v;
      const within = (r) => x > r.left && x < r.right && y > r.top && y < r.bottom;
      if (Math.abs(x) > 1 || Math.abs(y) > 1) bad += 0.5;
      else if (!within(this.beyond) && !within(this.free)) bad += 0.3;
      else if (this.hidden(pos, d, w.dist)) bad += 0.35;
    }
    const max = Math.min(REACH, dist * 0.75);
    let filled = 0;
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        const a = (i / 2.5) * h;
        const b = (j / 2.5) * v;
        const len = Math.hypot(1, a, b);
        const d = { x: (-sy * cp + cy * a + sy * sp * b) / len, y: (sp + cp * b) / len, z: (-cy * cp - sy * a + cy * sp * b) / len };
        if (meets(things, pos, d, max)) filled++;
      }
    }
    return bad + filled / 25;
  }

  /// Whether something stands between `pos` and what is `dist` metres off
  /// along `d`, however far that is.
  hidden(pos, d, dist) {
    if (this.world.rayTerrain(pos, d, dist - 0.05) !== null) return true;
    // (Square by square: only what is along the way is looked at.)
    for (let k = 0; k < dist; k += 16) {
      const o = { x: pos.x + d.x * k, y: pos.y + d.y * k, z: pos.z + d.z * k };
      const mid = { x: o.x + d.x * 8, z: o.z + d.z * 8 };
      if (meets(this.things.near(mid, 9), o, d, Math.min(16, dist - k) - 0.05)) return true;
    }
    return false;
  }

  /// The point to look at from `pos` instead of `look`, so that the player
  /// (their chest) stays well inside the picture, and their body in the part
  /// of it that is free (this.free).
  /// `other`: someone else to have in it, if there is a way to have both.
  keepIn(pos, look, chest, fov, inside = INSIDE, other = null) {
    const to = wayTo(pos, look);
    const v = Math.tan((fov * Math.PI) / 360);
    const h = v * this.aspect;
    // From −1 to 1 across (and down) the picture: where the chest may be.
    const between = (most, lo, hi, before, after) => {
      const [a, b] = [Math.max(-most, lo + before), Math.min(most, hi - after)];
      return a <= b ? [a, b] : [(lo + before + hi - after) / 2, (lo + before + hi - after) / 2];
    };
    // Which ways the camera may look, to have them there. (Looking farther to
    // the left, or up, they are farther right, or down.)
    const ways = (at, most, { left, right, top, bottom }) => {
      const w = wayTo(pos, at);
      const m = 1 / Math.max(1, w.dist);
      const [x0, x1] = between(most, left, right, (BODY.side * m) / h, (BODY.side * m) / h);
      const [y0, y1] = between(most, top, bottom, (BODY.up * m) / v, (BODY.down * m) / v);
      return { yaw: w.yaw, pitch: w.pitch, x: [Math.atan(x0 * h), Math.atan(x1 * h)], y: [Math.atan(y0 * v), Math.atan(y1 * v)] };
    };
    const them = ways(chest, inside, this.free);
    let { x, y } = them;
    if (other) {
      const o = ways(other, 0.9, this.beyond);
      const off = wrap(o.yaw - them.yaw);
      const both = [Math.max(x[0], off + o.x[0]), Math.min(x[1], off + o.x[1])];
      if (both[0] <= both[1]) x = both;
      const up = o.pitch - them.pitch;
      const also = [Math.max(y[0], up + o.y[0]), Math.min(y[1], up + o.y[1])];
      if (also[0] <= also[1]) y = also;
    }
    const yaw = them.yaw + clamp(wrap(to.yaw - them.yaw), x[0], x[1]);
    const pitch = them.pitch + clamp(to.pitch - them.pitch, y[0], y[1]);
    return along(pos, { yaw, pitch, dist: to.dist });
  }

  /// The field of view of the shot now.
  lens() {
    return SHOTS[this.shot][this.aspect < 1 ? 'tall' : 'fov'];
  }

  /// The camera `off` from the player, swung around them and pulled in
  /// (and so a little higher), or close to them.
  place(p, off, { swing, pull, lift, close }) {
    const half = this.world.half - 1;
    const s = Math.sin(swing);
    const c = Math.cos(swing);
    const k = close ? close / Math.max(0.1, Math.hypot(off.x, off.z)) : pull;
    return {
      x: clamp(p.x + (off.x * c + off.z * s) * k, -half, half),
      y: p.y + (close ? INDOORS : off.y * lift * (1 + Math.max(0, 1 - pull) * 0.6)),
      z: clamp(p.z + (off.z * c - off.x * s) * k, -half, half),
    };
  }

  /// Where the shot wants the camera and what it looks at, for subject `p`.
  frame(p, rival) {
    const chest = { x: p.x, y: p.y + (p.sneak ? 0.8 : 1.2), z: p.z };
    let off; // camera, relative to the subject's feet
    let look = chest;
    const s = Math.sin(this.angle);
    const c = Math.cos(this.angle);
    if (this.shot === 'duel' && rival) {
      // Behind the subject on the line from the enemy, a little to one side
      // and above: the subject near, the enemy far.
      // (Right on top of each other: from behind the subject.)
      const d = Math.hypot(p.x - rival.x, p.z - rival.z);
      const [ux, uz] = d > 0.5 ? [(p.x - rival.x) / d, (p.z - rival.z) / d] : [Math.sin(this.heading), Math.cos(this.heading)];
      // (High enough to see the enemy over the name of the subject; on an
      // upright screen, which is narrow, higher and less to the side.)
      const [back, up, aside] = this.aspect < 1 ? [7.6, 4.4, 1.7] : [6.6, 3.9, 2.4];
      // (Where only one side of the picture is free, the subject is on that
      // side and the enemy on the other.)
      const lean = this.free.left + this.free.right;
      const side = Math.abs(lean) > 0.5 ? Math.sign(lean) : this.side;
      off = { x: ux * back - uz * aside * side, y: up, z: uz * back + ux * aside * side };
      const ahead = clamp(d / 2, 4, 30);
      look = { x: p.x - ux * ahead, y: chest.y + (rival.y - p.y) * Math.min(1, ahead / Math.max(d, 1)), z: p.z - uz * ahead };
    } else if (this.shot === 'chase') {
      // Over the shoulder, looking where they look.
      const fx = -Math.sin(this.heading);
      const fz = -Math.cos(this.heading);
      off = { x: -fx * 5.5 - fz * 1.3 * this.side, y: 2.8, z: -fz * 5.5 + fx * 1.3 * this.side };
      look = { x: p.x + fx * 12, y: chest.y, z: p.z + fz * 12 };
    } else if (this.shot === 'crane') {
      // High and wide, slowly circling; with an enemy, from behind the subject
      // (swaying a little), so that both are in it.
      const d = rival ? Math.hypot(rival.x - p.x, rival.z - p.z) : 0;
      if (d > 1) {
        const from = Math.atan2(p.x - rival.x, p.z - rival.z) + (this.aspect < 1 ? 0.15 : 0.45) * Math.sin(this.angle);
        off = { x: Math.sin(from) * 13, y: 10, z: Math.cos(from) * 13 };
        const k = Math.min(0.5, 30 / d);
        look = { x: p.x + (rival.x - p.x) * k, y: chest.y + (rival.y - p.y) * k, z: p.z + (rival.z - p.z) * k };
      } else off = { x: s * 16, y: 14, z: c * 16 };
    } else {
      // Circling diagonally above.
      off = { x: s * 7.5, y: 4.2, z: c * 7.5 };
    }
    const fov = this.lens();
    const both = rival && BOTH.has(this.shot) ? rival : null;
    const other = both && { x: both.x, y: both.y + 1.2, z: both.z };
    const from = (way) => {
      const pos = this.place(p, off, way);
      return { pos, look: this.keepIn(pos, look, chest, fov, INSIDE, other), other };
    };
    // Something in the way: the place around them with the best view, and
    // the one it has unless another is a good deal better.
    if (this.t - this.lookedAt >= LOOK_AGAIN) {
      this.lookedAt = this.t;
      const cost = (way) => {
        const at = from(way);
        const bad = this.fault(at.pos, at.look, p, fov, both);
        return bad === null ? 2 : bad;
      };
      const now = cost(this.way);
      if (now > 0 || this.way !== WAYS[0]) {
        let best = { way: this.way, v: now + this.way.cost - BETTER };
        for (const way of WAYS) {
          if (way.cost >= best.v) continue;
          const v = cost(way) + way.cost;
          if (v < best.v) best = { way, v };
        }
        this.way = best.way;
      }
    }
    return from(this.way);
  }

  /// One frame. players: those alive ({id, x, y, z, yaw, sneak, ads, mv}).
  /// aspect: the picture's width to its height. free, beyond: see the
  /// constructor. Returns { cam: {x, y, z, yaw,
  /// pitch, fov}, subject, rival, shot }, or null while there is nobody to show.
  update(now, dt, players, aspect = this.aspect, free = this.free, beyond = free) {
    this.t = now;
    this.squares = null;
    this.aspect = aspect;
    for (const k of ['left', 'right', 'top', 'bottom']) {
      this.free[k] += (free[k] - this.free[k]) * (1 - Math.exp(-dt * 4));
      this.beyond[k] += (beyond[k] - this.beyond[k]) * (1 - Math.exp(-dt * 4));
    }
    const decay = this.still ? 1 : 0.5 ** (dt / HEAT_HALF);
    for (const [id, h] of this.heat) {
      if (h * decay < 0.01) this.heat.delete(id);
      else this.heat.set(id, h * decay);
    }
    let subj = players.find((p) => p.id === this.subject) || null;
    // (Back after a fall they are somewhere else: the camera flies there.)
    const back = !!subj && this.gone;
    this.gone = !subj && this.subject !== null;

    // Who gets the camera?
    let next = null;
    const kept = this.kept !== null ? players.find((p) => p.id === this.kept) : null;
    const waiting = this.kept !== null && !kept && this.waits && this.subject === this.kept;
    if (kept || waiting) {
      this.pending = null;
      // (Another shot of them from time to time, but not amid a fight.)
      if (kept && (kept.id !== this.subject || back || (now >= this.cutAt && !this.fighting))) next = kept;
    } else if (this.pending && now >= this.pending.at) {
      next = players.find((p) => p.id === this.pending.id) || (this.pending.forced ? null : this.pickSubject(players, this.subject));
      if (!next) this.pending = null;
    } else if (!subj && !this.pending) {
      next = this.pickSubject(players, null);
    } else if (back) {
      next = subj;
    } else if (subj && !this.pending) {
      if (now >= this.cutAt) next = this.pickSubject(players, this.subject);
      else if (now - this.since > MIN_HOLD) {
        // Much hotter action elsewhere cuts in early.
        const mine = this.score(subj, players);
        let hot = { p: subj, s: mine };
        for (const p of players) {
          const s = this.score(p, players);
          if (s > hot.s) hot = { p, s };
        }
        if (hot.p.id !== subj.id && hot.s > mine + HOTTER) next = hot.p;
      }
    }
    if (next) {
      this.cut(next, players, back && next === subj);
      subj = next;
    }

    if (!subj) {
      // The subject is gone (fallen, or left): hold the picture where it was.
      if (!this.pos) return null;
      if (!this.pending && !waiting && !players.length) this.subject = null;
      return this.pose(dt, null, null);
    }

    const rival = this.pickRival(subj, players);
    const foe = this.foeOf(subj, players);
    if (rival && rival.id !== this.rival) {
      this.rivalAt = now;
      this.rivalFights = false;
    }
    this.rival = rival ? rival.id : null;
    if (rival && foe === rival) this.rivalFights = true;
    if (this.shot === 'duel' && !rival) this.shot = 'orbit';
    // A fight breaks out: a shot with both of them.
    this.fighting = !!foe;
    if (this.fighting && !BOTH.has(this.shot) && !this.fly) {
      this.shot = 'duel';
      this.lookedAt = -1;
    }
    if (!this.still) this.angle += this.spin * dt;
    this.heading += wrap(subj.yaw - this.heading) * (1 - Math.exp(-dt * 3));
    return this.pose(dt, subj, rival);
  }

  /// The lowest a camera passing over (x, z) may be: over what stands there.
  floor(x, z) {
    let y = this.world.height(x, z) + 2;
    for (const t of this.things.near({ x, z }, 2.5)) y = Math.max(y, t.hi.y + 2.5);
    return y;
  }

  /// On the way to a new shot: ease there, rising over what is in between.
  /// The view turns to them first, the short way round, and has them in sight
  /// from then on.
  glide(dt, want) {
    const f = this.fly;
    if (!f.dur) {
      const d = Math.hypot(want.pos.x - f.from.x, want.pos.y - f.from.y, want.pos.z - f.from.z);
      // (Nothing goes on meanwhile where nothing moves.)
      f.dur = this.still ? clamp(d / 160, 0.3, 0.7) : f.quick ? clamp(d / 80, 1.2, 2.5) : clamp(d / 40, 1.2, 4);
      f.arc = Math.min(30, d * 0.2);
    }
    f.t += dt;
    const mix = (a, b, k) => a + (b - a) * k;
    const at = (t) => {
      const k = smooth(clamp(t / f.dur, 0, 1));
      const bow = Math.sin(Math.PI * k);
      return { k, bow, x: mix(f.from.x, want.pos.x, k), y: mix(f.from.y, want.pos.y, k) + bow * f.arc, z: mix(f.from.z, want.pos.z, k) };
    };
    const here = at(f.t);
    // What is under the way for the next moment, but for its two ends.
    let lift = 0;
    for (let i = 0; i <= 5; i++) {
      const q = at(f.t + i * 0.12);
      const end = Math.min(Math.hypot(q.x - want.pos.x, q.z - want.pos.z), Math.hypot(q.x - f.from.x, q.z - f.from.z));
      lift = Math.max(lift, (this.floor(q.x, q.z) - q.y) * clamp(end / 5, 0, 1));
    }
    f.lift += (lift - f.lift) * (1 - Math.exp(-dt * 7));
    f.lift *= 1 - here.k ** 8;
    this.pos = { x: here.x, y: here.y + f.lift, z: here.z };
    const to = wayTo(want.pos, want.look);
    // (Right over them there is no telling which way that is: as at the end.)
    const now = wayTo(this.pos, want.look);
    const far = clamp((Math.hypot(want.look.x - this.pos.x, want.look.z - this.pos.z) - 3) / 8, 0, 1);
    // (Which way round is settled once: the player moves on meanwhile.)
    const turn = wrap(to.yaw + wrap(now.yaw - to.yaw) * far - f.view.yaw);
    f.turn = f.turn === null ? turn : f.turn + wrap(turn - f.turn);
    const k = smooth(clamp(f.t / clamp(Math.abs(f.turn) / TURN, f.dur * 0.35, f.dur * 0.7), 0, 1));
    this.look = along(this.pos, { yaw: f.view.yaw + f.turn * k, pitch: clamp(mix(f.view.pitch, mix(to.pitch, now.pitch, far), k), -1.5, 1.5), dist: mix(f.view.dist, now.dist, k) });
    this.fov = mix(f.fovFrom, this.lens(), here.k);
    if (f.t >= f.dur) this.fly = null;
  }

  /// With the player: the camera goes round them (never through them) to
  /// where the shot wants it.
  follow(dt, want) {
    const kp = 1 - Math.exp(-dt * 5);
    const kl = 1 - Math.exp(-dt * 8);
    const was = this.at;
    this.at = { x: was.x + (want.at.x - was.x) * kl, y: was.y + (want.at.y - was.y) * kl, z: was.z + (want.at.z - was.z) * kl };
    const now = { x: this.pos.x - was.x, z: this.pos.z - was.z };
    const to = { x: want.pos.x - want.at.x, z: want.pos.z - want.at.z };
    const a = Math.atan2(now.x, now.z);
    const angle = a + clamp(wrap(Math.atan2(to.x, to.z) - a) * kp, -ROUND * dt, ROUND * dt);
    const r = Math.hypot(now.x, now.z);
    const out = r + (Math.hypot(to.x, to.z) - r) * kp;
    const up = this.pos.y - was.y;
    this.pos = { x: this.at.x + Math.sin(angle) * out, y: this.at.y + up + (want.pos.y - want.at.y - up) * kp, z: this.at.z + Math.cos(angle) * out };
    for (const c of ['x', 'y', 'z']) this.look[c] += (want.look[c] - this.look[c]) * kl;
    this.fov += (this.lens() - this.fov) * kp;
    // (On its way round them it still has them in the picture.)
    this.look = this.keepIn(this.pos, this.look, { ...this.at, y: this.at.y + 1.2 }, this.fov, 0.75, want.other);
  }

  pose(dt, subj, rival) {
    // (Whatever went wrong before must not stay: the camera begins anew.)
    if (this.pos && ![...Object.values(this.pos), ...Object.values(this.look), this.fov].every(Number.isFinite)) {
      Object.assign(this, { pos: null, look: null, at: null, fly: null, turned: null });
    }
    // With the subject gone, finish the move to where they last were.
    if (subj) this.want = { ...this.frame(subj, rival), at: { x: subj.x, y: subj.y, z: subj.z } };
    const want = this.want;
    if (want) {
      if (!this.pos) {
        this.pos = { ...want.pos };
        this.look = { ...want.look };
        this.fov = this.lens();
      } else if (this.fly) this.glide(dt, want);
      else if (this.at) this.follow(dt, want);
      if (!this.at || this.fly) this.at = { ...want.at };
    }
    if (!this.pos) return null;
    this.pos.y = Math.max(this.pos.y, this.world.height(this.pos.x, this.pos.z) + 1);
    const to = wayTo(this.pos, this.look);
    to.pitch = clamp(to.pitch, -1.5, 1.5);
    // (Never faster than one can follow.)
    if (this.turned) {
      to.yaw = this.turned.yaw + clamp(wrap(to.yaw - this.turned.yaw), -PAN * dt, PAN * dt);
      to.pitch = this.turned.pitch + clamp(to.pitch - this.turned.pitch, -PAN * dt, PAN * dt);
    }
    this.turned = { yaw: wrap(to.yaw), pitch: to.pitch };
    return {
      cam: { ...this.pos, ...this.turned, fov: this.fov },
      subject: subj ? subj.id : null,
      rival: subj ? this.rival : null,
      shot: this.shot,
      flying: !!this.fly,
    };
  }
}
