// Connections. Both kinds look the same to the game: send(obj), and
// onmessage(msg) / onclose(reason) callbacks.

import { MAX_BOTS_BROWSER } from './rc.js';
import { Reader, WIRE } from './wire.js';

export const PROTOCOL = 6;

/// WebSocket to a CLI host. The page's own host when url is omitted.
export class WsConnection {
  constructor(url) {
    this.onmessage = () => {};
    this.onclose = () => {};
    this.onopen = () => {};
    this.closed = false;
    this.opened = false;
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.reader = new Reader();
    this.ws.onopen = () => {
      this.opened = true;
      this.onopen();
    };
    this.stats = { bytesIn: 0, bytesOut: 0, msgsIn: 0, msgsOut: 0, kind: 'WebSocket', url };
    this.ws.onmessage = (e) => {
      this.stats.bytesIn += e.data.length ?? e.data.byteLength;
      this.stats.msgsIn += 1;
      let all = [];
      try {
        all = this.reader.read(e.data);
      } catch (err) {
        console.error(err);
        // (What comes after a piece that could not be read cannot be, either.)
        if (typeof e.data !== 'string') this.ws.close();
      }
      for (const m of all) {
        if (this.closed) return;
        try {
          this.onmessage(m);
        } catch (err) {
          console.error(err);
        }
      }
    };
    this.ws.onclose = () => {
      if (!this.closed) {
        this.closed = true;
        this.onclose(this.opened ? 'サーバーとの接続が切れました' : 'サーバーが見つからないか、応答がありません');
      }
    };
    this.ws.onerror = () => {};
  }

  send(obj) {
    if (this.ws.readyState === WebSocket.OPEN) {
      // (A host that has no short form takes no notice of it.)
      const text = JSON.stringify(obj.t === 'join' ? { ...obj, wire: WIRE } : obj);
      this.stats.bytesOut += text.length;
      this.stats.msgsOut += 1;
      this.ws.send(text);
    }
  }

  close() {
    this.closed = true;
    this.ws.close();
  }
}

let wasmModule = null;

async function loadWasm() {
  if (!wasmModule) {
    const url = new URL('../pkg/vimfps.wasm', import.meta.url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`練習モードのデータ (pkg/vimfps.wasm) を読めません: ${res.status}`);
    const bytes = await res.arrayBuffer();
    wasmModule = await WebAssembly.compile(bytes);
  }
  const { exports } = await WebAssembly.instantiate(wasmModule, {});
  return exports;
}

/// How practice keeps time. A page that draws slowly calls late: the match
/// then goes on in several steps (of STEP seconds, or as many longer ones as
/// STEPS allows; the room takes 0.1 at most), so that a second stays a
/// second. After more than CATCH_UP seconds, while the page is hidden, or
/// once a call has taken BUDGET ms, the rest is left out: the match waits.
const STEP = 1 / 30;
const STEPS = 5;
const CATCH_UP = 0.5;
const BUDGET = 40;

/// Practice mode: the server's simulation running in the page (wasm).
export class LocalConnection {
  /// The game's numbers without joining (for :spec on the title screen).
  static async specs() {
    const ex = await loadWasm();
    const n = ex.vf_specs();
    const ptr = ex.vf_out();
    return JSON.parse(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, ptr, n)));
  }

  /// mode: { range, noRespawn, noRing, noTanks }
  static async create(seed, bots, mode = {}) {
    const ex = await loadWasm();
    return new LocalConnection(ex, seed, bots, mode);
  }

  /// A match to measure with (bench.js): it goes on only when told to (step),
  /// with as many bots as crowd() says.
  static async bench(seed) {
    const ex = await loadWasm();
    if (!ex.vf_bench) throw new Error('練習モードのデータ (pkg/vimfps.wasm) が古い版です。ページを読み込み直してください');
    return new LocalConnection(ex, seed, 0, { bench: true });
  }

  constructor(ex, seed, bots, mode = {}) {
    // (The wasm takes unsigned numbers: -1 would be four billion bots.)
    bots = Math.max(0, Math.min(MAX_BOTS_BROWSER, Math.floor(bots) || 0));
    this.ex = ex;
    this.onmessage = () => {};
    this.onclose = () => {};
    this.onopen = () => {};
    this.closed = false;
    this.enc = new TextEncoder();
    this.dec = new TextDecoder();
    this.stats = { bytesIn: 0, bytesOut: 0, msgsIn: 0, msgsOut: 0, kind: 'ブラウザ内 (wasm)', url: null };
    if (mode.bench) {
      ex.vf_bench(seed >>> 0);
      return;
    }
    const bits = (mode.range ? 1 : 0) | (mode.noRespawn ? 2 : 0) | (mode.noRing ? 4 : 0) | (mode.noTanks ? 8 : 0);
    if (mode.custom && ex.vf_new_custom) ex.vf_new_custom(seed >>> 0, bots, bits, mode.skill || 3, mode.time || 600, mode.frags || 0);
    else if (bits && ex.vf_new_mode) ex.vf_new_mode(seed >>> 0, bots, bits);
    else ex.vf_new(seed >>> 0, bots);
    this.last = performance.now();
    this.timer = setInterval(() => this.tick(), 1000 / 60);
    setTimeout(() => this.onopen(), 0);
  }

  send(obj) {
    if (this.closed) return;
    const bytes = this.enc.encode(JSON.stringify(obj));
    this.stats.bytesOut += bytes.length;
    this.stats.msgsOut += 1;
    const ptr = this.ex.vf_in(bytes.length);
    new Uint8Array(this.ex.memory.buffer, ptr, bytes.length).set(bytes);
    this.ex.vf_send(bytes.length);
  }

  crowd(bots) {
    this.ex.vf_crowd(bots);
  }

  tick() {
    if (this.closed) return;
    const now = performance.now();
    const hidden = typeof document !== 'undefined' && document.hidden;
    const time = Math.min(hidden ? 0.1 : CATCH_UP, (now - this.last) / 1000);
    this.last = now;
    const steps = Math.max(1, Math.min(STEPS, Math.ceil(time / STEP)));
    const msgs = [];
    for (let i = 0; i < steps; i++) {
      msgs.push(...this.step(time / steps));
      if (performance.now() - now > BUDGET) break;
    }
    // Of the snapshots made at once only the newest counts.
    const newest = msgs.map((m) => m.t).lastIndexOf('snap');
    for (const [i, m] of msgs.entries()) {
      if (m.t === 'snap' && i !== newest) continue;
      if (this.closed) return;
      this.onmessage(m);
    }
  }

  /// The match goes on by `dt` seconds. Returns what it has to say.
  step(dt) {
    const n = this.ex.vf_tick(dt);
    if (!n) return [];
    const ptr = this.ex.vf_out();
    const msgs = JSON.parse(this.dec.decode(new Uint8Array(this.ex.memory.buffer, ptr, n)));
    this.stats.bytesIn += n;
    this.stats.msgsIn += msgs.length;
    return msgs;
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
  }
}

/// "https://x.trycloudflare.com/#pw=abc", "192.168.1.5:7777", "" (this page)
/// → { ws: "wss://.../ws", password }.
export function parseServerUrl(input, here) {
  let s = (input || '').trim();
  let password = null;
  if (!s) s = here.href;
  if (!/^[a-z]+:\/\//i.test(s)) s = (here.protocol === 'https:' ? 'https://' : 'http://') + s;
  const u = new URL(s);
  const m = u.hash.match(/pw=([^&]*)/);
  if (m) password = decodeURIComponent(m[1]);
  const secure = u.protocol === 'https:' || u.protocol === 'wss:';
  return { ws: `${secure ? 'wss' : 'ws'}://${u.host}/ws`, password, secure };
}
