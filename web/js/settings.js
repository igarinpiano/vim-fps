// :set options. Vim syntax: `:set sens=120`, `:set noinvert`, `:set invert!`,
// `:set sens?`, `:set sens&`, `:set all&`, `:set sens+=10`, `:set nosmooth`.
// Pure module (storage is passed in) so it can be tested with node --test.

import { LEVELS } from './quality.js';
import { eqError } from './eq.js';
import { SPEAKER_MODES } from './surround.js';
import { DEFAULT_THEME, THEME_NAMES, findTheme } from './themes.js';

/// Longest player name, as the server counts it (NAME_MAX in
/// crates/vimfps-core: characters, not UTF-16 units).
export const NAME_MAX = 16;

/// The start of a text that fits in `max` characters, never cut inside one:
/// an emoji is two units of a string, and some are several characters in a
/// row. Half a pair is not text the server can read; it is left out.
export function cutText(text, max) {
  const whole = String(text).replace(/\p{Cs}/gu, '');
  const parts = typeof Intl !== 'undefined' && Intl.Segmenter ? [...new Intl.Segmenter().segment(whole)].map((p) => p.segment) : [...whole];
  let out = '';
  let n = 0;
  for (const p of parts) {
    n += [...p].length;
    if (n > max) break;
    out += p;
  }
  return out;
}

/// Whether the system is set to move less (Windows: animation effects off;
/// macOS, iOS: reduce motion): what shakes and flashes then starts out off.
const CALM = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/// (`canon`, for an enum: the value a spelling stands for, or null. `max`,
/// for a string: longer ones are cut to so many characters; `maxlen`:
/// longer ones are refused. `own`: it goes by the person or their device
/// (who they are, hands, ears, what they can stand to look at): a host does
/// not set it for them, see share().)
export const OPTIONS = {
  name: { own: true, type: 'string', def: '', max: NAME_MAX, desc: 'プレイヤー名 (16 文字まで、次の接続から)' },
  theme: {
    type: 'enum',
    values: THEME_NAMES,
    def: DEFAULT_THEME,
    canon: (v) => (findTheme(v) || { name: null }).name,
    desc: '見た目のテーマ。窓・HUD・3D の世界・効果音がまとめて変わる (:theme で試しながら選ぶ、:theme 95 で直接)',
  },
  worldtheme: { type: 'bool', def: true, desc: 'テーマを 3D の世界にも使う (off: 窓・HUD・音だけ。遠くの敵が見づらいテーマで)' },
  userskin: { type: 'bool', def: true, desc: '自分のスキン (:skin) と :texture の画像を使う (off: 見た目も効果音も、ホストと同梱の分だけ)' },
  minimap: { type: 'enum', values: ['auto', 'on', 'off'], def: 'auto', desc: 'ミニマップ (m のマップと同じ内容。auto: テーマが使うときだけ)' },
  forward: { own: true, type: 'enum', values: ['k', 'j'], def: 'k', desc: '前進キー (もう一方が後退)' },
  sensitivity: { type: 'number', def: 12, min: 0.5, max: 1440, alias: ['sens'], desc: 'スコープ (VIEW の 2 段階目) で長押ししたときの初速 (度/秒)。この速さで微調整' },
  accelafter: { type: 'number', def: 450, min: 0, max: 5000, alias: ['aa'], desc: '長押しがこの時間 (ミリ秒) を超えたら加速を始める' },
  accel: { type: 'number', def: 200, min: 0, max: Infinity, alias: ['acc'], desc: '視点移動の加速度 (度/秒²、inf で即最高速、0 で一定)' },
  maxspeed: { type: 'number', def: 220, min: 1, max: 2880, alias: ['maxs'], desc: '視点移動の最高速 (度/秒)' },
  adssens: { type: 'number', def: 24, min: 0.5, max: 1440, alias: ['as'], desc: '構え (VIEW の 1 段階目) で長押ししたときの速さ (度/秒)。加速はせず、ズーム率と zoomsens が掛かる' },
  step: { type: 'number', def: 0.2, min: 0.01, max: 90, desc: '短押し・回数指定 1 回で回る角度 (度)' },
  aimdelay: { type: 'number', def: 160, min: 0, max: 2000, desc: '押しっぱなしが連続移動になるまで (ミリ秒)' },
  fastlook: { type: 'number', def: 4, min: 1, max: 40, desc: 'Shift+hjkl (VIEW) の速度倍率' },
  zoomsens: { type: 'number', def: 1, min: 0.05, max: 4, desc: '構え・スコープ中の視点速度と 1 目盛りの倍率 (ズーム率に比例した値に掛ける)' },
  invert: { own: true, type: 'bool', def: false, desc: '視点の上下を反転' },
  turnangle: { type: 'number', def: 45, min: 1, max: 180, alias: ['ta'], desc: ', と . で回る角度 (度)' },
  fov: { type: 'number', def: 80, min: 40, max: 360, desc: '視野角 (度、画面の縦方向)。120 を超えると魚眼になり、360 で全方向が見える' },
  timeoutlen: { own: true, type: 'number', def: 1000, min: 50, max: 10000, alias: ['tm'], desc: 'dd や gt の 2 打目を待つ時間 (ミリ秒)' },
  volume: { own: true, type: 'number', def: 70, min: 0, max: 100, alias: ['vol'], desc: '音量 (0-100)' },
  speakers: { own: true, type: 'enum', values: SPEAKER_MODES, def: 'headphones', alias: ['spk'], desc: '音の出し方: headphones (ヘッドホンで立体音響) / stereo / quad / 5.1 / 7.1 (スピーカーの数だけチャンネルを出す) / auto (出力のチャンネル数で選ぶ)。:speakers で確認とテスト' },
  spatial: { own: true, type: 'bool', def: true, desc: '空間オーディオ: 遠くの音ほどこもる・壁や丘の向こうの音はこもって小さくなる・建物の中と外で響きが変わる (off: 方向と距離だけ)' },
  reverb: { own: true, type: 'number', def: 100, min: 0, max: 200, desc: '響き (残響) の大きさ (%)。0 で響きなし。spatial のときだけ' },
  eq: { own: true, type: 'string', def: 'off', maxlen: 600, validate: eqError, desc: 'イコライザー: プリセット名 (bass / steps など) か ls100:+6,pk3k:+3:1.4 のようなフィルターの並び (:eq で一覧とグラフ)' },
  showcmd: { type: 'bool', def: true, alias: ['sc'], desc: '入力途中のキーを表示' },
  quality: { own: true, type: 'enum', values: LEVELS, def: 'high', alias: ['qual'], desc: '細かさ: low / medium (軽い) / high (ふつう) / xhigh / max (画面の解像度のまま、省くものなし)。細かいほどきれいで、そのぶん重い。見える距離や当たりやすさは同じ。練習の計算の細かさは次の練習から' },
  showfps: { type: 'bool', def: false, desc: 'FPS を表示' },
  compass: { type: 'bool', def: true, desc: '索敵コンパス (銃声・足音・発見した敵の方向)' },
  markers: { type: 'bool', def: true, desc: '見えている敵の頭上に ▼ を表示' },
  touch: { own: true, type: 'enum', values: ['auto', 'on', 'off'], def: 'auto', desc: 'タッチ操作パッド (auto: タッチ端末で表示)' },
  killcam: { type: 'bool', def: true, desc: '復活なしで倒されたら、倒した相手の視点で観戦 (off: 自由視点)' },
  autojoin: { own: true, type: 'bool', def: true, desc: 'ホストのページでオフライン練習中に、管理者がサーバーの試合を始めたら自動で参加する (off: 知らせるだけ。:join で参加)' },
  autocam: { type: 'bool', def: true, desc: '観戦を自動カメラ (3D の中継視点。選手を自動で切り替え) で始める (観戦中は a で切り替え)' },
  autopip: { type: 'bool', def: true, desc: '上から見ているとき (自動カメラ・空から)、選手と相手、加わっている人の視点を小窓で表示' },
  pips: { type: 'number', def: 8, min: 1, max: 8, desc: '小窓を同時に出す数の上限 (画面の広さと描く速さに合わせて、この数までで自動で決まる)' },
  dmgnum: { type: 'bool', def: true, desc: '当てたダメージを数字で表示' },
  nameplates: { type: 'bool', def: true, desc: '頭上に名前を表示' },
  cardboard: { type: 'bool', def: true, desc: '段ボールの銃を、地面に落ちている銃と他の選手が持つ銃 (観戦や上から見下ろす視点で見えるもの) にも使う (off: 自分や観戦中の選手が手に持つ銃だけ)' },
  hpbars: { type: 'bool', def: true, desc: '頭上に体力ゲージ (観戦中・オフライン練習で表示)' },
  netstat: { type: 'bool', def: false, desc: 'FPS と通信統計 (ping・受信間隔・通信量) を表示' },
  // ---- smoothing: `:set nosmooth` turns all of these off ----
  adsanim: { type: 'bool', def: true, smooth: true, desc: 'ADS・スコープの切り替えを滑らかに (off: 瞬時)' },
  moveaccel: { type: 'bool', def: true, smooth: true, desc: '移動の加速・減速 (off: 加速度無限大)' },
  turnanim: { type: 'bool', def: true, smooth: true, desc: ', . ~ の旋回を滑らかに (off: 瞬時)' },
  interp: { type: 'bool', def: true, smooth: true, desc: '他プレイヤーの位置を補間 (off: 受信した位置そのまま)' },
  bob: { own: true, type: 'bool', def: !CALM, smooth: true, desc: '歩行の揺れ・射撃の反動の表示 (OS で動きを減らす設定にしていると、はじめは off)' },
  uianim: { own: true, type: 'bool', def: !CALM, smooth: true, desc: '画面のアニメーション (通知のフェード、爆発など。はじめの値は bob と同じ)' },
};

/// Pseudo-option: all smoothing options at once.
export const SMOOTH_GROUP = Object.keys(OPTIONS).filter((k) => OPTIONS[k].smooth);

/// Where a plain Storage (localStorage) keeps the options. The game itself
/// passes a section of the profile (profile.js), which holds everything.
const STORAGE_KEY = 'vimfps.settings.v1';

/// A store is { read() → object | null, write(object) }. A Storage-like
/// object (getItem / setItem) is wrapped into one.
function toStore(storage) {
  if (!storage) return null;
  if (typeof storage.read === 'function') return storage;
  return {
    read: () => JSON.parse(storage.getItem(STORAGE_KEY) || 'null'),
    write: (o) => storage.setItem(STORAGE_KEY, JSON.stringify(o)),
  };
}

export function resolveName(name) {
  if (name === 'smooth') return 'smooth';
  // (Only our own names: every object also has a `constructor`.)
  if (Object.hasOwn(OPTIONS, name)) return name;
  for (const [k, o] of Object.entries(OPTIONS)) {
    if (o.alias && o.alias.includes(name)) return k;
  }
  return null;
}

/// `compass=on`, as a host's `set` has it (crates/vimfps/src/admin.rs).
const ON = ['on', 'yes', 'true', '1'];
const OFF = ['off', 'no', 'false', '0'];
/// ... true, false, or null: neither.
function switched(v) {
  const w = v.toLowerCase();
  return ON.includes(w) ? true : OFF.includes(w) ? false : null;
}

/// What `v` means for an enum option (some take other spellings), or null.
function enumValue(o, v) {
  const c = o.canon ? o.canon(v) : v;
  return o.values.includes(c) ? c : null;
}

export class Settings {
  constructor(storage) {
    this.store = toStore(storage);
    this.values = {};
    for (const [k, o] of Object.entries(OPTIONS)) this.values[k] = o.def;
    // What the host sets for everyone (share).
    this.shared = {};
    // Whether that is only how it was (a replay): what is set here goes over
    // it, and which options that has been.
    this.lent = false;
    this.taken = new Set();
    this.listeners = [];
    // What was set here since the last save.
    this.unsaved = new Set();
    this.load();
  }

  /// The value in force.
  get(k) {
    if (k === 'smooth') return SMOOTH_GROUP.every((g) => this.get(g));
    return this.isShared(k) ? this.shared[k] : this.values[k];
  }

  /// The value set here, which may not be the one in force (share).
  own(k) {
    return k === 'smooth' ? SMOOTH_GROUP.every((g) => this.values[g]) : this.values[k];
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  /// `keep`: false for one that is only tried on, and not to be saved.
  set(k, v, keep = true) {
    if (this.lent) {
      delete this.shared[k];
      this.taken.add(k);
    }
    this.values[k] = v;
    if (keep) this.unsaved.add(k);
    if (!this.isShared(k)) for (const fn of this.listeners) fn(k, v);
  }

  /// What a host has set for everyone, as words of `:set`
  /// (['theme=95', 'nocompass']; none: nothing). It goes over what is set
  /// here, which stays as it is underneath: in `values`, in the storage, in
  /// .vimfpsrc; and it is in force again once this is called without it.
  /// `lent`: of a match that is only watched again. Whoever watches may set
  /// it otherwise, and then it stays so.
  share(words, lent = false) {
    const was = Object.keys(OPTIONS).map((k) => [k, this.get(k)]);
    const theirs = new Settings(null);
    this.shared = {};
    if (!lent) this.taken.clear();
    this.lent = lent;
    for (const w of words) {
      const r = theirs.command([w]);
      if (r.error) continue;
      for (const k of [...r.changed, ...r.same]) {
        if (Object.hasOwn(OPTIONS, k) && !OPTIONS[k].own && !this.taken.has(k)) this.shared[k] = theirs.get(k);
      }
    }
    for (const [k, v] of was) {
      if (this.get(k) !== v) for (const fn of this.listeners) fn(k, this.get(k));
    }
  }

  isShared(k) {
    return k === 'smooth' ? SMOOTH_GROUP.some((g) => this.isShared(g)) : Object.hasOwn(this.shared, k);
  }

  /// Whether it is from a replay, and one's own word takes its place.
  isLent(k) {
    return this.lent && this.isShared(k);
  }

  /// What `:set` starts from (`+=`, `!`): what one sees, where one's own is
  /// what counts.
  base(k) {
    return this.isLent(k) ? this.get(k) : this.own(k);
  }

  /// One that was tried on goes back: `own` is what is set here, `theirs`
  /// (null: none) what a replay had over it.
  putBack(k, own, theirs) {
    this.set(k, own, false);
    if (theirs === null) return;
    this.taken.delete(k);
    this.shared[k] = theirs;
    for (const fn of this.listeners) fn(k, theirs);
  }

  /// All that is shared, as words of `:set`.
  sharedWords() {
    return Object.keys(this.shared).map((k) => this.format(k).trim());
  }

  load() {
    if (!this.store) return;
    try {
      const saved = this.store.read();
      if (!saved || typeof saved !== 'object') return;
      for (const [k, v] of Object.entries(saved)) {
        if (!Object.hasOwn(OPTIONS, k)) continue;
        const o = OPTIONS[k];
        if (o.type === 'number' && (typeof v === 'number' || v === 'inf')) this.values[k] = v === 'inf' ? Infinity : v;
        else if (o.type === 'bool' && typeof v === 'boolean') this.values[k] = v;
        else if (o.type === 'enum' && enumValue(o, v) != null) this.values[k] = enumValue(o, v);
        else if (o.type === 'string' && typeof v === 'string' && !(o.validate && o.validate(v))) this.values[k] = o.max ? cutText(v, o.max) : v;
      }
    } catch {
      // Unreadable storage: keep the defaults.
    }
  }

  /// Writes what was set here into what is stored now: another tab may
  /// have saved options of its own since this one read them. `all`: every
  /// option as it is here (:w).
  save(all = false) {
    if (!this.store) return;
    let out = {};
    try {
      out = { ...(this.store.read() || {}) };
    } catch {
      // Unreadable: written anew.
      all = true;
    }
    for (const k of all ? Object.keys(OPTIONS) : this.unsaved) {
      const v = this.values[k];
      if (v === OPTIONS[k].def) delete out[k];
      else out[k] = v === Infinity ? 'inf' : v;
    }
    try {
      this.store.write(out);
      this.unsaved.clear();
    } catch {
      // Private mode etc.: settings last for this page only.
    }
  }

  /// An option as `:set` shows it. `v`: another value than the one in force.
  format(k, v = this.get(k)) {
    if (k === 'smooth') return v ? '  smooth' : 'nosmooth';
    if (OPTIONS[k].type === 'bool') return (v ? '  ' : 'no') + k;
    return `  ${k}=${v === Infinity ? 'inf' : v}`;
  }

  /// ... and, where that is the host's, with your own beside it.
  line(k) {
    const own = this.format(k, this.own(k)).trim();
    return `${this.format(k)}${this.isShared(k) ? `  (${this.lent ? 'リプレイの' : ''}ホスト。自分の設定: ${own})` : ''}`;
  }

  /// The options that differ from their defaults, as `:set` arguments
  /// (for .vimfpsrc, which escapes them): ['adssens=30', 'nocompass'].
  changedArgs() {
    const out = [];
    for (const [k, o] of Object.entries(OPTIONS)) {
      const v = this.values[k];
      if (v === o.def) continue;
      if (o.type === 'bool') out.push(`${v ? '' : 'no'}${k}`);
      else out.push(`${k}=${v === Infinity ? 'inf' : v}`);
    }
    return out;
  }

  /// Runs the arguments of `:set` (a string, or tokens already split, as
  /// .vimfpsrc does: there `name=a\ b` keeps its space). Returns
  /// { lines, error, left, changed, same, held, notes }: what to print, what
  /// went wrong, the words after it, the options changed, those named that
  /// already were so, those of both that wait underneath the host's (share),
  /// and what else there is to say. As in Vim, an error ends it there and what
  /// came before stays set (and saved).
  command(args) {
    const lines = [];
    const changed = [];
    const same = [];
    const notes = [];
    const out = (error, left = []) => ({
      lines,
      error,
      left,
      changed: [...new Set(changed)],
      same: same.filter((k) => !changed.includes(k)),
      held: [...new Set([...changed, ...same])].filter((k) => this.isShared(k)),
      notes,
    });
    const tokens = Array.isArray(args) ? args : args.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      // Like Vim: the options that differ from their defaults.
      for (const [k, o] of Object.entries(OPTIONS)) {
        if (this.values[k] !== o.def || this.isShared(k)) lines.push(this.line(k));
      }
      if (lines.length === 0) lines.push('(すべて初期値です)');
      return out(null);
    }
    let error = null;
    let n = 0;
    while (n < tokens.length && !error) error = this.one(tokens[n++], lines, changed, same, notes);
    if (changed.length) this.save();
    return out(error, tokens.slice(n));
  }

  /// Sets an option, unless it is so already.
  put(k, v, changed, same) {
    if (this.values[k] === v && !this.isLent(k)) {
      same.push(k);
      return;
    }
    this.set(k, v);
    changed.push(k);
  }

  one(tok, lines, changed, same, notes) {
    if (tok === 'all') {
      for (const k of [...Object.keys(OPTIONS), 'smooth']) lines.push(this.line(k));
      return null;
    }
    if (tok === 'all&') {
      for (const [k, o] of Object.entries(OPTIONS)) {
        if (this.values[k] !== o.def || this.isLent(k)) this.put(k, o.def, changed, same);
        // (Another tab may have stored one that is as it was here.)
        this.unsaved.add(k);
      }
      if (!changed.length) {
        this.save();
        same.push('all');
      }
      return null;
    }
    const m = tok.match(/^([a-z]+)(\?|&|!|\+=|-=|\^=|=|:)?(.*)$/);
    if (!m) return `E518: Unknown option: ${tok}`;
    let [, rawName, op, val] = m;
    let neg = false;
    let inv = false;
    let name = resolveName(rawName);
    if (!name && rawName.startsWith('no')) {
      name = resolveName(rawName.slice(2));
      neg = true;
    } else if (!name && rawName.startsWith('inv')) {
      name = resolveName(rawName.slice(3));
      inv = true;
    }
    if (!name) return `E518: Unknown option: ${rawName}`;

    if (name === 'smooth') {
      let v;
      if (op === '?') {
        lines.push(this.line('smooth'));
        return null;
      } else if (op === '&') v = true;
      else if (op === '!' || (inv && !op)) v = !this.base('smooth');
      else if (!op) v = !neg;
      else if (op === '=' && !neg && !inv && switched(val) !== null) v = switched(val);
      else return `E474: Invalid argument: ${tok} (smooth / nosmooth)`;
      const left = SMOOTH_GROUP.filter((g) => this.values[g] !== v || this.isLent(g));
      if (!left.length) same.push('smooth');
      for (const g of left) this.put(g, v, changed, same);
      return null;
    }

    const o = OPTIONS[name];
    if (op === '?') {
      lines.push(this.line(name));
      return null;
    }
    if (op === '&') {
      this.put(name, o.def, changed, same);
      return null;
    }
    if (o.type === 'bool') {
      let v;
      if (op === '!' || (inv && !op)) v = !this.base(name);
      else if (!op) v = !neg;
      // (Vim knows no such thing. But a host's `set` takes it, and some
      // options here are on, off or auto.)
      else if (op === '=' && !neg && !inv && switched(val) !== null) v = switched(val);
      else return `E474: Invalid argument: ${tok} (${name} / no${name})`;
      this.put(name, v, changed, same);
      return null;
    }
    if (neg || inv || op === '!') return `E474: Invalid argument: ${tok}`;
    if (!op) {
      // `:set sens` shows the value, as in Vim.
      lines.push(this.line(name));
      return null;
    }
    let v;
    if (o.type === 'number') {
      const n = val === 'inf' ? Infinity : Number(val);
      if (val === '' || Number.isNaN(n)) return `E521: Number required after =: ${tok}`;
      const cur = this.base(name);
      if (op === '+=') v = cur + n;
      else if (op === '-=') v = cur - n;
      else if (op === '^=') v = cur * n;
      else v = n;
      // (inf - inf is not a number, and no comparison catches it.)
      if (Number.isNaN(v) || v < o.min || v > o.max) return `E474: Invalid argument: ${tok} (${o.min}〜${o.max === Infinity ? 'inf' : o.max})`;
    } else if (o.type === 'enum') {
      v = ['=', ':'].includes(op) ? enumValue(o, val) : null;
      if (v == null) return `E474: Invalid argument: ${tok} (${o.values.join(' / ')})`;
    } else {
      if (!['=', ':'].includes(op)) return `E474: Invalid argument: ${tok}`;
      if (o.maxlen && val.length > o.maxlen) return `E474: Invalid argument: ${name} (${o.maxlen} 文字まで)`;
      v = o.max ? cutText(val, o.max) : val;
      if (v !== val) notes.push(`${name} は ${o.max} 文字までです。「${v}」にしました`);
      const bad = o.validate && o.validate(v);
      if (bad) return `E474: Invalid argument: ${tok} (${bad})`;
    }
    this.put(name, v, changed, same);
    return null;
  }

  /// Completion candidates for a partial option name. `no…` and `inv…` go
  /// with on/off options only.
  complete(prefix) {
    const names = [...Object.keys(OPTIONS), 'smooth', 'all'].filter((n) => n.startsWith(prefix));
    for (const p of ['no', 'inv']) {
      if (!prefix.startsWith(p)) continue;
      const rest = prefix.slice(p.length);
      for (const [k, o] of Object.entries(OPTIONS)) if (o.type === 'bool' && k.startsWith(rest)) names.push(p + k);
      if ('smooth'.startsWith(rest)) names.push(`${p}smooth`);
    }
    return names;
  }

  /// ... and for a partial value, after `name=`: the values of an option
  /// that has a list of them (on, off); of any other the value it has now, to change
  /// (as Vim does).
  completeValue(rawName, prefix) {
    const name = resolveName(rawName);
    const o = Object.hasOwn(OPTIONS, name) ? OPTIONS[name] : null;
    if (name === 'smooth' || (o && o.type === 'bool')) return ['on', 'off'].filter((v) => v.startsWith(prefix));
    if (!o) return [];
    if (o.type === 'enum') return o.values.filter((v) => v.startsWith(prefix));
    const v = this.values[name];
    return prefix || v === '' ? [] : [v === Infinity ? 'inf' : String(v)];
  }
}
