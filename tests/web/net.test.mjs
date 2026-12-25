import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalConnection, WsConnection, parseServerUrl } from '../../web/js/net.js';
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
