// The small second view while watching from above (the automatic camera, the
// sky): a line goes up and aside from the player to a window with what they
// see. Here: where a point of the world is on the screen, and where the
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

/// The size of the window in a view of W × H px: 16 : 9.
export function windowSize(W, H) {
  const w = Math.round(clamp(Math.min(W * 0.36, 130 + W * 0.16, (H * 0.27 * 16) / 9), 130, 400));
  return { w, h: Math.round((w * 9) / 16) };
}

const MARGIN = 10;
const meet = (a, b, gap) => a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;

/// Where a window of w × h goes: up and aside from `at` ({ x, y, scale: px a
/// metre there }), inside `area` and clear of `boxes` ({left, right, top,
/// bottom} each). `side`: 1 right, -1 left, where it has been. { x, y, side },
/// or null when there is no room.
export function place(o) {
  // Beside the player and the name over them (2 m wide); on a small screen
  // over an end of that.
  return fit(o, 1.1) || fit(o, 0.45);
}

/// The player on the screen, `half` metres to each side, their name included.
function bodyOf(at, half) {
  const m = at.scale || 0;
  return { left: at.x - Math.max(30, half * m), right: at.x + Math.max(30, half * m), top: at.y - Math.max(40, 1.9 * m), bottom: at.y + Math.max(40, 1.2 * m) };
}

function fit({ at, area, boxes, w, h, side = 1 }, half) {
  const reach = Math.min(area.right - area.left, area.bottom - area.top);
  const body = bodyOf(at, half);
  const run = Math.max(clamp(reach * 0.13, 36, 130), at.x - body.left + 12);
  const rise = clamp(reach * 0.16, 30, 130);
  let best = null;
  for (const s of [side, -side]) {
    for (let i = 0; i <= 12; i++) {
      for (let j = -13; j <= 10; j++) {
        const out = run + (i - 1) * 22;
        const up = rise + j * 22;
        const cost = Math.abs(out - run) + Math.abs(up - rise) * (up < rise ? 1.4 : 1) + (s === side ? 0 : 60);
        if (best && cost >= best.cost) continue;
        const x = s > 0 ? at.x + out : at.x - out - w;
        const y = at.y - up - h;
        const box = { left: x, right: x + w, top: y, bottom: y + h };
        if (x < area.left + MARGIN || x + w > area.right - MARGIN || y < area.top + MARGIN || y + h > area.bottom - MARGIN) continue;
        if (meet(box, body, 0) || boxes.some((b) => meet(box, b, 8))) continue;
        best = { x, y, side: s, cost };
      }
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
    this.gone = 0; // how long there has been no room (s)
  }

  /// at: the player on the screen ({x, y, scale}), or null while they are not
  /// (on the way to the next one). Returns { x, y, w, h, side }, or null.
  update(dt, { at, area, boxes }) {
    const { w, h } = windowSize(area.right - area.left, area.bottom - area.top);
    const middle = { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 };
    const inside = at && at.x > area.left && at.x < area.right && at.y > area.top && at.y < area.bottom;
    const now = place({ at: inside ? at : middle, area, boxes, w, h, side: this.side });
    this.gone = now ? 0 : this.gone + dt;
    if (!now) {
      if (this.gone > 0.4) this.pos = null;
      return this.pos && { ...this.round(), w, h, side: this.side };
    }
    const rect = (p) => ({ left: p.x, right: p.x + w, top: p.y, bottom: p.y + h });
    // (The body counts as a box: it is never covered.)
    const all = inside ? [...boxes, bodyOf(at, 0.45)] : boxes;
    const here = this.goal && rect(this.goal);
    const fits = here && !all.some((b) => meet(here, b, 4)) && here.right <= area.right - 4 && here.left >= area.left + 4;
    if (!fits || Math.hypot(now.x - this.goal.x, now.y - this.goal.y) > Math.max(30, w * 0.22)) {
      // To their other side it does not slide over them: it is there at once.
      if (now.side !== this.side) this.pos = null;
      this.goal = { x: now.x, y: now.y };
      this.side = now.side;
    }
    if (!this.pos) this.pos = { ...this.goal };
    // (Quickly when something has come up where it is.)
    const k = 1 - Math.exp(-dt * (all.some((b) => meet(rect(this.pos), b, 0)) ? 18 : 6));
    this.pos.x += (this.goal.x - this.pos.x) * k;
    this.pos.y += (this.goal.y - this.pos.y) * k;
    return { ...this.round(), w, h, side: this.side };
  }

  round() {
    return { x: Math.round(this.pos.x), y: Math.round(this.pos.y) };
  }
}

/// The line: from the player to the nearest corner of the window.
export function wire(at, win, start) {
  const corner = { x: at.x < win.x + win.w / 2 ? win.x : win.x + win.w, y: at.y > win.y + win.h / 2 ? win.y + win.h : win.y };
  const d = Math.hypot(corner.x - at.x, corner.y - at.y);
  if (d < start + 6) return null;
  const k = start / d;
  return { x1: at.x + (corner.x - at.x) * k, y1: at.y + (corner.y - at.y) * k, x2: corner.x, y2: corner.y };
}
