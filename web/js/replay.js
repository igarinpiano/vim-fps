// Replays: a file that a host wrote (`vimfps host --replay`), read and played
// back. What is in it: crates/vimfps-core/src/replay.rs.
//
// The player stands in for the connection to a host (net.js): it says what a
// host says to somebody who watches, so the page shows a replay as it shows a
// match. Only the time is its own: it stops, runs faster or slower, and goes
// to wherever one likes.

const MAGIC = 'VFREPLAY';
const FORMAT = 1;
const PART = { header: 1, events: 2, states: 3 };
export const SUFFIX = '.vfreplay';
/// As fast and as slow as it goes.
export const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 4, 8];
/// How many blocks are kept unpacked.
const KEPT = 6;

const text = new TextDecoder();

/// Whether a file is one, by how it begins (its name may have been changed).
export async function isReplay(blob) {
  const head = new Uint8Array(await blob.slice(0, MAGIC.length).arrayBuffer());
  return text.decode(head) === MAGIC;
}

async function unzip(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/// Whole numbers as the host writes them (Nums in replay.rs).
class Numbers {
  constructor(bytes) {
    this.b = bytes;
    this.i = 0;
  }

  get() {
    let z = 0;
    let by = 1;
    let b;
    do {
      if (this.i >= this.b.length) throw new Error('途中で切れています');
      b = this.b[this.i++];
      z += (b & 127) * by;
      by *= 128;
    } while (b & 128);
    return z % 2 ? -(z + 1) / 2 : z / 2;
  }

  steps(n) {
    const out = new Float64Array(n);
    let v = 0;
    for (let i = 0; i < n; i++) out[i] = v += this.get();
    return out;
  }

  bends(n) {
    const out = new Float64Array(n);
    let v = 0;
    let step = 0;
    for (let i = 0; i < n; i++) {
      step += this.get();
      out[i] = v += step;
    }
    return out;
  }

  /// `n` of them in runs, each named before how long it is.
  runs(n) {
    const out = new Uint32Array(n);
    for (let i = 0; i < n; ) {
      const v = this.get();
      const len = this.get();
      out.fill(v, i, i + len);
      i += Math.max(1, len);
    }
    return out;
  }
}

/// 'ring.x' → ['ring', 'x'], 'x' → [null, 'x'].
const pathOf = (path) => (path.includes('.') ? path.split('.') : [null, path]);

/// Puts a value there in an object.
function put(o, [outer, key], v) {
  if (outer === null) o[key] = v;
  else (o[outer] ??= {})[key] = v;
}

/// The columns of one kind of thing, and what a row of them says.
class Table {
  constructor(kind, none, words) {
    this.kind = kind;
    kind.at ??= { cols: kind.cols.map(([path, by]) => [pathOf(path), by]), words: kind.words.map((g) => g.map(pathOf)) };
    this.none = none;
    this.words = words;
  }

  read(r, n) {
    const how = this.kind.cols;
    this.nums = how.map(() => (this.even ? r.steps(n) : r.bends(n)));
    this.said = this.kind.words.map(() => r.runs(n));
    return this;
  }

  row(i, o) {
    const { cols, words } = this.kind.at;
    for (let c = 0; c < cols.length; c++) {
      const v = this.nums[c][i];
      if (v !== this.none) put(o, cols[c][0], v / cols[c][1]);
    }
    for (let g = 0; g < words.length; g++) {
      const say = this.words[this.said[g][i]];
      for (let k = 0; k < say.length; k++) if (say[k] !== null || words[g][k][0] === null) put(o, words[g][k], say[k]);
    }
    return o;
  }
}

/// The states of a block, unpacked. It takes a while with many in it: `rest`
/// is waited for in between.
async function readStates(bytes, layout, from, rest) {
  const len = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
  const r = new Numbers(bytes.subarray(4, 4 + len));
  const words = JSON.parse(text.decode(bytes.subarray(4 + len)));
  const count = r.get();
  const times = r.bends(count).map((t) => t + from);
  const kinds = {};
  for (const kind of layout.kinds) {
    const all = [];
    for (let n = r.get(); n > 0; n--) {
      const id = r.get();
      // When they are there: the row of theirs at each moment, or -1.
      const at = new Int32Array(count).fill(-1);
      let there = r.get() === 1;
      let rows = 0;
      for (let i = 0; i < count; there = !there) {
        const run = r.get();
        for (let k = 0; k < run; k++, i++) if (there) at[i] = rows++;
        if (!run) break;
      }
      all.push({ id, at, table: new Table(kind, layout.none, words).read(r, rows) });
      await rest();
    }
    kinds[kind.name] = all;
  }
  const told = [];
  for (const kind of layout.tables) {
    const n = r.get();
    const t = r.steps(n);
    const table = new Table(kind, layout.none, words);
    table.even = true;
    table.read(r, n);
    for (let i = 0; i < n; i++) told.push([t[i] + from, table.row(i, { t: kind.name })]);
    await rest();
  }
  return { times, kinds, told };
}

/// The lists that come as what is new and gone, whole again.
function wholeLists(events) {
  const roster = new Map();
  const pickups = new Map();
  const fill = (map, list) => list.forEach((x) => map.set(x.id, x));
  return events.map(([at, m]) => {
    if (m.t === 'roster') {
      roster.clear();
      fill(roster, m.players);
    } else if (m.t === 'pickups') {
      pickups.clear();
      fill(pickups, m.list);
    } else if (m.t === 'roster+') {
      m.gone.forEach((id) => roster.delete(id));
      fill(roster, m.new);
      return [at, { t: 'roster', players: m.order.map((id) => roster.get(id)).filter(Boolean) }];
    } else if (m.t === 'pickups+') {
      m.gone.forEach((id) => pickups.delete(id));
      fill(pickups, m.new);
      return [at, { t: 'pickups', list: [...pickups.values()] }];
    }
    return [at, m];
  });
}

/// The last place in a sorted list whose value is at most `v` (-1: none).
function lastUpTo(list, v, of = (x) => x) {
  let a = 0;
  let b = list.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (of(list[m]) <= v) a = m + 1;
    else b = m;
  }
  return a - 1;
}

/// A replay: what there is in the file, a block at a time.
export class Replay {
  /// From a file's bytes. A file that breaks off (the host was shut off, or
  /// is still writing) is one as far as it goes.
  static async open(bytes) {
    const all = new Uint8Array(bytes);
    if (text.decode(all.subarray(0, MAGIC.length)) !== MAGIC) throw new Error('リプレイのファイルではありません');
    const view = new DataView(all.buffer, all.byteOffset, all.byteLength);
    let header = null;
    let events = null;
    const blocks = [];
    for (let i = MAGIC.length; i + 5 <= all.length; ) {
      const what = all[i];
      const len = view.getUint32(i + 1, true);
      if (i + 5 + len > all.length) break;
      const part = all.subarray(i + 5, i + 5 + len);
      i += 5 + len;
      if (what === PART.header) header = JSON.parse(text.decode(await unzip(part)));
      else if (what === PART.events) events = part;
      else if (what === PART.states && events) {
        blocks.push({ events, states: part });
        events = null;
      }
    }
    if (!header) throw new Error('ファイルが壊れています');
    if (header.format > FORMAT) throw new Error('新しい版の vim-fps で作られたリプレイです。ページを読み込み直してください');
    // What is said is little, and all of it is wanted at once: for the marks
    // on the line.
    await Promise.all(blocks.map(async (b) => Object.assign(b, JSON.parse(text.decode(await unzip(b.events))))));
    if (!blocks.length) throw new Error('まだ何も記録されていません');
    return new Replay(header, blocks);
  }

  constructor(header, blocks) {
    this.header = header;
    this.blocks = blocks;
    this.length = blocks[blocks.length - 1].to;
    const of = (t) => blocks.flatMap((b) => b.events.filter(([, m]) => m.t === t));
    /// Who fell when: [ms, { killer, victim, … }].
    this.kills = of('kill');
    this.end = of('match_end')[0] || null;
    /// What the host set for everyone, from when: [ms, words of `:set`].
    this.shared = [[0, header.welcome.shared || []], ...of('shared').map(([t, m]) => [t, m.set])];
    this.names = new Map();
    for (const [, m] of [...of('roster'), ...of('roster+')]) for (const p of m.players || m.new) this.names.set(p.id, p);
  }

  /// The block that a time is in.
  blockAt(t) {
    return Math.max(0, lastUpTo(this.blocks, t, (b) => b.from));
  }

  /// A block, unpacked: { times, kinds, told: [[ms, message]] }.
  async load(i) {
    const b = this.blocks[i];
    b.open ??= (async () => {
      let since = performance.now();
      // (Not longer than a frame can wait.)
      const rest = async () => {
        if (performance.now() - since < 5) return;
        await new Promise((go) => setTimeout(go));
        since = performance.now();
      };
      const s = await readStates(await unzip(b.states), this.header.layout, b.from, rest);
      const rank = (m) => (m.t === 'shot' ? 0 : m.t === 'hit' ? 1 : 2);
      const told = [...s.told, ...wholeLists(b.events)];
      told.sort((x, y) => x[0] - y[0] || rank(x[1]) - rank(y[1]));
      b.ready = { from: b.from, times: s.times, kinds: s.kinds, told };
      return b.ready;
    })();
    b.used = performance.now();
    const old = this.blocks.filter((x) => x.ready).sort((x, y) => y.used - x.used);
    for (const x of old.slice(KEPT)) x.open = x.ready = null;
    return b.open;
  }

  /// The same, if it is there already.
  ready(i) {
    const b = this.blocks[i];
    if (b && b.ready) b.used = performance.now();
    return (b && b.ready) || null;
  }
}

/// How everything was at the moment `i` of an unpacked block.
export function momentOf(block, i) {
  const list = (kind) => {
    const out = [];
    for (const e of block.kinds[kind] || []) if (e.at[i] >= 0) out.push(e.table.row(e.at[i], { id: e.id }));
    return out;
  };
  const [match] = list('match');
  delete match.id;
  return { ...match, players: list('players'), tanks: list('tanks'), grenades: list('grenades') };
}

export class ReplayPlayer {
  /// onmessage: what a host would say. onjump: the time is another now, and
  /// what was on the way (bullets, marks) is not of it. onkill: it is that of
  /// this kill, a little before it.
  constructor(replay) {
    this.replay = replay;
    this.onmessage = () => {};
    this.onclose = () => {};
    this.onjump = () => {};
    this.onkill = () => {};
    this.stats = { bytesIn: 0, bytesOut: 0, msgsIn: 0, msgsOut: 0, kind: 'リプレイ', url: null };
    /// Where it is (ms).
    this.at = 0;
    this.playing = true;
    this.speed = 1;
    /// The time of the things in the match (ms): it only ever goes on, and a
    /// jump puts what was before it far behind.
    this.flow = 0;
    /// How long it has played (s), as whoever watches counts.
    this.watched = 0;
    this.shown = null;
    this.goal = null;
    this.closed = false;
  }

  get length() {
    return this.replay.length;
  }

  get over() {
    return this.at >= this.length;
  }

  /// (Nobody is there to hear it.)
  send() {}

  close() {
    this.closed = true;
  }

  /// A block, unpacked. One that cannot be: this is the end of it.
  async block(i) {
    try {
      return await this.replay.load(i);
    } catch (e) {
      if (!this.closed) this.onclose(`ファイルが壊れています (${showTime(this.replay.blocks[i].from)} から): ${e.message || e}`);
      this.closed = true;
      return null;
    }
  }

  /// The one after it, so that it is there in time. (If it is broken, that is
  /// said when one comes to it: what is before it, and after, can be seen.)
  ahead(i) {
    if (i + 1 < this.replay.blocks.length) this.replay.load(i + 1).catch(() => {});
  }

  say(m) {
    this.stats.msgsIn += 1;
    this.onmessage(m);
  }

  start() {
    this.say(this.replay.header.welcome);
    return this.seek(0);
  }

  /// To a time (ms). What was asked for last counts.
  async seek(to) {
    const goal = { to: Math.max(0, Math.min(this.length, to)) };
    this.goal = goal;
    const i = this.replay.blockAt(goal.to);
    const block = await this.block(i);
    if (!block || this.closed || this.goal !== goal) return;
    this.goal = null;
    this.at = goal.to;
    this.flow += 60000;
    this.shown = null;
    this.onjump();
    // Who is in it and what lies about, by then.
    const last = {};
    for (const [t, m] of block.told) {
      if (t > this.at) break;
      if (m.t === 'roster' || m.t === 'pickups') last[m.t] = m;
    }
    for (const m of Object.values(last)) this.say(m);
    if (this.replay.shared.length > 1) this.say({ t: 'shared', set: this.replay.shared[lastUpTo(this.replay.shared, this.at, (x) => x[0])][1] });
    this.show();
    const { end } = this.replay;
    if (end && end[0] <= this.at) this.say(end[1]);
    this.ahead(i);
  }

  /// The moment in time, and the one after it.
  moments(i = this.replay.blockAt(this.at)) {
    const block = this.replay.ready(i);
    if (!block) return null;
    const n = Math.max(0, lastUpTo(block.times, this.at));
    return { i, n, block };
  }

  /// Says how everything is now, if that is news.
  show(dt = 0) {
    const m = this.moments();
    if (!m) return;
    const { i, n, block } = m;
    if (this.shown && this.shown.i === i && this.shown.n === n) return;
    const state = (b, k) => ({ at: b.times[k], ...momentOf(b, k) });
    // (What was the next one is this one now, as a rule.)
    const was = this.shown;
    const now = was && was.next && was.next.at === block.times[n] ? was.next : state(block, n);
    const after = this.replay.ready(i + 1);
    const next = n + 1 < block.times.length ? state(block, n + 1) : after && after.times.length ? state(after, 0) : null;
    this.shown = { i, n, now, next };
    const { at, ...what } = now;
    this.say({ t: 'snap', intermission: null, me: null, watching: true, ...what, dt });
  }

  /// The two moments around now, for drawing in between: { a, b, k }.
  pair() {
    if (!this.shown) return null;
    const { now, next } = this.shown;
    now.of ??= asMaps(now);
    if (!next) return { a: now.of, b: now.of, k: 0 };
    next.of ??= asMaps(next);
    return { a: now.of, b: next.of, k: Math.max(0, Math.min(1, (this.at - now.at) / Math.max(1, next.at - now.at))) };
  }

  /// A frame of `dt` seconds. Returns how much of the match went by (s).
  advance(dt) {
    if (this.goal || this.closed || !this.playing) return 0;
    if (this.over) {
      this.playing = false;
      return 0;
    }
    this.watched += dt;
    const from = this.at;
    const to = Math.min(this.length, from + dt * 1000 * this.speed);
    const first = this.replay.blockAt(from);
    const last = this.replay.blockAt(to);
    for (let i = first; i <= last; i++) {
      if (this.replay.ready(i)) continue;
      // Not unpacked yet: it stands still that long.
      this.block(i);
      return 0;
    }
    this.ahead(last);
    this.at = to;
    this.flow += to - from;
    for (let i = first; i <= last; i++) {
      const { told } = this.replay.ready(i);
      for (let k = lastUpTo(told, from, (x) => x[0]) + 1; k < told.length && told[k][0] <= to; k++) {
        // (The lists at the start of a block are those there were.)
        if (told[k][0] > from) this.say(told[k][1]);
        if (this.closed || this.goal) return 0;
      }
    }
    this.show((to - from) / 1000);
    return (to - from) / 1000;
  }

  /// On or off. From the end: from the start again.
  toggle() {
    if (this.over && !this.playing) {
      this.playing = true;
      return this.seek(0);
    }
    this.playing = !this.playing;
    return undefined;
  }

  /// So many steps faster (or slower).
  faster(n) {
    const i = SPEEDS.indexOf(this.speed);
    this.speed = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + n))];
  }

  /// So many moments (a 60th of a second each) on or back, and stop there.
  async step(n) {
    this.playing = false;
    const m = this.moments();
    if (!m) return;
    let { i } = m;
    let k = m.n + n;
    let block = m.block;
    while (k >= block.times.length && i + 1 < this.replay.blocks.length) {
      k -= block.times.length;
      block = await this.block(++i);
      if (!block) return;
    }
    while (k < 0 && i > 0) {
      block = await this.block(--i);
      if (!block) return;
      k += block.times.length;
    }
    await this.seek(block.times[Math.max(0, Math.min(block.times.length - 1, k))]);
  }

  /// To the next kill (or so many before), a little earlier than it.
  async kill(n) {
    const { kills } = this.replay;
    // (Where one is after going to a kill is before it: that one is not the
    // next. And going back from there, a moment later, is to the one before.)
    const here = this.at + BEFORE + 1;
    const i = n > 0 ? lastUpTo(kills, here, (x) => x[0]) + n : lastUpTo(kills, this.at + 500, (x) => x[0]) + 1 + n;
    const [t, m] = kills[Math.max(0, Math.min(kills.length - 1, i))] || [];
    if (t == null) return;
    await this.seek(t - BEFORE);
    // (Unless something else has been asked for since.)
    if (!this.goal && !this.closed && this.at === Math.max(0, t - BEFORE)) this.onkill(m);
  }

  /// Who hit whom in the last `ms`: [[how long ago (ms), { attacker, victim }]].
  hits(ms) {
    const i = this.replay.blockAt(this.at);
    const told = [i - 1, i].flatMap((k) => this.replay.ready(k)?.told || []);
    return told.filter(([t, m]) => m.t === 'hit' && t <= this.at && t > this.at - ms).map(([t, m]) => [this.at - t, m]);
  }
}

/// How long before a kill one is taken to it (ms).
const BEFORE = 2000;

function asMaps(m) {
  return {
    t: m.at,
    players: new Map(m.players.map((p) => [p.id, p])),
    tanks: new Map(m.tanks.map((t) => [t.id, t])),
  };
}

/// '3:20', '1:02:03', '200' (seconds) → ms, or null.
export function parseTime(s) {
  const parts = String(s).trim().split(':');
  if (parts.length > 3 || !parts.every((p, i) => (i === parts.length - 1 ? /^\d+(\.\d+)?$/ : /^\d+$/).test(p))) return null;
  return Math.round(parts.reduce((a, p) => a * 60 + Number(p), 0) * 1000);
}

/// ms → '3:20'.
export function showTime(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
