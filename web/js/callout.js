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

/// The size of the window in a view of W × H px: 16 : 9. `nth`: of the first
/// one (0), the second, and so on.
export function windowSize(W, H, nth = 0) {
  const w = [1, 0.8, 0.7][Math.min(nth, 2)] * Math.round(clamp(Math.min(W * 0.36, 130 + W * 0.16, (H * 0.23 * 16) / 9), 124, 400));
  return { w: Math.round(w), h: Math.round((w * 9) / 16) };
}

const MARGIN = 10;
/// How long the level part of the line is at least (px).
const LEVEL = 14;
const meet = (a, b, gap) => a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;

/// Where a window of w × h goes: beside `at`, a little up ({ x, y, scale: px a
/// metre there }), inside `area` and clear of `boxes` ({left, right, top,
/// bottom} each) and of `bodies` (others'). The line keeps off them too, if
/// it can; `clean`: rather no window. It would rather not lie on what is
/// `soft` ({left, …} each) nor on the `lines` there are ([[x, y] …] each).
/// `side`: 1 right, -1 left, where it has been. { x, y, side, cost }, or null
/// when there is no room.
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
/// Two lines across one another, the window over a line, and over what it
/// had better not lie on.
const TANGLED = 90;
const ON_SOFT = 170;

/// Whether the lines `p` and `q` ([[x, y] …] each) cross.
function tangled(p, q) {
  const side = ([ax, ay], [bx, by], [x, y]) => Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
  for (let i = 1; i < p.length; i++) {
    for (let j = 1; j < q.length; j++) {
      const [a, b, c, d] = [p[i - 1], p[i], q[j - 1], q[j]];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}

/// Where the window would like to be, for a player `half` metres wide: { body,
/// run, rise }: how far beside them, and over them (px).
function wish({ at, area, h }, half) {
  const reach = Math.min(area.right - area.left, area.bottom - area.top);
  const body = bodyBox(at, half);
  // (Its lower edge over their chest: at the height of the head and the name.)
  return { body, run: Math.max(clamp(reach * 0.13, 40, 130), at.x - body.left + 12), rise: clamp(reach * 0.05, 6, 40) - h * 0.2 };
}

/// What a window at (x, y) gives away besides how far off it is; Infinity:
/// it may not be there. `most`: more than that need not be told apart.
function flaws({ at, area, boxes, bodies = [], soft = [], lines = [], clean = false, w, h }, body, x, y, most = Infinity) {
  const box = { left: x, right: x + w, top: y, bottom: y + h };
  if (x < area.left + MARGIN || x + w > area.right - MARGIN || y < area.top + MARGIN || y + h > area.bottom - MARGIN) return Infinity;
  if (meet(box, body, 0) || boxes.some((b) => meet(box, b, 5)) || bodies.some((b) => meet(box, b, 2))) return Infinity;
  let cost = 0;
  const line = wire(at, { x, y, w, h }, 10);
  if (!line || [...boxes, ...bodies].some((b) => crosses(line, b))) {
    if (clean) return Infinity;
    cost += CROSSED;
  }
  for (const b of soft) {
    if (cost >= most) return cost;
    if (meet(box, b, 4)) cost += ON_SOFT;
  }
  for (const l of lines) if (crosses(l, box) || (line && tangled(l, line))) cost += TANGLED;
  return cost;
}

function fit(o, half) {
  const { at, w, h, side = 1 } = o;
  const { body, run, rise } = wish(o, half);
  let best = null;
  for (const s of [side, -side]) {
    for (const [i, j, away] of PLACES) {
      const least = away + (s === side ? 0 : OVER);
      if (best && least >= best.cost) break;
      const x = s > 0 ? at.x + run + i * STEP : at.x - run - i * STEP - w;
      const y = at.y - rise - j * STEP - h;
      const cost = least + flaws(o, body, x, y, best ? best.cost - least : Infinity);
      if (cost < (best ? best.cost : Infinity)) best = { x, y, side: s, cost };
    }
  }
  return best;
}

/// What a window that is at { x, y } gives away there, as `place` counts it.
function worth(o, { x, y }) {
  const { run, rise } = wish(o, 0.45);
  const beside = x + o.w / 2 > o.at.x ? x - o.at.x - run : o.at.x - run - o.w - x;
  return Math.abs(beside) + Math.abs(o.at.y - rise - o.h - y) + flaws(o, bodyBox(o.at), x, y);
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

/// How often a window looks for a better place (s), and how much better it
/// must be to go there (px; on a screen less than FULL px across or high,
/// less by as much).
const LOOK = 0.25;
const BETTER = 170;
const FULL = 720;
const part = ({ left, right, top, bottom }) => Math.min(1, Math.min(right - left, bottom - top) / FULL);
/// How long a line may lie over somebody, for a window that need not be (s).
const LINE_OVER = 0.4;

/// One window as it goes along with its player: it stands still while they move
/// a little (the line follows them), and is pushed or pulled along when they
/// go farther. Where it cannot be any longer, it gets another place.
export class Callout {
  constructor() {
    this.clear();
  }

  clear() {
    this.pos = null; // where it is
    this.goal = null; // where it goes
    this.side = 1;
    this.looked = 0; // how long ago it looked for a better place (s)
    this.gone = 0; // how long there has been no room (s)
    this.crossed = 0; // how long its line has been over somebody (s)
    this.less = false; // smaller: there was no room for more
    this.more = 0; // how long there has been again (s)
  }

  /// The player comes close and pushes it before them, or goes off and pulls
  /// it along: how far it may be beside them, and over or under where it
  /// would best be (px, SLACK).
  leash({ at, area, w, h }) {
    const { run, rise } = wish({ at, area, h }, 0.45);
    const s = this.side;
    const from = s > 0 ? at.x + run : at.x - run - w;
    const level = at.y - rise - h;
    const k = part(area);
    const x = from + s * clamp((this.goal.x - from) * s, SLACK.near, SLACK.far * k);
    const y = level - clamp(level - this.goal.y, SLACK.under * k, SLACK.over * k);
    // (Where it is goes along by as much: it does not lag behind.)
    if (this.pos) this.pos = { x: this.pos.x + x - this.goal.x, y: this.pos.y + y - this.goal.y };
    this.goal = { x, y };
  }

  /// at: the player on the screen ({x, y, scale}), or null while they are not
  /// (on the way to the next one). boxes, bodies, soft, lines: as in place.
  /// nth: how large (windowSize); the first (0) is shown wherever there is
  /// room, the others where nothing is in the way. Returns { x, y, w, h,
  /// side }, or null.
  update(dt, { at, area, boxes, bodies = [], soft = [], lines = [], nth = 0 }) {
    const inside = at && at.x > area.left && at.x < area.right && at.y > area.top && at.y < area.bottom;
    const o = { at: inside ? at : { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 }, area, boxes, bodies, soft, lines, clean: nth > 0 };
    const size = () => Object.assign(o, windowSize(area.right - area.left, area.bottom - area.top, nth + (this.less ? 1 : 0)));
    const look = () => {
      size();
      return place({ ...o, side: this.side });
    };
    size();
    // (The body counts as a box: it is never covered.)
    const hard = [...boxes, ...bodies, ...(inside ? [bodyBox(at)] : [])];
    const free = (p) => {
      const r = { left: p.x, right: p.x + o.w, top: p.y, bottom: p.y + o.h };
      return r.left >= area.left + 4 && r.right <= area.right - 4 && r.top >= area.top + 4 && r.bottom <= area.bottom - 4 && !hard.some((b) => meet(r, b, 0));
    };
    if (this.goal && inside) this.leash(o);
    let stays = this.goal && free(this.goal);
    if (stays && nth) {
      const line = wire(o.at, { ...this.goal, w: o.w, h: o.h }, 10);
      this.crossed = line && !bodies.some((b) => crosses(line, b)) ? 0 : this.crossed + dt;
      if (this.crossed > LINE_OVER) stays = false;
    }
    this.looked += dt;
    if (!stays || this.looked > LOOK) {
      let next = look();
      let resized = false;
      if (!nth && !next && !this.less) {
        // Too tight: rather smaller than none, until there has been room for
        // a while.
        this.less = true;
        next = look();
        resized = this.less = !!next;
        this.more = 0;
      } else if (!nth && this.less) {
        this.less = false;
        const full = look();
        this.more = full ? this.more + this.looked : 0;
        if (this.more > 1.5) [next, resized] = [full, true];
        else this.less = true;
      }
      size();
      this.looked = 0;
      if (next && (!stays || resized || next.cost < worth({ ...o, clean: false }, this.goal) - BETTER * part(area))) {
        // To their other side it does not slide over them: it is there at once.
        if (next.side !== this.side) this.pos = null;
        this.goal = { x: next.x, y: next.y };
        this.side = next.side;
        this.crossed = 0;
        stays = true;
      }
    }
    this.gone = stays ? 0 : this.gone + dt;
    if (!stays) {
      if (this.gone > 0.4 || !this.pos || !free(this.pos)) this.pos = null;
    } else if (!this.pos || !free(this.pos)) {
      // Over something that has come up where it is: away at once.
      this.pos = { ...this.goal };
    } else {
      const k = 1 - Math.exp(-dt * 6);
      this.pos.x += (this.goal.x - this.pos.x) * k;
      this.pos.y += (this.goal.y - this.pos.y) * k;
    }
    return this.pos && { x: Math.round(this.pos.x), y: Math.round(this.pos.y), w: o.w, h: o.h, side: this.side };
  }
}

/// How long who has a window keeps it before somebody else may get it, how
/// long until the next new one, and until one who had none left gets another
/// (s). How often it may move at once before it had better go (s apart).
const KEEP = 3;
const NEXT = 0.3;
const AGAIN = 2;
const RESTLESS = 1.5;
/// How long the window stays when its player is out of the picture (s).
const AWAY = 0.5;
/// Someone who rushes over the picture faster than this (px/s: the camera
/// turns) gets no window, and has none for longer than RUSHING seconds.
const RUSH = 800;
const RUSHING = 0.15;

/// (See Callout.leash.)
const SLACK = { near: -8, far: 290, over: 330, under: -250 };

/// All the windows there are, one for each player who is shown: who gets one,
/// and where they go. As few changes as can be: what is shown stays.
export class Callouts {
  constructor() {
    this.all = new Map(); // id → { callout, born, seen, moved, rect, at }
    this.not = new Map(); // id → until when they get none
    this.at = new Map(); // id → { x, y, calm }: where they were, and since when they have not rushed
    this.t = 0;
    this.added = -Infinity;
  }

  has(id) {
    return this.all.has(id);
  }

  clear() {
    this.all.clear();
    this.not.clear();
    this.at.clear();
  }

  /// people: who could have one, the most important first: [{ id, at (on the
  /// screen, or null), hot: they are in the fight }]. The first `sure` of them
  /// have theirs before all others, and their bodies are never covered. n: how
  /// many at the most. away: the camera is still on its way to them. Returns
  /// those shown, [{ id, x, y, w, h, at, line }].
  update(dt, { people, sure = 2, n, area, boxes, away = false }) {
    this.t += dt;
    const { all, not, t } = this;
    const by = new Map(people.map((p, i) => [p.id, { ...p, i, sure: i < sure }]));
    const drop = (id, wait = 0) => {
      all.delete(id);
      if (wait) not.set(id, t + wait);
    };
    const was = this.at;
    this.at = new Map();
    for (const p of by.values()) {
      if (!p.at) continue;
      const q = was.get(p.id);
      const rush = !q || Math.hypot(p.at.x - q.x, p.at.y - q.y) > RUSH * dt;
      this.at.set(p.id, { x: p.at.x, y: p.at.y, calm: rush ? t : q.calm, rush: rush && q ? q.rush + dt : 0 });
    }
    for (const [id, w] of all) {
      const p = by.get(id);
      if (p && (p.at || away)) w.seen = t;
      if (!p || t - w.seen > AWAY || (!p.sure && this.at.get(id)?.rush > RUSHING)) drop(id);
    }
    for (const [id, until] of not) if (t > until) not.delete(id);
    // Who gets one: those who have, and the next on the list.
    const others = () => [...all].filter(([id]) => !by.get(id).sure);
    const cold = (id) => !by.get(id).hot && t - all.get(id).born > KEEP;
    for (const p of by.values()) {
      if (all.has(p.id) || (!p.at && !away) || (not.has(p.id) && p.i > 0)) continue;
      if (!p.sure && (t - this.added < NEXT || t - this.at.get(p.id).calm < RUSHING)) continue;
      if (all.size >= n) {
        // In whose place? One the fight can do without (for the first ones:
        // whoever is there).
        const rest = others();
        const out = rest.filter(([id]) => cold(id)).at(-1) || (p.sure && rest.at(-1));
        if (!out || (!p.sure && !p.hot)) continue;
        drop(out[0]);
      }
      all.set(p.id, { callout: new Callout(), born: t, seen: t, moved: -Infinity, rect: null, at: null });
      if (!p.sure) this.added = t;
    }
    // (Fewer than there are now: the least important go.)
    const least = () => others().at(-1)?.[0] ?? [...all.keys()].sort((a, b) => by.get(b).i - by.get(a).i)[0];
    while (all.size > n) drop(least());
    // Where: the first ones first, then as they came.
    const order = [...all].sort(([a, v], [b, w]) => (by.get(a).sure ? by.get(a).i : 9) - (by.get(b).sure ? by.get(b).i : 9) || v.born - w.born);
    const shown = [];
    const taken = [];
    const lines = [];
    const box = (r) => ({ left: r.x, right: r.x + r.w, top: r.y, bottom: r.y + r.h });
    const bodies = (self, yes) => people.filter((p) => p.id !== self && p.at && by.get(p.id).sure === yes && (yes || all.has(p.id))).map((p) => bodyBox(p.at));
    for (const [k, [id, w]] of order.entries()) {
      const p = by.get(id);
      const at = away ? null : p.at;
      if (!at && !away) {
        // (Out of the picture for a moment: the window waits.)
        if (w.rect && !taken.some((b) => meet(box(w.rect), b, 0))) {
          taken.push(box(w.rect));
          shown.push({ id, ...w.rect, at: null, line: null });
        }
        continue;
      }
      const later = order.slice(k + 1).map(([, v]) => v.rect).filter(Boolean).map(box);
      const nth = p.sure && p.i === 0 ? 0 : n > 3 ? 2 : 1;
      const r = w.callout.update(dt, { at, area, boxes: [...boxes, ...taken], bodies: bodies(id, true), soft: [...later, ...bodies(id, false)], lines, nth });
      // (Along with its player is no jump.)
      const moved = (q) => Math.hypot(r.x - w.rect.x - q.x, r.y - w.rect.y - q.y);
      const jumped = r && w.rect && moved({ x: 0, y: 0 }) > 30 && (!at || !w.at || moved({ x: at.x - w.at.x, y: at.y - w.at.y }) > 30);
      if (!r || (jumped && !p.sure && t - w.moved < RESTLESS)) {
        // No room, or no rest: none for a while.
        if (p.i > 0) drop(id, p.sure ? NEXT : AGAIN);
        else w.rect = null;
        continue;
      }
      if (jumped) w.moved = t;
      w.rect = r;
      w.at = at;
      const line = at && wire(at, r, at.scale < 14 ? RING : Math.min(40, at.scale * 0.34));
      if (line) lines.push(line);
      taken.push(box(r));
      shown.push({ id, ...r, at, line });
    }
    return shown;
  }
}

/// Around someone small there is a ring (px), and the line begins there; else
/// at their shoulder.
export const RING = 9;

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
