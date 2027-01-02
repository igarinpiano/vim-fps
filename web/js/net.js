// Connections. Both kinds look the same to the game: send(obj), and
// onmessage(msg) / onclose(reason) callbacks.

import { Room, every, loadWasm, messages } from './practice.js';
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

/// What both kinds of practice have in common.
class Practice {
  constructor(kind) {
    this.onmessage = () => {};
    this.onclose = () => {};
    this.onopen = () => {};
    this.closed = false;
    this.stats = { bytesIn: 0, bytesOut: 0, msgsIn: 0, msgsOut: 0, kind, url: null };
  }

  send(obj) {
    if (this.closed) return;
    const text = JSON.stringify(obj);
    this.stats.bytesOut += text.length;
    this.stats.msgsOut += 1;
    this.pass(text);
  }

  /// What the match has said.
  hear(said) {
    const all = messages(said);
    for (const text of said) this.stats.bytesIn += text.length;
    this.stats.msgsIn += all.length;
    for (const m of all) {
      if (this.closed) return;
      this.onmessage(m);
    }
  }
}

/// Practice mode in a thread of its own: however long the match takes, the
/// page goes on drawing.
export class ThreadConnection extends Practice {
  /// Throws when there is no such thread to be had here.
  static async create(seed, bots, mode = {}) {
    const worker = new Worker(new URL('./practice-worker.js', import.meta.url), { type: 'module' });
    const conn = new ThreadConnection(worker);
    try {
      await new Promise((ready, failed) => {
        worker.onerror = (e) => {
          e.preventDefault?.();
          failed(new Error(e.message || 'no thread'));
        };
        worker.onmessage = ({ data: m }) => (m.t === 'ready' ? ready() : failed(new Error(m.why)));
        worker.postMessage({ t: 'start', seed, bots, mode });
      });
    } catch (e) {
      conn.close();
      throw e;
    }
    conn.listen();
    return conn;
  }

  constructor(worker) {
    super('ブラウザ内 (wasm・別スレッド)');
    this.worker = worker;
    this.onhide = () => worker.postMessage({ t: 'hidden', on: document.hidden });
  }

  listen() {
    this.worker.onmessage = ({ data: m }) => {
      if (this.closed || m.t !== 'said') return;
      try {
        this.hear(m.said);
      } finally {
        // (Only now the next: a slow page gets more at a time, not later.)
        if (!this.closed) this.worker.postMessage({ t: 'taken' });
      }
    };
    this.worker.onerror = (e) => {
      e.preventDefault?.();
      if (this.closed) return;
      this.close();
      this.onclose(`練習が止まりました: ${e.message || '不明なエラー'}`);
    };
    document.addEventListener('visibilitychange', this.onhide);
    if (document.hidden) this.onhide();
    setTimeout(() => this.onopen(), 0);
  }

  pass(text) {
    this.worker.postMessage({ t: 'send', text });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    document.removeEventListener('visibilitychange', this.onhide);
    this.worker.terminate();
  }
}

/// Practice mode: the server's simulation running in the page (wasm).
export class LocalConnection extends Practice {
  /// The game's numbers without joining (for :spec on the title screen).
  static async specs() {
    const ex = await loadWasm();
    const n = ex.vf_specs();
    const ptr = ex.vf_out();
    return JSON.parse(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, ptr, n)));
  }

  /// mode: { range, noRespawn, noRing, noTanks }. In a thread of its own, or
  /// in the page if that is not to be had (an old browser).
  static async create(seed, bots, mode = {}) {
    try {
      return await ThreadConnection.create(seed, bots, mode);
    } catch (e) {
      console.info('practice runs in the page:', e.message || e);
    }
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
    super('ブラウザ内 (wasm)');
    this.ex = ex;
    this.room = new Room(ex, seed, bots, mode);
    if (mode.bench) return;
    this.timer = setInterval(() => this.tick(), every(mode));
    setTimeout(() => this.onopen(), 0);
  }

  pass(text) {
    this.room.send(text);
  }

  crowd(bots) {
    this.ex.vf_crowd(bots);
  }

  tick() {
    if (this.closed) return;
    this.hear(this.room.turn(typeof document !== 'undefined' && document.hidden));
  }

  /// The match goes on by `dt` seconds. Returns what it has to say.
  step(dt) {
    const text = this.room.step(dt);
    return text ? JSON.parse(text) : [];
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
