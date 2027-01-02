import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalConnection, ThreadConnection, WsConnection, parseServerUrl } from '../../web/js/net.js';
import { serve } from '../../web/js/practice.js';
import { MAX_BOTS_BROWSER } from '../../web/js/rc.js';

/// Practice without the wasm: a room that counts the seconds it is given,
/// and says what `says` returns at each tick.
function room(says = () => []) {
  const memory = { buffer: new ArrayBuffer(65536) };
  const r = { memory, seconds: 0, ticks: [], made: null };
  r.vf_new = (seed, bots) => (r.made = [seed, bots]);
  r.vf_in = () => 0;
  r.vf_send = () => {};
  r.vf_out = () => 1024;
  r.vf_tick = (dt) => {
    // (The real one takes 0.1 s at a time at most.)
    r.seconds += Math.min(0.1, dt);
    r.ticks.push(dt);
    const text = JSON.stringify(says(r));
    if (text === '[]') return 0;
    const bytes = new TextEncoder().encode(text);
    new Uint8Array(memory.buffer, 1024, bytes.length).set(bytes);
    return bytes.length;
  };
  return r;
}

/// A match in `ex`, closed when the test is over (its timer would keep the
/// tests from ending).
function start(t, ex, bots = 0) {
  const c = new LocalConnection(ex, 7, bots);
  t.after(() => c.close());
  return c;
}

/// Runs `fn` with performance.now() under its control.
function clock(fn) {
  const { now } = performance;
  let t = 1000;
  performance.now = () => t;
  try {
    return fn((ms) => (t += ms));
  } finally {
    performance.now = now;
  }
}

test('practice: as many bots as were asked for, within what there can be', (t) => {
  for (const [n, want] of [[5, 5], [0, 0], [-1, 0], [1e9, MAX_BOTS_BROWSER], [2.9, 2], [NaN, 0]]) {
    const ex = room();
    start(t, ex, n);
    assert.deepEqual(ex.made, [7, want], String(n));
  }
});

test('practice: a second is a second however slowly the page draws', (t) => {
  for (const every of [16, 50, 110, 160, 300, 480]) {
    clock((pass) => {
      const ex = room();
      const c = start(t, ex);
      let real = 0;
      while (real < 10000) {
        pass(every);
        real += every;
        c.tick();
      }
      assert.ok(Math.abs(ex.seconds - real / 1000) < 0.02, `every ${every} ms: ${ex.seconds.toFixed(2)} s in ${real / 1000} s`);
      assert.ok(Math.max(...ex.ticks) <= 0.1);
    });
  }
});

test('practice: after a long pause the match goes on where it was', (t) => {
  clock((pass) => {
    const ex = room();
    const c = start(t, ex);
    pass(60000);
    c.tick();
    assert.ok(ex.seconds <= 0.5 + 1e-9, `${ex.seconds} s`);
    // A page in the background: barely.
    globalThis.document = { hidden: true };
    try {
      ex.seconds = 0;
      pass(1000);
      c.tick();
      assert.ok(ex.seconds <= 0.1 + 1e-9, `${ex.seconds} s`);
    } finally {
      delete globalThis.document;
    }
  });
});

test('practice: a room too slow to catch up does not hold the page up', (t) => {
  clock((pass) => {
    const ex = room();
    const { vf_tick } = ex;
    ex.vf_tick = (dt) => {
      pass(45);
      return vf_tick(dt);
    };
    const c = start(t, ex);
    pass(400);
    c.tick();
    assert.equal(ex.ticks.length, 1);
  });
});

test('practice: of the snapshots of one turn only the newest is passed on, events all', (t) => {
  clock((pass) => {
    const ex = room((r) => [{ t: 'snap', n: r.ticks.length }, { t: 'shot', n: r.ticks.length }]);
    const c = start(t, ex);
    const got = [];
    c.onmessage = (m) => got.push(`${m.t}${m.n}`);
    pass(100);
    c.tick();
    assert.equal(ex.ticks.length, 3);
    assert.deepEqual(got, ['shot1', 'shot2', 'snap3', 'shot3']);
    // Closed by one of them: the rest is not heard.
    got.length = 0;
    c.onmessage = (m) => {
      got.push(m.t);
      c.close();
    };
    pass(100);
    c.tick();
    assert.equal(got.length, 1);
  });
});

/// A page with threads: each `new Worker` runs what the real one does, with the
/// wasm `ex`, and is left in `made`. `go()` has it go on by a turn.
function threads(t, ex) {
  const made = [];
  const { setInterval: every, clearInterval: stop } = globalThis;
  const document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.document = document;
  globalThis.Worker = class {
    constructor(url, how) {
      Object.assign(this, { url: String(url), how, port: {}, ended: false });
      made.push(this);
      const port = this.port;
      port.postMessage = (data) => !this.ended && this.onmessage({ data: structuredClone(data) });
      globalThis.setInterval = (turn) => ((this.go = turn), 1);
      globalThis.clearInterval = () => {};
      serve(port, async () => ex);
    }
    postMessage(data) {
      if (!this.ended) this.port.onmessage({ data: structuredClone(data) });
    }
    terminate() {
      this.ended = true;
    }
  };
  t.after(() => {
    delete globalThis.Worker;
    delete globalThis.document;
    Object.assign(globalThis, { setInterval: every, clearInterval: stop });
  });
  return made;
}

/// performance.now() by hand, for a test that waits for things.
function byHand(t) {
  const { now } = performance;
  let at = 1000;
  performance.now = () => at;
  t.after(() => (performance.now = now));
  return (ms) => (at += ms);
}

test('practice in a thread: the page hears all of it in order, and is heard', async (t) => {
  const pass = byHand(t);
  const ex = room((r) => [{ t: 'snap', n: r.ticks.length }, { t: 'shot', n: r.ticks.length }]);
  const heard = [];
  ex.vf_send = (n) => heard.push(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, 0, n)));
  const made = threads(t, ex);
  const c = await LocalConnection.create(7, 12, {});
  assert.ok(c instanceof ThreadConnection);
  assert.match(made[0].url, /practice-worker\.js$/);
  assert.equal(made[0].how.type, 'module');
  assert.deepEqual(ex.made, [7, 12]);
  const got = [];
  c.onmessage = (m) => got.push(`${m.t}${m.n}`);
  c.send({ t: 'join', name: 'ボブ' });
  assert.deepEqual(heard, ['{"t":"join","name":"ボブ"}']);
  pass(16);
  made[0].go();
  pass(100);
  made[0].go();
  assert.deepEqual(got, ['snap1', 'shot1', 'shot2', 'shot3', 'snap4', 'shot4']);
  assert.ok(c.stats.bytesIn > 50 && c.stats.msgsIn === 6 && c.stats.msgsOut === 1);
  // Closed by one of them: nothing more is heard, and the thread is over.
  got.length = 0;
  c.onmessage = (m) => {
    got.push(m.t);
    c.close();
  };
  pass(16);
  made[0].go();
  c.send({ t: 'ping' });
  assert.equal(got.length, 1);
  assert.ok(made[0].ended && heard.length === 1);
});

test('practice in a thread: a page that does not answer is waited for', async (t) => {
  const pass = byHand(t);
  const ex = room((r) => [{ t: 'snap', n: r.ticks.length }, { t: 'shot', n: r.ticks.length }]);
  const made = threads(t, ex);
  const c = await ThreadConnection.create(7, 0);
  // It is at something else: what it is told stays in the queue.
  const queue = [];
  const { port } = made[0];
  const post = port.postMessage;
  port.postMessage = (data) => queue.push(data);
  const turn = (ms) => {
    pass(ms);
    made[0].go();
  };
  for (let i = 0; i < 20; i++) turn(16);
  assert.equal(queue.length, 1, 'nothing more until it has taken that');
  assert.ok(Math.abs(ex.seconds - 0.32) < 0.02, `${ex.seconds} s`);
  for (let i = 0; i < 600; i++) turn(16);
  assert.ok(ex.seconds < 0.6, `the match waits: ${ex.seconds} s`);
  // Then it gets the rest at once, the newest snapshot only.
  port.postMessage = post;
  const got = [];
  c.onmessage = (m) => got.push(m.t);
  const steps = ex.ticks.length;
  post(queue[0]);
  assert.equal(got.filter((k) => k === 'shot').length, steps);
  assert.equal(got.filter((k) => k === 'snap').length, 2);
  const before = ex.seconds;
  for (let i = 0; i < 60; i++) turn(16);
  assert.ok(Math.abs(ex.seconds - before - 0.96) < 0.03, 'and it goes on as ever');
  // In the background: barely.
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  ex.seconds = 0;
  for (let i = 0; i < 625; i++) turn(16);
  assert.ok(ex.seconds > 0.5 && ex.seconds < 1.2, `${ex.seconds} s in 10`);
  c.close();
});

test('practice without threads runs in the page; a thread that breaks says so', async (t) => {
  const { fetch } = globalThis;
  const { info } = console;
  console.info = () => {};
  t.after(() => Object.assign(globalThis, { fetch }) && (console.info = info));
  let asked = 0;
  globalThis.fetch = async () => ({ ok: false, status: 404 + 0 * asked++ });
  // No such thing, one that does not start, and one that has no wasm: each time
  // the page tries by itself (here it has none either).
  await assert.rejects(LocalConnection.create(1, 1), /pkg\/vimfps\.wasm/);
  const made = threads(t, null);
  const Real = globalThis.Worker;
  let ended = 0;
  globalThis.Worker = class {
    constructor() {
      queueMicrotask(() => this.onerror({ message: 'import' }));
    }
    postMessage() {}
    terminate() {
      ended++;
    }
  };
  await assert.rejects(LocalConnection.create(1, 1), /pkg\/vimfps\.wasm/);
  globalThis.Worker = Real;
  await assert.rejects(LocalConnection.create(1, 1), /pkg\/vimfps\.wasm/);
  assert.deepEqual([asked, ended, made[0].ended], [3, 1, true]);

  threads(t, room());
  const c = await ThreadConnection.create(1, 1);
  const why = [];
  c.onclose = (text) => why.push(text);
  c.worker.onerror({ message: 'unreachable' });
  c.worker.onerror({ message: 'again' });
  assert.deepEqual(why, ['練習が止まりました: unreachable']);
  assert.ok(c.closed && c.worker.ended);
});

test('a server: why there is no connection, and quiet when we hang up', () => {
  const made = [];
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url;
      made.push(this);
    }
    close() {
      this.onclose();
    }
  };
  try {
    const why = (opened, ours = false) => {
      const c = new WsConnection('ws://x/ws');
      let said = null;
      c.onclose = (reason) => (said = reason);
      if (opened) made.at(-1).onopen();
      if (ours) c.close();
      else made.at(-1).onclose();
      return said;
    };
    assert.match(why(false), /見つからない/);
    assert.match(why(true), /切れました/);
    assert.equal(why(true, true), null);
    assert.equal(why(false, true), null);
  } finally {
    delete globalThis.WebSocket;
  }
});

test('server addresses', () => {
  const page = new URL('http://192.168.1.5:7777/#pw=abc');
  assert.deepEqual(parseServerUrl('', page), { ws: 'ws://192.168.1.5:7777/ws', password: 'abc', secure: false });
  assert.deepEqual(parseServerUrl('https://x.trycloudflare.com/#pw=%E5%90%88%20100%25', page), { ws: 'wss://x.trycloudflare.com/ws', password: '合 100%', secure: true });
  assert.deepEqual(parseServerUrl('10.0.0.2:7777', page), { ws: 'ws://10.0.0.2:7777/ws', password: null, secure: false });
});
