// Replays, as the page reads them (web/js/replay.js): a sample that a host
// wrote comes back as it was there, and the time in it goes wherever one likes.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Replay, ReplayPlayer, SPEEDS, isReplay, momentOf, parseTime, showTime } from '../../web/js/replay.js';

const dir = new URL('./replays/', import.meta.url);
const bytes = readFileSync(new URL('format-1.vfreplay', dir));
const there = JSON.parse(readFileSync(new URL('format-1.json', dir), 'utf8'));

/// A player at the start of the sample, and what it has said.
async function begin(data = bytes) {
  const p = new ReplayPlayer(await Replay.open(data));
  const said = [];
  p.onmessage = (m) => said.push(m);
  p.onjump = () => said.push({ t: 'jump' });
  await p.start();
  return { p, said, last: (t) => said.filter((m) => m.t === t).at(-1) };
}

/// Lets it play so many frames of a 60th of a second. (While a block is being
/// unpacked it stands: such a frame does not count, however busy the machine.)
async function run(p, frames) {
  for (let i = 0; i < frames && p.playing; ) {
    if (p.advance(1 / 60) > 0) i++;
    await new Promise((go) => setImmediate(go));
  }
}

test('what the host wrote comes back as it was, to the last digit', async () => {
  const r = await Replay.open(bytes);
  assert.equal(r.header.server, '見本');
  assert.equal(r.header.welcome.t, 'welcome');
  assert.ok(r.header.welcome.map.half > 0);
  const all = [];
  for (let i = 0; i < r.blocks.length; i++) {
    const b = await r.load(i);
    for (let k = 0; k < b.times.length; k++) all.push([b, k]);
  }
  let seen = 0;
  for (const was of there) {
    const m = momentOf(...all[was.tick]);
    assert.equal(m.left, was.left);
    assert.equal(m.ring.r, was.ring);
    const pick = (o, like) => Object.fromEntries(Object.keys(like).map((k) => [k, o[k]]));
    assert.deepEqual(m.players.map((p, i) => pick(p, was.players[i])), was.players);
    assert.deepEqual(m.tanks.map((t, i) => pick(t, was.tanks[i])), was.tanks);
    seen += was.players.length;
  }
  assert.ok(seen > 50, `${seen}`);
});

test('played through, it says what a host says to somebody who watches', async () => {
  const { p, said, last } = await begin();
  assert.deepEqual(said.slice(0, 2).map((m) => m.t), ['welcome', 'jump']);
  await run(p, 3000);
  assert.ok(p.over && !p.playing);
  const n = (t) => said.filter((m) => m.t === t).length;
  assert.ok(n('snap') > 700 && n('shot') > 50, `${n('snap')} ${n('shot')}`);
  assert.equal(n('match_end'), 1);
  const kills = there.at(-1).kills;
  assert.equal(n('kill'), kills);
  assert.equal(p.replay.kills.length, kills);
  // The lists have grown together from their changes.
  assert.equal(last('roster').players.reduce((a, q) => a + q.kills, 0), kills);
  assert.equal(last('pickups').list.length, there.at(-1).lying);
  const snap = last('snap');
  assert.equal(snap.watching, true);
  assert.equal(snap.me, null);
  assert.ok(snap.intermission > 0);
});

test('stopped, nothing moves; a moment on or back is one tick', async () => {
  const { p, said } = await begin();
  await run(p, 200);
  p.toggle();
  const at = p.at;
  const n = said.length;
  assert.equal(p.advance(1 / 60), 0);
  assert.equal(p.at, at);
  assert.equal(said.length, n);
  const tick = () => p.pair().a.t;
  const was = tick();
  await p.step(1);
  assert.ok(tick() > was && tick() - was <= 18, `${was} ${tick()}`);
  assert.equal(p.at, tick());
  assert.equal(p.pair().k, 0);
  await p.step(-1);
  assert.equal(tick(), was);
  // Over the edge of a block, and not past the start.
  await p.seek(5010);
  await p.step(-3);
  assert.ok(p.at < 5000 && p.at > 4900, `${p.at}`);
  await p.seek(0);
  await p.step(-5);
  assert.equal(p.at, p.replay.blocks[0].from === 0 ? p.pair().a.t : p.at);
});

test('at any time it is the same, whichever way one came there', async () => {
  const at = async (go) => {
    const { p, last } = await begin();
    await go(p);
    const { dt, ...snap } = last('snap');
    return { snap, roster: last('roster'), pickups: last('pickups').list.length };
  };
  const to = 9000;
  const straight = await at((p) => p.seek(to));
  const round = await at(async (p) => {
    await p.seek(14000);
    await p.seek(3000);
    await p.seek(to);
  });
  const played = await at(async (p) => {
    p.speed = 8;
    while (p.at < to - 200) await run(p, 1);
    p.playing = false;
    await p.seek(to);
  });
  assert.deepEqual(round, straight);
  assert.deepEqual(played, straight);
});

test('what is asked for last counts', async () => {
  const { p } = await begin();
  const all = [2000, 13000, 7000].map((t) => p.seek(t));
  await Promise.all(all);
  assert.equal(p.at, 7000);
  await p.seek(-5);
  assert.equal(p.at, 0);
  await p.seek(1e9);
  assert.equal(p.at, p.length);
  // From the end, on: from the start again.
  p.playing = false;
  await p.toggle();
  assert.equal(p.at, 0);
  assert.ok(p.playing);
});

test('from kill to kill', async () => {
  const { p } = await begin();
  const [a, b] = [3000, 6500];
  p.replay.kills = [a, b, 11000].map((t) => [t, { killer: 1, victim: 2 }]);
  await p.kill(1);
  assert.equal(p.at, a - 2000);
  await p.kill(1);
  assert.equal(p.at, b - 2000);
  // A moment later, back is to the one before; long after it, to itself.
  p.at += 400;
  await p.kill(-1);
  assert.equal(p.at, a - 2000);
  await p.seek(b + 1000);
  await p.kill(-1);
  assert.equal(p.at, b - 2000);
  await p.kill(999);
  assert.equal(p.at, p.replay.kills.at(-1)[0] - 2000);
});

test('who was at it with whom, just before a time; and whose kill it is', async () => {
  const { p } = await begin();
  const of = [];
  p.onkill = (m) => of.push(m);
  await p.kill(1);
  assert.equal(of.length, 1);
  assert.equal(of[0], p.replay.kills[0][1]);
  // (Every hit there was, by playing up to there.)
  const all = [];
  const q = (await begin()).p;
  q.onmessage = (m) => m.t === 'hit' && all.push([q.at, m.attacker, m.victim]);
  await run(q, 600);
  await p.seek(q.at);
  const near = p.hits(6000);
  assert.ok(near.length > 5 && near.every(([ago]) => ago >= 0 && ago < 6000));
  assert.deepEqual(near.map(([, m]) => [m.attacker, m.victim]), all.filter(([t]) => t > q.at - 6000 + 20).map(([, a, v]) => [a, v]).slice(-near.length));
  // Asked for something else meanwhile: it is not that kill's time.
  const one = p.kill(1);
  await p.seek(0);
  await one;
  assert.equal(of.length, 1);
});

test('faster and slower', async () => {
  const { p, said } = await begin();
  p.faster(1);
  assert.equal(p.speed, 2);
  const gone = p.advance(0.05);
  assert.ok(Math.abs(gone - 0.1) < 1e-9);
  p.faster(99);
  assert.equal(p.speed, SPEEDS.at(-1));
  // Wound on as fast as it goes, nothing is left out.
  await p.seek(0);
  const n = said.length;
  await run(p, 400);
  assert.ok(p.over);
  const shots = said.slice(n).filter((m) => m.t === 'shot').length;
  const slow = await begin();
  await run(slow.p, 3000);
  assert.equal(shots, slow.said.filter((m) => m.t === 'shot').length);
  p.faster(-99);
  assert.equal(p.speed, SPEEDS[0]);
});

test('a file that breaks off goes as far as it goes', async () => {
  const whole = await Replay.open(bytes);
  const some = await Replay.open(bytes.subarray(0, bytes.length - 9000));
  assert.ok(some.length > 4000 && some.length < whole.length);
  assert.equal(some.end, null);
  await assert.rejects(Replay.open(bytes.subarray(0, 3000)), /壊れて|記録されていません/);
  await assert.rejects(Replay.open(Buffer.from('PNG and so on')), /ではありません/);
});

test('broken in the middle: it says so there, once, and the rest can be seen', async () => {
  const bad = Buffer.from(bytes);
  bad.fill(7, bytes.length - 9000, bytes.length - 8000);
  const replay = await Replay.open(bad);
  const { from, to } = replay.blocks[1];
  await assert.rejects(replay.load(1));
  const p = new ReplayPlayer(replay);
  const why = [];
  p.onclose = (w) => why.push(w);
  await p.start();
  await p.seek(p.length);
  assert.equal(p.at, p.length);
  await p.seek(to + 100);
  assert.deepEqual([why, p.closed], [[], false]);
  // Played up to it.
  await p.seek(from - 200);
  for (let i = 0; i < 100000 && !p.closed; i++) {
    p.advance(1 / 60);
    await new Promise((go) => setImmediate(go));
  }
  assert.ok(p.at > from - 50 && p.at < from, `${p.at}`);
  await p.seek(from + 100);
  assert.equal(why.length, 1);
  assert.match(why[0], /壊れています \(0:05 から\)/);
});

test('what the host set for everyone, as it was at that time', async () => {
  const { p, said, last } = await begin();
  // (Nothing was set in the sample: nothing is said of it.)
  assert.equal(last('shared'), undefined);
  p.replay.shared = [[0, ['theme=95']], [4000, ['theme=gta6']], [9000, []]];
  for (const [at, set] of [[5000, ['theme=gta6']], [1000, ['theme=95']], [9000, []], [8999, ['theme=gta6']]]) {
    await p.seek(at);
    assert.deepEqual(last('shared').set, set, `${at}`);
    assert.ok(said.findLastIndex((m) => m.t === 'shared') < said.findLastIndex((m) => m.t === 'snap'));
  }
});

test('known by what is in it, not by its name', async () => {
  assert.equal(await isReplay(new Blob([bytes])), true);
  assert.equal(await isReplay(new Blob(['" a .vimfpsrc'])), false);
  assert.equal(await isReplay(new Blob([])), false);
});

test('times', () => {
  assert.equal(parseTime('3:20'), 200000);
  assert.equal(parseTime('1:02:03'), 3723000);
  assert.equal(parseTime('90'), 90000);
  assert.equal(parseTime('0:01.5'), 1500);
  for (const bad of ['', 'x', '3:', ':20', '1:2:3:4', '-5']) assert.equal(parseTime(bad), null, bad);
  assert.equal(showTime(200999), '3:20');
  assert.equal(showTime(0), '0:00');
});
