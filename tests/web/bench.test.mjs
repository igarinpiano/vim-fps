import test from 'node:test';
import assert from 'node:assert/strict';
import { Bench, BOTS_REF, BUDGET, carries, chip, evened, faster, fpsAt, graph, layout, machine, nextLevel, report, result, rising, sumUp, table, told } from '../../web/js/bench.js';
import { MAX_BOTS_BROWSER } from '../../web/js/rc.js';

/// A machine that takes so long for so many bots.
const levels = (ms, slow = (n) => ms(n) * 1.5, most = 400) => {
  const out = [];
  for (let n = 0; n < most; n = nextLevel(n)) out.push({ bots: n, ms: ms(n), slow: slow(n), sim: ms(n) / 2 });
  return out;
};
const near = (a, b, by = 0.5) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);

test('bench: it goes up in small steps', () => {
  const all = levels(() => 1).map((l) => l.bots);
  assert.deepEqual(all.slice(0, 6), [0, 5, 10, 15, 20, 25]);
  assert.ok(all.every((n, i) => !i || n - all[i - 1] <= Math.max(5, all[i - 1] / 10)));
  assert.ok(all.length > 30);
});

test('bench: what a machine carries', () => {
  // A tenth of a millisecond a bot: 166 of them, and 111 even when it is slow.
  const l = levels((n) => n / 10);
  near(carries(l, 'ms'), 166.7);
  near(carries(l, 'slow'), 111.1);
  near(fpsAt(l, 100), 100);
  // One level that was slow by chance does not end it.
  const odd = l.map((v, i) => (i === 4 ? { ...v, ms: 40 } : v));
  near(carries(odd, 'ms'), 166.7);
  // Never too slow, and too slow from the start.
  near(carries(levels((n) => 1 + n / 100), 'ms'), (395 / 4.95) * BUDGET, 5);
  assert.equal(carries(levels((n) => 30 + n), 'ms'), 0);
  assert.equal(carries([], 'ms'), 0);
  assert.deepEqual(rising([1, 4, 2, 5]), [1, 3, 3, 5]);
  assert.deepEqual(evened([1, 2, 9, 4, 5, 1, 7]), [1, 2, 4, 4, 5, 5, 7]);
  assert.deepEqual(rising(evened([])), []);
});

test('bench: a thousand points are the most bots of practice at 60 fps', () => {
  assert.equal(BOTS_REF, MAX_BOTS_BROWSER);
  const even = (ms) => levels(ms, ms);
  assert.equal(result(even((n) => (n * BUDGET) / 100)).score, 1000);
  assert.equal(result(even((n) => (n * BUDGET) / 200)).score, 2000);
  const weak = result(even((n) => 40 + n).slice(0, 2));
  assert.ok(weak.score > 0 && weak.score < 50 && weak.guess, JSON.stringify(weak));
  assert.equal(result(even((n) => n / 10)).guess, false);
});

test('bench: the slowest tenth of the frames', () => {
  const took = Array.from({ length: 30 }, (_, i) => ({ ms: i < 3 ? 20 : 10, sim: 4 }));
  assert.deepEqual(sumUp(7, took), { bots: 7, ms: 11, slow: 20, sim: 4 });
});

test('bench: the same work for everybody, and it ends', async () => {
  const flat = { half: 10, grid: 2, cell: 20, heights: [0, 0, 0, 0], solids: [] };
  // (`busy(bots, round)`: how much slower something else makes it then.)
  const run = async (cost, { stopAt = Infinity, busy = () => 1 } = {}) => {
    let [now, bots, steps, drawn, sent, round, open] = [0, 0, 0, 0, null, 0, 0];
    const time = () => cost(bots) * busy(bots, round);
    const room = async () => (round++, (steps = 0), open++, {
      send: (m) => { sent = m; },
      crowd: (n) => { bots = n; },
      step: (dt) => {
        assert.equal(dt, 1 / 60);
        steps++;
        now += (time() * 2) / 3;
        if (steps === 1) return [{ t: 'welcome', map: flat, specs: { gravity: 9.81, tank_hp: 1 } }];
        return [{ t: 'snap', players: Array.from({ length: bots }, (_, id) => ({ id, x: id, y: 0, z: 0, yaw: 0, pitch: 0, alive: true })), tanks: [] }];
      },
      close: () => { open--; },
    });
    const seen = new Set();
    const gl = { readPixels: () => {} };
    const draw = new Proxy({ renderer: { getContext: () => gl }, players: new Map(), setPlayer: (id) => seen.add(id), render: (cam) => { drawn++; now += time() / 3; assert.ok(Number.isFinite(cam.y)); } }, { get: (o, k) => o[k] ?? (() => {}) });
    const b = new Bench(room, draw, { clock: () => now, rest: async () => { now += 5; } });
    b.protocol = 6;
    const at = [];
    const got = await b.run({ at: (n) => at.push(n), each: (l, i) => l[i].bots >= stopAt && b.stop() });
    return { got, at, steps, drawn, seen, sent, round, open };
  };
  const a = await run((n) => 0.2 + n / 10);
  assert.ok(a.sent.spectate && a.sent.protocol === 6);
  // (Until frames take two and a half times too long, twice.)
  assert.ok(a.got.at(-2).ms > BUDGET * 2.5 && a.got.at(-3).ms <= BUDGET * 2.5);
  // Twice the same.
  const once = a.got.map((l) => l.bots);
  assert.deepEqual(a.at, [...once, ...once]);
  assert.deepEqual([a.round, a.open], [2, 0]);
  near(carries(a.got, 'ms'), 164.7, 1);
  near(a.got[10].sim / a.got[10].ms, 2 / 3, 0.01);
  assert.equal(a.steps, 1 + once.length * 90);
  assert.equal(a.drawn, a.at.length * 61);
  assert.equal(a.seen.size, a.at.at(-1));
  // A graph for the slowest, too.
  assert.deepEqual((await run(() => 90)).got.map((l) => l.bots), [0, 5, 10, 15, 20]);
  // Stopped: nothing comes of it.
  const c = await run((n) => 0.2 + n / 10, { stopAt: 20 });
  assert.equal(c.got, null);
  assert.equal(c.at.at(-1), 25);
  // Something else to do for a while, once here and once there: nothing of it
  // is left.
  const d = await run((n) => 0.2 + n / 10, { busy: (n, r) => ((r === 1 && n > 40 && n < 90) || (r === 2 && n > 120) ? 2 : 1) });
  assert.equal(result(d.got).score, result(a.got).score);
  assert.deepEqual(faster([{ ms: 3 }, { ms: 5 }], [{ ms: 4 }, { ms: 2 }]), [{ ms: 3 }, { ms: 2 }]);
});

test('bench: the graph', () => {
  const l = levels((n) => 3 + n / 10);
  const g = layout(l, 700, 300);
  // Twice as many frames, the same way up.
  near(g.y(30) - g.y(60), g.y(60) - g.y(120), 0.01);
  assert.ok(g.up.includes(60) && g.x(l.at(-1).bots) <= 700 - 50);
  const end = result(l);
  const svg = graph(l, { w: 700, h: 300, at: 3, end });
  assert.ok(svg.includes('60 fps') && svg.includes(`${Math.floor(end.bots)} 体`) && svg.includes('class="cursor"'));
  assert.ok(!/NaN|Infinity|undefined/.test(svg));
  // The names stand clear of each other, wherever the lines end.
  for (const slow of [16.7, 20, 60, 2000]) {
    const s = graph([...l, { bots: 400, ms: 15, slow, sim: 1 }], { w: 700, h: 200 });
    const y = (name) => Number(s.match(new RegExp(`y="([\\d.]+)"[^>]*>${name}<`))[1]);
    assert.ok(y('遅い時') - y('平均') >= 14 && y('遅い時') <= 200 - 30, `${slow}: ${y('平均')} ${y('遅い時')}`);
  }
  for (const few of [[], l.slice(0, 1), levels((n) => 200 + n, undefined, 11)]) assert.ok(!/NaN|Infinity|undefined/.test(graph(few, { end: result(few) })));
  assert.equal(table(l).length, l.length + 1);
  assert.match(told(l[2]), /^bot 10 体: 平均 250 fps/);
  assert.match(report(end, 'x', '9.9'), new RegExp(`総合スコア ${end.score}\n`));
});

test('bench: what it ran on', () => {
  assert.equal(chip('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'), 'Apple M2');
  assert.equal(chip('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)'), 'NVIDIA GeForce RTX 3060');
  assert.equal(chip('Apple GPU'), 'Apple GPU');
  assert.equal(chip('ANGLE (Apple, ANGLE Metal Renderer: Apple M1), or similar'), 'Apple Silicon');
  assert.equal(chip('ANGLE (Intel Inc., ANGLE Metal Renderer: Intel(R) HD Graphics 400), or similar'), 'Intel');
  assert.equal(chip('Apple, or similar'), 'Apple GPU');
  assert.equal(chip('GeForce GTX 980, or similar'), 'NVIDIA');
  assert.equal(chip(''), '');
  const gl = { RENDERER: 1, getExtension: () => null, getParameter: () => 'Apple GPU' };
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15';
  assert.equal(machine(gl, { userAgent: ua, hardwareConcurrency: 8 }), 'Safari 19 · Apple GPU · 8 コア');
});
