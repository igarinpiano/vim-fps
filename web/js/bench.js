// How many bots this browser carries (:bench): a match of the page's own, with
// more and more bots in it, worked out and drawn as fast as it goes.
//
// The work is the same everywhere: the match has a fixed seed and goes on by
// 1/60 s a frame, the camera flies the same way round, the picture has the
// same size and the settings are the defaults. It is not held up by the
// screen's refresh rate, so that a fast machine shows how fast it is.
//
// Whatever else the machine does at the same time only ever makes it slower.
// So all of it is done twice, and of the same frames the faster time counts.

import { OPTIONS } from './settings.js';
import { World, wrapAngle } from './world.js';

const SEED = 7;
const DT = 1 / 60;
/// What a frame may take (ms) at 60 a second.
export const BUDGET = 1000 / 60;
/// The picture (pixels).
export const SIZE = { w: 1280, h: 720 };
/// Frames measured for each number of bots, so many at a time (a picture is
/// only finished once somebody asks for a pixel of it), after so many steps
/// for the new ones to find their way.
const FRAMES = 60;
const BATCH = 3;
const WARM = 30;
/// It is over once frames take this many times too long, or with so many bots;
/// but there are so many steps to see at the least.
const OVER = 2.5;
const LEAST = 5;
const MOST = 3000;
/// The rest of the page gets a turn after so long (ms).
const TURN = 45;
/// What makes 1000 points: so many bots at 60 fps, even in the slowest
/// moments. (Not to be changed: points are compared.)
export const BOTS_REF = 100;

/// How many bots come next: by fives, and in a crowd by a tenth.
export function nextLevel(n) {
  return n + Math.max(5, Math.floor(n / 50) * 5);
}

const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);

/// One number of bots: what a frame took (ms), what the slowest tenth of them
/// did, and how much of it was working the match out. `took`: [{ ms, sim }].
export function sumUp(bots, took) {
  const all = took.map((t) => t.ms).sort((a, b) => a - b);
  const slowest = all.slice(-Math.max(1, Math.round(all.length / 10)));
  return { bots, ms: mean(all), slow: mean(slowest), sim: mean(took.map((t) => t.sim)) };
}

/// Without the bumps: each value the middle one of the five around it.
export function evened(values) {
  return values.map((_, i) => {
    const k = Math.min(2, i, values.length - 1 - i);
    return values.slice(i - k, i + k + 1).sort((a, b) => a - b)[k];
  });
}

/// More bots never take less time: what still says otherwise is averaged (each
/// run of falling values becomes their mean).
export function rising(values) {
  const runs = [];
  for (const x of values) {
    let run = { x, n: 1 };
    while (runs.length && runs[runs.length - 1].x > run.x) {
      const p = runs.pop();
      run = { x: (p.x * p.n + run.x * run.n) / (p.n + run.n), n: p.n + run.n };
    }
    runs.push(run);
  }
  return runs.flatMap((r) => Array(r.n).fill(r.x));
}

/// With how many bots the time (of: a level's 'ms' or 'slow') reaches the
/// budget: between two levels in proportion, past the last one by the way it
/// has gone.
export function carries(levels, of, budget = BUDGET) {
  if (!levels.length) return 0;
  const v = rising(evened(levels.map((l) => l[of])));
  const i = v.findIndex((ms) => ms > budget);
  if (i < 0) return (levels[v.length - 1].bots * budget) / v[v.length - 1];
  if (i === 0) return (levels[0].bots * budget) / v[0];
  const [a, b] = [levels[i - 1].bots, levels[i].bots];
  return a + ((b - a) * (budget - v[i - 1])) / (v[i] - v[i - 1]);
}

/// Frames a second with so many bots.
export function fpsAt(levels, bots) {
  if (!levels.length) return 0;
  const v = rising(evened(levels.map((l) => l.ms)));
  const i = levels.findIndex((l) => l.bots >= bots);
  if (i < 0) return (1000 * levels[levels.length - 1].bots) / Math.max(1e-6, v[v.length - 1] * bots);
  if (i === 0) return 1000 / v[0];
  const k = (bots - levels[i - 1].bots) / (levels[i].bots - levels[i - 1].bots);
  return 1000 / (v[i - 1] + (v[i] - v[i - 1]) * k);
}

/// What it comes to: { bots, smooth, fps, guess, score }. 1000 points for BOTS_REF
/// bots at 60 fps, even in the slowest moments; twice that for twice as much.
/// (The geometric mean: every part counts the same.)
export function result(levels) {
  const bots = carries(levels, 'ms');
  const smooth = carries(levels, 'slow');
  const fps = fpsAt(levels, BOTS_REF);
  // (Not come that far: by the way it has gone.)
  const guess = !levels.length || levels[levels.length - 1].bots < BOTS_REF;
  const parts = [bots / BOTS_REF, smooth / BOTS_REF, fps / 60];
  const score = Math.round(1000 * Math.cbrt(parts.reduce((a, p) => a * Math.max(1e-2, p), 1)));
  return { bots, smooth, fps, guess, score };
}

/// The settings everybody has at first.
const defaults = { get: (k) => OPTIONS[k].def };

/// The match as it is seen from above, by a camera that flies round it.
class Scene {
  constructor(renderer) {
    this.r = renderer;
    this.names = new Map();
    this.snaps = [];
    this.now = 0;
  }

  take(msgs) {
    for (const m of msgs) {
      if (m.t === 'welcome') {
        this.world = new World(m.map);
        this.specs = m.specs;
        this.r.buildMap(m.map);
        this.r.setHeld(null);
        this.r.setRing(null);
      } else if (m.t === 'snap') {
        const byId = (list) => new Map((list || []).map((p) => [p.id, p]));
        this.snaps.push({ t: this.now, players: byId(m.players), tanks: byId(m.tanks) });
        if (this.snaps.length > 5) this.snaps.shift();
        this.r.setGrenades(m.grenades || []);
      } else if (m.t === 'roster') {
        this.names = new Map(m.players.map((p) => [p.id, p.name]));
        for (const id of [...this.r.players.keys()]) if (!this.names.has(id)) this.r.removePlayer(id);
      } else if (m.t === 'pickups') this.r.setPickups(m.list);
      else if (m.t === 'shot') this.r.tracer(m.from, m.to, false, m.vel, this.specs.gravity);
      else if (m.t === 'shell') this.r.shell(m.from, m.to, m.vel, this.specs.gravity);
      else if (m.t === 'explode') this.r.explosion(m.pos);
    }
  }

  /// Between two snapshots, as in a match: 100 ms behind the newest.
  between(kind, turning) {
    const { snaps } = this;
    if (!snaps.length) return [];
    const t = this.now - 0.1;
    let i = snaps.length - 1;
    while (i > 0 && snaps[i - 1].t > t) i--;
    const [a, b] = [snaps[Math.max(0, i - 1)], snaps[i]];
    const k = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 1;
    return [...b[kind].values()].map((q) => {
      const p = a[kind].get(q.id);
      if (!p || p.alive !== q.alive) return q;
      const out = { ...q };
      for (const c of ['x', 'y', 'z']) out[c] = p[c] + (q[c] - p[c]) * k;
      for (const c of turning) out[c] = p[c] + wrapAngle(q[c] - p[c]) * k;
      return out;
    });
  }

  draw() {
    const { r } = this;
    for (const p of this.between('players', ['yaw', 'pitch'])) r.setPlayer(p.id, p, this.names.get(p.id));
    r.setTanks(this.between('tanks', ['yaw', 'aim', 'pitch']), this.specs.tank_hp, null, () => '戦車');
    r.updateEffects(DT);
    const a = this.now * 0.1;
    const [x, z] = [Math.cos(a) * 110, Math.sin(a) * 110];
    r.render({ x, y: this.world.height(x, z) + 26, z, yaw: Math.atan2(x, z), pitch: -0.32, fov: 80 }, { ads: 0, hide: true, bob: 0, kick: 0 });
  }
}

/// Of the same frames, measured twice, the faster ones.
export function faster(a, b) {
  return a.map((t, i) => (b[i].ms < t.ms ? b[i] : t));
}

/// Runs it on a canvas. `room` makes a match (LocalConnection.bench); `clock`
/// and `rest` (a turn for the page) are for the tests.
export class Bench {
  constructor(room, renderer, { clock = () => performance.now(), rest = aTurn } = {}) {
    Object.assign(this, { room, renderer, clock, rest });
    this.stopped = false;
    const gl = renderer.renderer.getContext();
    const pixel = new Uint8Array(4);
    this.finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  }

  stop() {
    this.stopped = true;
  }

  /// `at(bots, round)`: these come now, in the first round or the second;
  /// `each(levels, i)`: how they did (the i-th of all so far). Returns the
  /// levels, or null when it was stopped.
  async run({ at, each }) {
    const levels = [];
    const took = [];
    const tooLong = () => levels.length >= LEAST && levels.slice(-2).every((l) => l.ms > BUDGET * OVER);
    for (const round of [1, 2]) {
      const match = await this.begin();
      for (let i = 0, n = 0; round === 1 ? n <= MOST && !tooLong() : i < levels.length; i++, n = nextLevel(n)) {
        at(n, round);
        const now = await this.measure(match, n);
        if (!now) return null;
        took[i] = round === 1 ? now : faster(took[i], now);
        levels[i] = sumUp(n, took[i]);
        each(levels, i);
      }
      match.room.close();
    }
    return levels;
  }

  async begin() {
    const room = await this.room();
    const scene = new Scene(this.renderer);
    room.send({ t: 'join', name: 'bench', password: null, protocol: this.protocol, spectate: true });
    scene.take(room.step(DT));
    if (!scene.world) throw new Error('試合を始められません');
    return { room, scene };
  }

  /// What the frames take with so many bots: [{ ms, sim }], or null when it
  /// was stopped.
  async measure({ room, scene }, bots) {
    const { clock } = this;
    const step = () => {
      scene.now += DT;
      scene.take(room.step(DT));
    };
    room.crowd(bots);
    await this.rest();
    let turn = clock();
    const pause = async () => {
      if (clock() - turn < TURN) return;
      await this.rest();
      turn = clock();
    };
    for (let i = 0; i < WARM; i++) {
      step();
      await pause();
      if (this.stopped) return null;
    }
    // (What was put off meanwhile, such as the pictures of new names, is not
    // counted.)
    scene.draw();
    this.finish();
    const took = [];
    for (let i = 0; i < FRAMES; i += BATCH) {
      await pause();
      if (this.stopped) return null;
      const from = clock();
      let sim = 0;
      for (let k = 0; k < BATCH; k++) {
        const t = clock();
        step();
        sim += clock() - t;
        scene.draw();
      }
      this.finish();
      took.push({ ms: (clock() - from) / BATCH, sim: sim / BATCH });
    }
    return took;
  }
}

/// Lets the page show what was drawn, and take keys.
function aTurn() {
  return new Promise((done) => {
    const late = setTimeout(done, 500);
    requestAnimationFrame(() => {
      clearTimeout(late);
      setTimeout(done, 0);
    });
  });
}

/// All it takes: a match, and a canvas to draw it on.
export async function prepare(canvas) {
  const [{ LocalConnection, PROTOCOL }, { Renderer }] = await Promise.all([import('./net.js'), import('./render.js')]);
  const renderer = new Renderer(canvas, defaults, SIZE);
  const bench = new Bench(() => LocalConnection.bench(SEED), renderer);
  bench.protocol = PROTOCOL;
  return bench;
}

/// What it ran on: the browser, the graphics chip, how many cores.
export function machine(gl, nav = navigator) {
  const out = [];
  const ua = nav.userAgent || '';
  const named = [
    [/Edg\/(\d+)/, 'Edge'],
    [/OPR\/(\d+)/, 'Opera'],
    [/Firefox\/(\d+)/, 'Firefox'],
    [/(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
    [/Version\/(\d+).*Safari/, 'Safari'],
  ].find(([re]) => re.test(ua));
  if (named) out.push(`${named[1]} ${ua.match(named[0])[1]}`);
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    out.push(chip(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
  } catch {
    // Kept to itself.
  }
  if (nav.hardwareConcurrency) out.push(`${nav.hardwareConcurrency} コア`);
  return out.filter(Boolean).join(' · ');
}

/// "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)" is an
/// Apple M2.
export function chip(name) {
  const s = String(name || '');
  // Firefox keeps it to itself: every chip of Apple's is an "Apple M1, or
  // similar" there, an M4 too. Then only of what kind it is.
  if (/, or similar$/.test(s)) {
    const kinds = [[/Apple M\d/, 'Apple Silicon'], [/Intel/, 'Intel'], [/NVIDIA|GeForce/, 'NVIDIA'], [/AMD|Radeon/, 'AMD'], [/Apple/, 'Apple GPU']];
    return (kinds.find(([re]) => re.test(s)) || [])[1] || '';
  }
  const m = s.match(/^ANGLE \((.*)\)$/);
  if (!m) return s;
  const part = m[1].split(', ')[1] || m[1];
  return part
    .replace(/^ANGLE \w+ Renderer: /, '')
    .replace(/ \(0x[0-9a-f]+\)/gi, '')
    .replace(/ (Direct3D|OpenGL|Vulkan|vs_).*$/, '')
    .trim();
}

// ---------------------------------------------------------------- the graph

const LINES = [7.5, 15, 30, 60, 120, 240, 480, 960, 1920];
const M = { left: 54, right: 52, top: 14, bottom: 34 };

/// Where things are in a graph of w by h: frames a second (each line is twice
/// the one below) over the number of bots.
export function layout(levels, w, h) {
  const all = levels.flatMap((l) => [1000 / l.ms, 1000 / l.slow]);
  const low = LINES.filter((v) => v <= Math.min(30, ...all)).pop() ?? LINES[0];
  const high = LINES.find((v) => v >= Math.max(120, ...all)) ?? LINES[LINES.length - 1];
  const last = levels.length ? levels[levels.length - 1].bots : 0;
  const step = [5, 10, 20, 50, 100, 200, 500].find((s) => Math.max(20, last) / s <= 6) || 1000;
  const most = Math.max(20, last);
  const x = (n) => M.left + ((w - M.left - M.right) * n) / most;
  const y = (fps) => {
    const k = Math.log2(Math.max(low, Math.min(high, fps)) / low) / Math.log2(high / low);
    return h - M.bottom - (h - M.top - M.bottom) * k;
  };
  const across = [];
  for (let n = 0; n <= most; n += step) across.push(n);
  return { x, y, w, h, across, up: LINES.filter((v) => v >= low && v <= high) };
}

const f1 = (n) => n.toFixed(1);

/// The graph as SVG. `at`: the level under the cursor (its number), `end`:
/// the result, once there is one.
export function graph(levels, { w = 640, h = 300, at = null, end = null } = {}) {
  const g = layout(levels, w, h);
  const [l, r, b] = [M.left, w - M.right, h - M.bottom];
  const text = (x, y, s, cls = '', anchor = 'start') => `<text x="${f1(x)}" y="${f1(y)}" class="${cls}" text-anchor="${anchor}">${s}</text>`;
  let out = '';
  // (Low as it is, only every other line has its number.)
  const tight = g.y(30) - g.y(60) < 14;
  for (const v of g.up) {
    if (v !== 60) out += `<path class="grid" d="M${l} ${f1(g.y(v))}H${r}"/>`;
    // (What matters is where it comes under 60.)
    if (v === 60) out += `<path class="limit" d="M${l} ${f1(g.y(v))}H${r}"/>${text(l - 8, g.y(v) + 4, '60 fps', 'name', 'end')}`;
    else if (Number.isInteger(v) && !(tight && Math.log2(v / 60) % 2)) out += text(l - 8, g.y(v) + 4, v, 'tick', 'end');
  }
  for (const n of g.across) out += text(g.x(n), b + 16, n, 'tick', 'middle');
  out += text((l + r) / 2, h - 2, 'bot の数', 'tick', 'middle');
  if (levels.length) {
    const line = (of) => levels.map((v) => `${f1(g.x(v.bots))} ${f1(g.y(1000 / v[of]))}`);
    const [mid, slow] = [line('ms'), line('slow')];
    out += `<path class="band" d="M${mid.join('L')}L${[...slow].reverse().join('L')}Z"/>`;
    out += `<path class="slow" d="M${slow.join('L')}"/><path class="line" d="M${mid.join('L')}"/>`;
    const last = levels[levels.length - 1];
    // Their names beside them: one under the other, and over the numbers
    // along the bottom.
    const ys = Math.min(b, Math.max(g.y(1000 / last.slow), g.y(1000 / last.ms) + 15));
    const ym = Math.min(g.y(1000 / last.ms), ys - 15);
    out += text(g.x(last.bots) + 6, ym + 3, '平均', 'name') + text(g.x(last.bots) + 6, ys + 3, '遅い時', 'name');
  }
  const cur = at == null ? null : levels[at];
  if (cur) {
    const x = f1(g.x(cur.bots));
    out += `<path class="cursor" d="M${x} ${M.top}V${b}"/><circle class="dot" cx="${x}" cy="${f1(g.y(1000 / cur.ms))}" r="4"/><circle class="dot thin" cx="${x}" cy="${f1(g.y(1000 / cur.slow))}" r="4"/>`;
  }
  if (end && end.bots >= 1 && end.bots <= (levels[levels.length - 1] || { bots: 0 }).bots) {
    const [x, y] = [g.x(end.bots), g.y(60)];
    const right = x < w * 0.7;
    // (Beside the cursor, when that is just there.)
    const c = cur ? g.x(cur.bots) : x;
    const by = right && c >= x && c < x + 50 ? c - x + 7 : 9;
    out += `<circle class="dot" cx="${f1(x)}" cy="${f1(y)}" r="5"/>${text(x + (right ? by : -9), y - 9, `${Math.floor(end.bots)} 体`, 'mark', right ? 'start' : 'end')}`;
  }
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="bot の数とフレームレート">${out}</svg>`;
}

const fpsOf = (ms) => (ms >= 100 ? (1000 / ms).toFixed(1) : String(Math.round(1000 / ms)));

/// One level in words.
export function told(l) {
  return `bot ${l.bots} 体: 平均 ${fpsOf(l.ms)} fps · 遅い時 ${fpsOf(l.slow)} fps · 1 フレーム ${f1(l.ms)} ms (試合の計算 ${f1(l.sim)}、描画 ${f1(Math.max(0, l.ms - l.sim))})`;
}

/// Frames a second with BOTS_REF bots.
export const rough = (end) => `${end.guess ? '約 ' : ''}${Math.round(end.fps)}`;

/// All of it as rows, the names first.
export function table(levels) {
  return [['bot', '平均 fps', '遅い時 fps', '1 フレーム ms', '計算 ms', '描画 ms'], ...levels.map((l) => [String(l.bots), fpsOf(l.ms), fpsOf(l.slow), f1(l.ms), f1(l.sim), f1(Math.max(0, l.ms - l.sim))])];
}

/// How it reads when it is passed on.
export function report(end, on, version) {
  return [
    `vim-fps ベンチマーク (ブラウザー) v${version}`,
    `総合スコア ${end.score}`,
    `60 fps を保てる bot: ${Math.floor(end.bots)} 体 (遅い時でも ${Math.floor(end.smooth)} 体) · bot ${BOTS_REF} 体で ${rough(end)} fps`,
    `${on} · ${SIZE.w}×${SIZE.h}`,
  ].join('\n');
}
