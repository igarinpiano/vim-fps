// Practice: the host's own simulation (wasm), run by the browser. Here is what
// runs it, wherever that is: in a thread of its own (practice-worker.js), where
// it never keeps the page from drawing, or in the page itself where there is no
// such thread to be had.

import { MAX_BOTS_BROWSER } from './rc.js';

let wasmModule = null;

export async function loadWasm() {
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
/// How often it goes on (ms), and in a page that is hidden.
export const every = (mode) => 1000 / ((mode && mode.pace && mode.pace.tick) || 60);
const HIDDEN_EVERY = 1000;

/// A match in the wasm `ex`.
export class Room {
  /// mode: { range, noRespawn, noRing, noTanks }, or { custom, skill, time,
  /// frags, ... }, or { bench }. pace: { tick, send }, how finely (a second).
  constructor(ex, seed, bots, mode = {}) {
    // (The wasm takes unsigned numbers: -1 would be four billion bots.)
    bots = Math.max(0, Math.min(MAX_BOTS_BROWSER, Math.floor(bots) || 0));
    this.ex = ex;
    this.enc = new TextEncoder();
    this.dec = new TextDecoder();
    const bits = (mode.range ? 1 : 0) | (mode.noRespawn ? 2 : 0) | (mode.noRing ? 4 : 0) | (mode.noTanks ? 8 : 0);
    if (mode.bench) ex.vf_bench(seed >>> 0);
    else if (mode.custom && ex.vf_new_custom) ex.vf_new_custom(seed >>> 0, bots, bits, mode.skill || 3, mode.time || 600, mode.frags || 0);
    else if (bits && ex.vf_new_mode) ex.vf_new_mode(seed >>> 0, bots, bits);
    else ex.vf_new(seed >>> 0, bots);
    // (An older wasm has no such thing.)
    if (mode.pace && ex.vf_pace) ex.vf_pace(mode.pace.tick, mode.pace.send);
    this.last = performance.now();
  }

  /// What the player says (JSON).
  send(text) {
    const bytes = this.enc.encode(text);
    const ptr = this.ex.vf_in(bytes.length);
    new Uint8Array(this.ex.memory.buffer, ptr, bytes.length).set(bytes);
    this.ex.vf_send(bytes.length);
  }

  /// The match goes on by `dt` seconds. Returns what it has to say: a list of
  /// messages as JSON, or nothing.
  step(dt) {
    const n = this.ex.vf_tick(dt);
    if (!n) return '';
    const ptr = this.ex.vf_out();
    return this.dec.decode(new Uint8Array(this.ex.memory.buffer, ptr, n));
  }

  /// It goes on until now: what each step has to say.
  turn(hidden = false) {
    const now = performance.now();
    const time = Math.min(hidden ? 0.1 : CATCH_UP, (now - this.last) / 1000);
    this.last = now;
    const steps = Math.max(1, Math.min(STEPS, Math.ceil(time / STEP)));
    const said = [];
    for (let i = 0; i < steps; i++) {
      const text = this.step(time / steps);
      if (text) said.push(text);
      if (performance.now() - now > BUDGET) break;
    }
    return said;
  }

  /// The time since the last turn does not count.
  pause() {
    this.last = performance.now();
  }
}

/// The messages in what one or more turns have said. Of the snapshots made at
/// once only the newest counts.
export function messages(said) {
  const all = said.flatMap((text) => JSON.parse(text));
  const newest = all.map((m) => m.t).lastIndexOf('snap');
  return all.filter((m, i) => m.t !== 'snap' || i === newest);
}

/// The thread's side of it. `port`: where the page is (the worker itself).
///
/// The page is told what there is once it has taken what it was told before:
/// one that is slow gets more at a time, and while one does not answer for
/// CATCH_UP seconds the match waits, as it does in the page itself.
export function serve(port, load = loadWasm) {
  let room = null;
  let timer = null;
  let hidden = false;
  let said = [];
  /// When it was told something that it has not taken yet.
  let told = null;
  const tell = () => {
    if (told !== null || !said.length) return;
    const all = said;
    said = [];
    told = performance.now();
    port.postMessage({ t: 'said', said: all });
  };
  const turn = () => {
    const now = performance.now();
    if (told !== null && now - told > CATCH_UP * 1000) return room.pause();
    if (hidden && now - room.last < HIDDEN_EVERY) return undefined;
    said.push(...room.turn(hidden));
    return tell();
  };
  port.onmessage = async ({ data: m }) => {
    switch (m.t) {
      case 'start':
        try {
          room = new Room(await load(), m.seed, m.bots, m.mode);
          timer = setInterval(turn, every(m.mode));
          port.postMessage({ t: 'ready' });
        } catch (e) {
          port.postMessage({ t: 'failed', why: String(e.message || e) });
        }
        break;
      case 'send':
        room.send(m.text);
        break;
      case 'hidden':
        hidden = m.on;
        break;
      case 'taken':
        told = null;
        tell();
        break;
      case 'close':
        clearInterval(timer);
        break;
    }
  };
}
