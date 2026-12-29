// The small second view while watching from above (the automatic camera, the
// sky): a line goes aslant and then level from the player to a window beside
// them with what they see. Here: where a point of the world is on the screen, and where the
// window goes. Pure: numbers in, numbers out.

import { lensScale, lensStrength } from './lens.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/// Where `p` is in a view of W × H px from `cam` ({x, y, z, yaw, pitch, fov}):
/// { x, y, scale: how many px a metre is there }, or null when it is behind.
export function project(cam, p, W, H) {
  const [sy, cy, sp, cp] = [Math.sin(cam.yaw), Math.cos(cam.yaw), Math.sin(cam.pitch), Math.cos(cam.pitch)];
  const d = { x: p.x - cam.x, y: p.y - cam.y, z: p.z - cam.z };
  const right = d.x * cy - d.z * sy;
  const flat = -d.x * sy - d.z * cy;
  const up = d.y * cp - flat * sp;
  const ahead = flat * cp + d.y * sp;
  const off = Math.hypot(right, up);
  const angle = Math.atan2(off, ahead) * lensStrength(cam.fov);
  if (angle >= Math.PI / 2 - 0.02) return null;
  const rho = ((Math.tan(angle) / lensScale(cam.fov)) * H) / 2;
  const k = off > 1e-6 ? rho / off : 0;
  return { x: W / 2 + right * k, y: H / 2 - up * k, scale: H / 2 / lensScale(cam.fov) / Math.max(0.1, Math.hypot(off, ahead)) };
}

/// The size of the window in a view of W × H px: 16 : 9. `small`: of the ones
/// beside the first.
export function windowSize(W, H, small = false) {
  const w = (small ? 0.8 : 1) * Math.round(clamp(Math.min(W * 0.36, 130 + W * 0.16, (H * 0.23 * 16) / 9), 124, 400));
  return { w: Math.round(w), h: Math.round((w * 9) / 16) };
}

const MARGIN = 10;
/// How long the level part of the line is at least (px).
const LEVEL = 14;
const meet = (a, b, gap) => a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;

/// Where a window of w × h goes: beside `at`, a little up ({ x, y, scale: px a
/// metre there }), inside `area` and clear of `boxes` ({left, right, top,
/// bottom} each) and of `bodies` (others'). The line keeps off them too, if
/// it can; `clean`: rather no window. `side`: 1 right, -1 left, where it has
/// been. { x, y, side }, or null when there is no room.
export function place(o) {
  // Beside the player and the name over them (2 m wide); on a small screen
  // over an end of that.
  return fit(o, 1.1) || fit(o, 0.45);
}

/// The player on the screen, `half` metres to each side, their name included.
export function bodyBox(at, half = 0.45) {
  const m = at.scale || 0;
  return { left: at.x - Math.max(30, half * m), right: at.x + Math.max(30, half * m), top: at.y - Math.max(40, 1.9 * m), bottom: at.y + Math.max(40, 1.2 * m) };
}

/// Whether the line through `points` passes over `box`.
function crosses(points, box) {
  for (let i = 1; i < points.length; i++) {
    const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
    // From where to where along it (0 to 1) it is within both sides.
    let [from, to] = [0, 1];
    for (const [a, d, lo, hi] of [
      [ax, bx - ax, box.left, box.right],
      [ay, by - ay, box.top, box.bottom],
    ]) {
      if (Math.abs(d) < 1e-6) {
        if (a <= lo || a >= hi) to = -1;
      } else {
        from = Math.max(from, Math.min((lo - a) / d, (hi - a) / d));
        to = Math.min(to, Math.max((lo - a) / d, (hi - a) / d));
      }
    }
    if (from < to) return true;
  }
  return false;
}

/// Where a window may go around the player, the best first: [across, up,
/// what it gives away], in steps of STEP px.
const STEP = 22;
const PLACES = [];
for (let i = -1; i <= 11; i++) for (let j = -10; j <= 13; j++) PLACES.push([i, j, STEP * (Math.abs(i) + Math.abs(j))]);
PLACES.sort((a, b) => a[2] - b[2]);
/// The line over something else, and going over to the other side.
const CROSSED = 150;
const OVER = 60;

function fit({ at, area, boxes, bodies = [], clean = false, w, h, side = 1 }, half) {
  const reach = Math.min(area.right - area.left, area.bottom - area.top);
  const body = bodyBox(at, half);
  const run = Math.max(clamp(reach * 0.13, 40, 130), at.x - body.left + 12);
  // (Its lower edge over their chest: at the height of the head and the name.)
  const rise = clamp(reach * 0.05, 6, 40) - h * 0.2;
  let best = null;
  for (const s of [side, -side]) {
    for (const [i, j, away] of PLACES) {
      let cost = away + (s === side ? 0 : OVER);
      if (best && cost >= best.cost) break;
      const x = s > 0 ? at.x + run + i * STEP : at.x - run - i * STEP - w;
      const y = at.y - rise - j * STEP - h;
      const box = { left: x, right: x + w, top: y, bottom: y + h };
      if (x < area.left + MARGIN || x + w > area.right - MARGIN || y < area.top + MARGIN || y + h > area.bottom - MARGIN) continue;
      if (meet(box, body, 0) || boxes.some((b) => meet(box, b, 5)) || bodies.some((b) => meet(box, b, 2))) continue;
      const line = wire(at, { x, y, w, h }, 10);
      if (!line || [...boxes, ...bodies].some((b) => crosses(line, b))) {
        if (clean) continue;
        cost += CROSSED;
        if (best && cost >= best.cost) continue;
      }
      best = { x, y, side: s, cost };
    }
  }
  return best && { x: best.x, y: best.y, side: best.side };
}

/// The part of `area` that is free of `boxes`: each cuts off the side that
/// costs the least. (Where the player should be, so that nothing covers them.)
export function freeArea(area, boxes) {
  let free = { ...area };
  for (const b of boxes) {
    if (!meet(b, free, 0)) continue;
    const cuts = [
      { ...free, left: b.right },
      { ...free, right: b.left },
      { ...free, top: b.bottom },
      { ...free, bottom: b.top },
    ];
    const size = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
    free = cuts.reduce((a, r) => (size(r) > size(a) ? r : a));
  }
  return free;
}

/// The window as it goes along with the player: it stays while they move a
/// little, and eases to its new place when that is another.
export class Callout {
  constructor() {
    this.clear();
  }

  clear() {
    this.pos = null; // where it is
    this.goal = null; // where it goes
    this.side = 1;
    this.room = false; // whether there is any
    this.gone = 0; // how long there has been none (s)
    this.looked = 0; // how long ago it looked for a place (s)
  }

  /// at: the player on the screen ({x, y, scale}), or null while they are not
  /// (on the way to the next one). bodies: as in place. small: one beside
  /// the first. Returns { x, y, w, h, side }, or null.
  update(dt, { at, area, boxes, bodies = [], small = false }) {
    const { w, h } = windowSize(area.right - area.left, area.bottom - area.top, small);
    const middle = { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 };
    const inside = at && at.x > area.left && at.x < area.right && at.y > area.top && at.y < area.bottom;
    const rect = (p) => ({ left: p.x, right: p.x + w, top: p.y, bottom: p.y + h });
    // (The body counts as a box: it is never covered.)
    const all = [...boxes, ...bodies, ...(inside ? [bodyBox(at)] : [])];
    const here = this.goal && rect(this.goal);
    const fits = here && !all.some((b) => meet(here, b, 4)) && here.right <= area.right - 4 && here.left >= area.left + 4;
    // Whether there is a better place: a few times a second.
    this.looked += dt;
    if (!fits || !this.pos || this.looked > 0.12) {
      this.looked = 0;
      const now = place({ at: inside ? at : middle, area, boxes, bodies, clean: small, w, h, side: this.side });
      this.room = !!now;
      if (now && (!fits || Math.hypot(now.x - this.goal.x, now.y - this.goal.y) > Math.max(30, w * 0.22))) {
        // To their other side it does not slide over them: it is there at once.
        if (now.side !== this.side) this.pos = null;
        this.goal = { x: now.x, y: now.y };
        this.side = now.side;
      }
    }
    this.gone = this.room ? 0 : this.gone + dt;
    if (!this.room) {
      if (this.gone > 0.4 || (this.pos && all.some((b) => meet(rect(this.pos), b, 0)))) this.pos = null;
      return this.pos && { ...this.round(), w, h, side: this.side };
    }
    if (!this.pos) this.pos = { ...this.goal };
    // Over something that has come up where it is: away at once.
    if (all.some((b) => meet(rect(this.pos), b, 0))) this.pos = { ...this.goal };
    const k = 1 - Math.exp(-dt * 6);
    this.pos.x += (this.goal.x - this.pos.x) * k;
    this.pos.y += (this.goal.y - this.pos.y) * k;
    return { ...this.round(), w, h, side: this.side };
  }

  round() {
    return { x: Math.round(this.pos.x), y: Math.round(this.pos.y) };
  }
}

/// The line from the player to the window: aslant, then level into its side.
/// It begins `start` px from the middle of the player ({ x, y }). Three points
/// [[x, y] …], or null when there is no room for one.
export function wire(at, win, start) {
  const s = win.x + win.w / 2 > at.x ? 1 : -1;
  const side = s > 0 ? win.x : win.x + win.w;
  const room = (side - at.x) * s - start;
  if (room < LEVEL) return null;
  // Into the middle of its side, or as near to that as a slant of 45° gets.
  const inset = Math.min(14, win.h / 4);
  const middle = win.y + win.h / 2;
  const steep = clamp(middle, at.y - room + LEVEL, at.y + room - LEVEL);
  const y = clamp(steep, win.y + inset, win.y + win.h - inset);
  const slant = Math.min(Math.abs(at.y - y), room - LEVEL);
  const x = at.x + s * start;
  return [
    [x, at.y],
    [x + s * slant, y],
    [side, y],
  ];
}
