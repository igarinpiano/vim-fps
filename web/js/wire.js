// The short form of what a host says (crates/vimfps/src/wire.rs is the other
// end, and says how it is made): pieces of one packed stream, read back into
// the very messages they stand for.

/// The form this page reads: it says so when it joins.
export const WIRE = 1;

const WINDOW = 32768;

/// Codes of 9 bits at most are looked up, longer ones are walked through.
const FAST = 9;

class Codes {
  /// From how long (bits) the code of each symbol is.
  constructor(lengths) {
    this.count = new Uint16Array(16);
    for (const n of lengths) this.count[n]++;
    this.count[0] = 0;
    const at = new Uint16Array(16);
    const code = new Uint16Array(16);
    for (let n = 1; n < 16; n++) {
      at[n] = at[n - 1] + this.count[n - 1];
      code[n] = (code[n - 1] + this.count[n - 1]) << 1;
    }
    this.symbols = new Uint16Array(lengths.length);
    /// By the next 9 bits: the symbol, and how many of them are its code.
    this.fast = new Uint16Array(1 << FAST);
    for (let s = 0; s < lengths.length; s++) {
      const n = lengths[s];
      if (!n) continue;
      this.symbols[at[n]++] = s;
      let c = code[n]++;
      if (n > FAST) continue;
      let back = 0;
      for (let k = 0; k < n; k++, c >>= 1) back = (back << 1) | (c & 1);
      for (let k = back; k < 1 << FAST; k += 1 << n) this.fast[k] = (n << 12) | s;
    }
  }
}

const LENGTH = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_MORE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const BACK = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const BACK_MORE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

let plain = null;
function plainCodes() {
  if (!plain) {
    const n = new Uint8Array(288).fill(8);
    n.fill(9, 144, 256);
    n.fill(7, 256, 280);
    plain = [new Codes(n), new Codes(new Uint8Array(30).fill(5))];
  }
  return plain;
}

/// Unpacks a raw deflate stream (RFC 1951) that comes in pieces, each of them
/// flushed (Z_SYNC_FLUSH: it ends with an empty block, at a whole byte). (The browser's own DecompressionStream gives what it
/// has read later, and not every one of them gives all of it at once.)
export class Inflater {
  constructor() {
    this.out = new Uint8Array(WINDOW * 4);
    this.restart();
  }

  restart() {
    this.end = 0;
  }

  /// What is in the next piece. (It is there until the next call.)
  push(bytes) {
    // What came before stays in reach: 32 KB of it.
    if (this.end > WINDOW * 2) {
      this.out.copyWithin(0, this.end - WINDOW, this.end);
      this.end = WINDOW;
    }
    const from = this.end;
    this.in = bytes;
    this.at = 0;
    this.hold = 0;
    this.held = 0;
    while (this.at < bytes.length) {
      this.bits(1);
      const kind = this.bits(2);
      if (kind === 0) this.stored();
      else if (kind === 1) this.packed(...plainCodes());
      else if (kind === 2) this.packed(...this.codes());
      else throw new Error('wire: not a block');
    }
    return this.out.subarray(from, this.end);
  }

  bits(n) {
    while (this.held < n) {
      if (this.at >= this.in.length) throw new Error('wire: cut off');
      this.hold |= this.in[this.at++] << this.held;
      this.held += 8;
    }
    const v = this.hold & ((1 << n) - 1);
    this.hold >>>= n;
    this.held -= n;
    return v;
  }

  symbol(codes) {
    while (this.held < 15 && this.at < this.in.length) {
      this.hold |= this.in[this.at++] << this.held;
      this.held += 8;
    }
    const quick = codes.fast[this.hold & ((1 << FAST) - 1)];
    if (quick) {
      const n = quick >> 12;
      if (n > this.held) throw new Error('wire: cut off');
      this.hold >>>= n;
      this.held -= n;
      return quick & 4095;
    }
    let code = 0;
    let first = 0;
    let index = 0;
    for (let n = 1; n < 16; n++) {
      code |= this.bits(1);
      const count = codes.count[n];
      if (code - count < first) return codes.symbols[index + code - first];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('wire: no such code');
  }

  room(n) {
    if (this.end + n <= this.out.length) return;
    const more = new Uint8Array(Math.max(this.out.length * 2, this.end + n));
    more.set(this.out.subarray(0, this.end));
    this.out = more;
  }

  stored() {
    // (From the next whole byte on.)
    this.at -= this.held >> 3;
    this.hold = 0;
    this.held = 0;
    const n = this.in[this.at] | (this.in[this.at + 1] << 8);
    this.at += 4;
    if (!(this.at + n <= this.in.length)) throw new Error('wire: cut off');
    this.room(n);
    this.out.set(this.in.subarray(this.at, this.at + n), this.end);
    this.at += n;
    this.end += n;
  }

  /// The codes of a block, themselves packed.
  codes() {
    const lit = this.bits(5) + 257;
    const all = lit + this.bits(5) + 1;
    const n = this.bits(4) + 4;
    const first = new Uint8Array(19);
    for (let i = 0; i < n; i++) first[ORDER[i]] = this.bits(3);
    const codes = new Codes(first);
    const lengths = new Uint8Array(all);
    for (let i = 0; i < all; ) {
      const s = this.symbol(codes);
      if (s < 16) {
        lengths[i++] = s;
        continue;
      }
      const again = s === 16 ? lengths[i - 1] : 0;
      const times = s === 16 ? 3 + this.bits(2) : s === 17 ? 3 + this.bits(3) : 11 + this.bits(7);
      lengths.fill(again, i, i + times);
      i += times;
    }
    return [new Codes(lengths.subarray(0, lit)), new Codes(lengths.subarray(lit))];
  }

  packed(codes, backs) {
    for (;;) {
      const s = this.symbol(codes);
      if (s === 256) return;
      if (s < 256) {
        if (this.end === this.out.length) this.room(1);
        this.out[this.end++] = s;
        continue;
      }
      const n = LENGTH[s - 257] + this.bits(LENGTH_MORE[s - 257]);
      const b = this.symbol(backs);
      const back = BACK[b] + this.bits(BACK_MORE[b]);
      if (!(back <= this.end)) throw new Error('wire: too far back');
      this.room(n);
      const { out } = this;
      // (One after the other: it may reach into what it writes.)
      for (let i = 0; i < n; i++, this.end++) out[this.end] = out[this.end - back];
    }
  }
}

/// One of a list, with what is new of it. (The one before stays as it is:
/// what is drawn lies between the two.)
function changed(was, set) {
  const now = { ...was, ...set };
  if (!set['-']) return now;
  delete now['-'];
  for (const k of set['-']) delete now[k];
  return now;
}

/// Reads what a host sends, in whichever form: `read(data)` gives the messages
/// in it, in the long form.
export class Reader {
  constructor() {
    this.inflater = new Inflater();
    this.text = new TextDecoder();
    /// The lists of the last message of each kind, by name: id -> one of it.
    this.lists = {};
    this.me = null;
  }

  read(data) {
    if (typeof data === 'string') {
      const m = JSON.parse(data);
      // (One's own part of the snapshots: it goes into those that follow.)
      if (m.t !== 'me') return [m];
      this.me = m.me;
      return [];
    }
    const bytes = new Uint8Array(data);
    if (bytes[0] === 1) {
      this.inflater.restart();
      this.lists = {};
    }
    const all = JSON.parse(this.text.decode(this.inflater.push(bytes.subarray(1))));
    return all.map((m) => (m.t === 'short' ? this.long(m) : m));
  }

  long({ m, lists }) {
    const before = this.lists[m.t] || {};
    const after = (this.lists[m.t] = {});
    for (const [name, { set, ids }] of Object.entries(lists)) {
      let all = before[name] || new Map();
      if (ids) all = new Map(ids.map((id) => [id, all.get(id)]));
      for (const one of set) all.set(one.id, changed(all.get(one.id), one));
      after[name] = all;
      m[name] = [...all.values()];
    }
    if (m.t === 'snap' && !m.watching) m.me = this.me;
    return m;
  }
}
