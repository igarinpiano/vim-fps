// Client-side copy of the movement rules (crates/vimfps-core: map.rs and
// sim.rs) so your own movement shows at once; the server stays in charge.

export const RUN_SPEED = 6.0;
export const SNEAK_SPEED = 2.6;
export const ACCEL = 40.0;
export const PLAYER_RADIUS = 0.4;
export const STEP = 0.45;

export const eyeHeight = (sneak) => (sneak ? 1.15 : 1.6);

// Tanks (crates/vimfps-core/src/sim.rs: TANK_*): the driver's eye height,
// the hull's radius and height, how close `e` gets you in, the gun's
// elevation limits (radians), and the field of view when aiming. Then how
// it drives: speed ahead and back (m/s), getting going and braking (m/s²),
// and turning (rad/s).
export const TANK = { eye: 2.6, radius: 2.0, height: 2.4, enter: 4.5, pitch: [-0.17, 0.5], ads: 45, scope: 18, speed: 9, reverse: 4, accel: 6, brake: 15, turn: 0.9 };

/// How long (seconds) to drive for a tank to go `metres` in all, rolling to
/// a stop included. It goes `v0` m/s that way now (against it: negative) and
/// `top` at most.
export function tankHold(metres, v0, top) {
  const { accel: a, brake: b } = TANK;
  // Rolling the other way: first to a stop (which leaves farther to go).
  if (v0 < 0) return -v0 / b + tankHold(metres + (v0 * v0) / (2 * b), 0, top);
  // Letting go at `v`: (v² − v0²) / 2a to get there and v² / 2b to stop.
  const v = Math.min(top, Math.sqrt((metres + (v0 * v0) / (2 * a)) / (1 / (2 * a) + 1 / (2 * b))));
  if (v <= v0) return Math.max(0, metres - (v0 * v0) / (2 * b)) / Math.max(v0, 1);
  const rest = metres - (v * v - v0 * v0) / (2 * a) - (v * v) / (2 * b);
  return (v - v0) / a + rest / v;
}

/// Walkers do not pass through tanks: a position inside a hull is moved out
/// to its edge (as the server does). tanks: [{x, y, z}].
export function pushOutOfTanks(world, pos, tanks) {
  let p = pos;
  const min = TANK.radius + 0.35;
  for (const t of tanks) {
    const dx = p.x - t.x;
    const dz = p.z - t.z;
    const d = Math.hypot(dx, dz);
    if (d >= min || Math.abs(p.y - t.y) >= TANK.height) continue;
    const ux = d > 1e-3 ? dx / d : 1;
    const uz = d > 1e-3 ? dz / d : 0;
    const x = t.x + ux * min;
    const z = t.z + uz * min;
    if (!world.blocked(x, z, PLAYER_RADIUS)) p = { x, y: world.height(x, z), z };
  }
  return p;
}

// Client-only numbers (field of view when aiming); the rules themselves
// come from the server in the welcome message (`:spec`).
export const GUNS = {
  ar: { name: 'AR', ads: 55, scope: 32 },
  smg: { name: 'SMG', ads: 62, scope: 48 },
  sg: { name: 'SG', ads: 66, scope: 58 },
  // SR: both stages are a scope (low and high power).
  sr: { name: 'SR', ads: 28, scope: 12 },
};

/// What else there is to hold.
export const ITEMS = { medkit: '回復キット', grenade: 'グレネード' };

/// What is in a player's hands, as their state (the match's, or the admin's)
/// says: an item, else their gun; in a tank nothing. (Hosts before 1.10.9 do
/// not tell the items: the gun.)
export const inHands = (p) => (p.tank != null ? null : p.item || p.gun || null);

/// What they are at, for a line about them: { what, how }.
export function doing(p) {
  if (p.tank != null) return { what: '戦車', how: '' };
  const what = ITEMS[p.item] || (p.gun ? (GUNS[p.gun] || { name: p.gun }).name : '—');
  const how = p.heal != null ? '回復中' : p.reload != null ? 'リロード中' : p.ads ? (p.scope || p.zoom === 2 ? 'スコープ' : '構え') : '';
  return { what, how };
}

export class World {
  constructor(map) {
    this.map = map;
    this.half = map.half;
    this.n = map.grid;
    this.cell = map.cell;
    this.h = map.heights;
    this.top = this.h.reduce((a, b) => Math.max(a, b), 0);
    this.solids = map.solids;
  }

  /// Bilinear terrain height, as Map::height.
  height(x, z) {
    const n = this.n;
    if (!n || !this.h || this.h.length < n * n) return 0;
    const max = n - 1;
    const gx = Math.min(max, Math.max(0, (x + this.half) / this.cell));
    const gz = Math.min(max, Math.max(0, (z + this.half) / this.cell));
    const ix = Math.min(n - 2, Math.floor(gx));
    const iz = Math.min(n - 2, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    const h = (i, j) => this.h[j * n + i];
    const a = h(ix, iz) + (h(ix + 1, iz) - h(ix, iz)) * fx;
    const b = h(ix, iz + 1) + (h(ix + 1, iz + 1) - h(ix, iz + 1)) * fx;
    return a + (b - a) * fz;
  }

  blocked(x, z, r) {
    if (Math.abs(x) > this.half - r || Math.abs(z) > this.half - r) return true;
    const feet = this.height(x, z);
    for (const s of this.solids) {
      if (s.min.y < feet + 1.7 && s.max.y > feet + STEP && x - r < s.max.x && x + r > s.min.x && z - r < s.max.z && z + r > s.min.z) return true;
    }
    return false;
  }

  /// Same sub-stepped axis-separated slide as Map::slide.
  slide(p, dx, dz) {
    const len = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(len / 0.2));
    const sx = dx / steps;
    const sz = dz / steps;
    let x = p.x;
    let z = p.z;
    for (let i = 0; i < steps; i++) {
      if (!this.blocked(x + sx, z, PLAYER_RADIUS)) x += sx;
      if (!this.blocked(x, z + sz, PLAYER_RADIUS)) z += sz;
    }
    return { x, y: this.height(x, z), z };
  }

  /// Distance to the first solid or hill along a unit ray, or null.
  raycast(o, d, max) {
    let best = max;
    let hit = false;
    for (const s of this.solids) {
      const t = rayBox(o, d, s.min, s.max, best);
      if (t !== null && t < best) {
        best = t;
        hit = true;
      }
    }
    const tt = this.rayTerrain(o, d, best);
    if (tt !== null) return tt;
    return hit ? best : null;
  }

  rayTerrain(o, d, max) {
    const below = (t) => o.y + d.y * t < this.height(o.x + d.x * t, o.z + d.z * t);
    if (below(0)) return 0;
    for (let t = 0; t < max; t += 1.0) {
      const next = Math.min(max, t + 1.0);
      if (o.y + d.y * next > this.top && d.y >= 0) return null;
      if (below(next)) {
        let lo = t;
        let hi = next;
        for (let i = 0; i < 6; i++) {
          const mid = (lo + hi) / 2;
          if (below(mid)) hi = mid;
          else lo = mid;
        }
        return hi;
      }
    }
    return null;
  }

  lineOfSight(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return true;
    // (As raycast, but the first thing in between will do.)
    const d = { x: dx / len, y: dy / len, z: dz / len };
    const end = len - 0.05;
    let best = len;
    for (const s of this.solids) {
      const t = rayBox(a, d, s.min, s.max, best);
      if (t === null || t >= best) continue;
      if (t < end) return false;
      best = t;
    }
    const t = this.rayTerrain(a, d, best);
    return t === null || t >= end;
  }
}

export function rayBox(o, d, lo, hi, max) {
  let tmin = 0;
  let tmax = max;
  // (Written out for each direction: it is asked thousands of times a second.)
  if (Math.abs(d.x) < 1e-8) {
    if (o.x < lo.x || o.x > hi.x) return null;
  } else {
    const t1 = (lo.x - o.x) / d.x;
    const t2 = (hi.x - o.x) / d.x;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
    if (tmin > tmax) return null;
  }
  if (Math.abs(d.y) < 1e-8) {
    if (o.y < lo.y || o.y > hi.y) return null;
  } else {
    const t1 = (lo.y - o.y) / d.y;
    const t2 = (hi.y - o.y) / d.y;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
    if (tmin > tmax) return null;
  }
  if (Math.abs(d.z) < 1e-8) {
    if (o.z < lo.z || o.z > hi.z) return null;
  } else {
    const t1 = (lo.z - o.z) / d.z;
    const t2 = (hi.z - o.z) / d.z;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
    if (tmin > tmax) return null;
  }
  return tmin;
}

/// Wanted velocity for (mx, mz) at yaw, as on the server.
export function wantVelocity(mx, mz, yaw, sneak) {
  const speed = sneak ? SNEAK_SPEED : RUN_SPEED;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const vx = fx * mz + rx * mx;
  const vz = fz * mz + rz * mx;
  const l = Math.hypot(vx, vz);
  if (l < 1e-6) return { x: 0, z: 0 };
  return { x: (vx / l) * speed, z: (vz / l) * speed };
}

export function wrapAngle(a) {
  const tau = Math.PI * 2;
  a %= tau;
  if (a > Math.PI) a -= tau;
  if (a < -Math.PI) a += tau;
  return a;
}

/// Bearing of (dx, dz) relative to yaw: 0 ahead, + to the left.
export function bearing(dx, dz, yaw) {
  return wrapAngle(Math.atan2(-dx, -dz) - yaw);
}
