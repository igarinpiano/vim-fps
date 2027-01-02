// The short form of what a host says: unpacked and put together again, it is
// what the long form says. tests/web/wire holds what real hosts wrote
// (crates/vimfps/src/post.rs: form_for_the_page), for every form there was.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { constants, createDeflateRaw, gunzipSync } from 'node:zlib';
import { Inflater, Reader, WIRE } from '../../web/js/wire.js';
import { WsConnection } from '../../web/js/net.js';

const dir = new URL('./wire/', import.meta.url);
const bytesOf = (text) => {
  const b = Buffer.from(text.slice(1), 'base64');
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const data = (text) => (text[0] === '=' ? bytesOf(text) : text);

/// Packs `parts` into one stream, each flushed.
async function pieces(parts, how) {
  const z = createDeflateRaw({ ...how, flush: constants.Z_SYNC_FLUSH });
  const out = [];
  for (const p of parts) {
    const got = [];
    const on = (c) => got.push(c);
    z.on('data', on);
    await new Promise((done) => z.write(p, () => z.flush(constants.Z_SYNC_FLUSH, done)));
    z.off('data', on);
    out.push(new Uint8Array(Buffer.concat(got)));
  }
  z.close();
  return out;
}

/// Numbers that are the same each time.
function dice(seed) {
  let s = seed;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

test('every kind of packing comes out as it went in, piece by piece', async () => {
  const roll = dice(7);
  const noise = (n) => Buffer.from(Array.from({ length: n }, () => roll() * 256));
  const words = (n) => Buffer.from(Array.from({ length: n }, () => `{"id":${Math.floor(roll() * 300)},"x":${(roll() * 200).toFixed(2)}}`).join(','));
  // (Longer than what the stream looks back on, and than any buffer.)
  const parts = [words(3), noise(5), words(900), Buffer.alloc(70000, 'ab'), noise(40000), words(4000), Buffer.from([0]), words(50), noise(200000), words(9)];
  for (let i = 0; i < 300; i++) parts.push(words(1 + Math.floor(roll() * 40)));
  const ways = [{ level: 1 }, { level: 6 }, { level: 9 }, { level: 0 }, { level: 6, strategy: constants.Z_FIXED }, { level: 6, strategy: constants.Z_HUFFMAN_ONLY }, { level: 6, strategy: constants.Z_RLE }];
  for (const how of ways) {
    const inflater = new Inflater();
    for (const [i, p] of (await pieces(parts, how)).entries()) {
      assert.ok(Buffer.from(inflater.push(p)).equals(parts[i]), `${JSON.stringify(how)}, part ${i}`);
    }
  }
});

test('what is broken is an error, and no endless loop', async () => {
  const roll = dice(3);
  const text = Buffer.from(JSON.stringify(Array.from({ length: 200 }, (_, id) => ({ id, x: roll() }))));
  const [good] = await pieces([text], { level: 6 });
  let wrong = 0;
  for (let i = 0; i < 400; i++) {
    const bad = good.slice(0, i % 2 ? good.length : 1 + Math.floor(roll() * (good.length - 1)));
    if (i % 2) bad[Math.floor(roll() * bad.length)] ^= 1 << Math.floor(roll() * 8);
    try {
      if (!Buffer.from(new Inflater().push(bad)).equals(text)) wrong++;
    } catch (e) {
      assert.match(e.message, /^wire: /);
      wrong++;
    }
  }
  assert.ok(wrong > 350, String(wrong));
});

const forms = readdirSync(dir).filter((f) => f.startsWith('form-'));

test('there is one written by a host of every form', () => {
  assert.ok(forms.includes(`form-${WIRE}.json.gz`));
});

for (const f of forms) {
  const all = JSON.parse(gunzipSync(readFileSync(new URL(f, dir))).toString());

  test(`${f}: the short form is what the long one says`, () => {
    const kinds = new Set();
    for (const { long, short } of all) {
      const [a, b] = [new Reader(), new Reader()];
      const want = long.flatMap((t) => a.read(data(t)));
      const got = short.flatMap((t) => b.read(data(t)));
      assert.equal(got.length, want.length);
      // (-0 and 0 are the same place.)
      const plain = (m) => JSON.parse(JSON.stringify(m));
      for (const [i, m] of got.entries()) {
        assert.deepEqual(plain(m), plain(want[i]));
        kinds.add(m.t);
      }
      const size = (l) => l.reduce((n, t) => n + (t[0] === '=' ? data(t).byteLength : t.length), 0);
      assert.ok(size(short) * 5 < size(long), `${size(short)} ${size(long)}`);
    }
    for (const t of ['snap', 'roster', 'pickups', 'shot', 'hit', 'admin_state']) assert.ok(kinds.has(t), t);
  });

  test(`${f}: a snapshot leaves the one before as it was`, () => {
    const r = new Reader();
    const snaps = [];
    for (const t of all[1].short) {
      for (const m of r.read(data(t))) if (m.t === 'snap') snaps.push([m, JSON.stringify(m)]);
    }
    assert.ok(snaps.length > 30);
    for (const [m, was] of snaps) assert.equal(JSON.stringify(m), was);
  });
}

test('a connection says that it can read it, and reads either form', (t) => {
  const made = [];
  const { WebSocket } = globalThis;
  t.after(() => (globalThis.WebSocket = WebSocket));
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    closed = 0;
    constructor() {
      made.push(this);
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
    close() {
      this.closed++;
    }
  };
  const { long, short } = JSON.parse(gunzipSync(readFileSync(new URL(`form-${WIRE}.json.gz`, dir))).toString())[1];
  const told = [long, short].map((texts) => {
    const c = new WsConnection('ws://x/ws');
    const got = [];
    c.onmessage = (m) => got.push(m.t);
    const ws = made.at(-1);
    assert.equal(ws.binaryType, 'arraybuffer');
    c.send({ t: 'join', name: 'a' });
    c.send({ t: 'ping', n: 1 });
    assert.deepEqual(ws.sent, [{ t: 'join', name: 'a', wire: WIRE }, { t: 'ping', n: 1 }]);
    for (const text of texts) ws.onmessage({ data: data(text) });
    assert.ok(c.stats.bytesIn > 1000 && c.stats.msgsIn === texts.length);
    assert.equal(ws.closed, 0);
    return got;
  });
  assert.deepEqual(told[0], told[1]);

  // A piece that cannot be read: no more of it.
  const { error } = console;
  console.error = () => {};
  t.after(() => (console.error = error));
  const c = new WsConnection('ws://x/ws');
  c.onmessage = () => assert.fail('nothing was said');
  made.at(-1).onmessage({ data: new Uint8Array([1, 7, 7, 7]).buffer });
  assert.equal(made.at(-1).closed, 1);
  made.at(-1).onmessage({ data: '{"t":' });
  assert.equal(made.at(-1).closed, 1);
});
