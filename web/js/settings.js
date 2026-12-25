// :set options. Vim syntax: `:set sens=120`, `:set noinvert`, `:set invert!`,
// `:set sens?`, `:set sens&`, `:set all&`, `:set sens+=10`, `:set nosmooth`.
// Pure module (storage is passed in) so it can be tested with node --test.

import { eqError } from './eq.js';
import { SPEAKER_MODES } from './surround.js';
import { DEFAULT_THEME, THEME_NAMES, findTheme } from './themes.js';

/// (`canon`, for an enum: the value a spelling stands for, or null.)
export const OPTIONS = {
  name: { type: 'string', def: '', desc: 'プレイヤー名 (次の接続から)' },
  theme: {
    type: 'enum',
    values: THEME_NAMES,
    def: DEFAULT_THEME,
    canon: (v) => (findTheme(v) || { name: null }).name,
    desc: '見た目のテーマ。窓・HUD・3D の世界・効果音がまとめて変わる (:theme で試しながら選ぶ、:theme 95 で直接)',
  },
  worldtheme: { type: 'bool', def: true, desc: 'テーマを 3D の世界にも使う (off: 窓・HUD・音だけ。遠くの敵が見づらいテーマで)' },
  minimap: { type: 'enum', values: ['auto', 'on', 'off'], def: 'auto', desc: 'ミニマップ (m のマップと同じ内容。auto: テーマが使うときだけ)' },
  forward: { type: 'enum', values: ['k', 'j'], def: 'k', desc: '前進キー (もう一方が後退)' },
  sensitivity: { type: 'number', def: 12, min: 0.5, max: 1440, alias: ['sens'], desc: 'スコープ (VIEW の 2 段階目) で長押ししたときの初速 (度/秒)。この速さで微調整' },
  accelafter: { type: 'number', def: 450, min: 0, max: 5000, alias: ['aa'], desc: '長押しがこの時間 (ミリ秒) を超えたら加速を始める' },
  accel: { type: 'number', def: 200, min: 0, max: Infinity, alias: ['acc'], desc: '視点移動の加速度 (度/秒²、inf で即最高速、0 で一定)' },
  maxspeed: { type: 'number', def: 220, min: 1, max: 2880, alias: ['maxs'], desc: '視点移動の最高速 (度/秒)' },
  adssens: { type: 'number', def: 24, min: 0.5, max: 1440, alias: ['as'], desc: '構え (VIEW の 1 段階目) で長押ししたときの速さ (度/秒)。加速はせず、ズーム率と zoomsens が掛かる' },
  step: { type: 'number', def: 0.2, min: 0.01, max: 90, desc: '短押し・回数指定 1 回で回る角度 (度)' },
  aimdelay: { type: 'number', def: 160, min: 0, max: 2000, desc: '押しっぱなしが連続移動になるまで (ミリ秒)' },
  fastlook: { type: 'number', def: 4, min: 1, max: 40, desc: 'Shift+hjkl (VIEW) の速度倍率' },
  zoomsens: { type: 'number', def: 1, min: 0.05, max: 4, desc: '構え・スコープ中の視点速度と 1 目盛りの倍率 (ズーム率に比例した値に掛ける)' },
  invert: { type: 'bool', def: false, desc: '視点の上下を反転' },
  turnangle: { type: 'number', def: 45, min: 1, max: 180, alias: ['ta'], desc: ', と . で回る角度 (度)' },
  fov: { type: 'number', def: 80, min: 40, max: 360, desc: '視野角 (度、画面の縦方向)。120 を超えると魚眼になり、360 で全方向が見える' },
  timeoutlen: { type: 'number', def: 1000, min: 50, max: 10000, alias: ['tm'], desc: 'dd や gt の 2 打目を待つ時間 (ミリ秒)' },
  volume: { type: 'number', def: 70, min: 0, max: 100, alias: ['vol'], desc: '音量 (0-100)' },
  speakers: { type: 'enum', values: SPEAKER_MODES, def: 'headphones', alias: ['spk'], desc: '音の出し方: headphones (ヘッドホンで立体音響) / stereo / quad / 5.1 / 7.1 (スピーカーの数だけチャンネルを出す) / auto (出力のチャンネル数で選ぶ)。:speakers で確認とテスト' },
  spatial: { type: 'bool', def: true, desc: '空間オーディオ: 遠くの音ほどこもる・壁や丘の向こうの音はこもって小さくなる・建物の中と外で響きが変わる (off: 方向と距離だけ)' },
  reverb: { type: 'number', def: 100, min: 0, max: 200, desc: '響き (残響) の大きさ (%)。0 で響きなし。spatial のときだけ' },
  eq: { type: 'string', def: 'off', maxlen: 600, validate: eqError, desc: 'イコライザー: プリセット名 (bass / steps など) か ls100:+6,pk3k:+3:1.4 のようなフィルターの並び (:eq で一覧とグラフ)' },
  showcmd: { type: 'bool', def: true, alias: ['sc'], desc: '入力途中のキーを表示' },
  showfps: { type: 'bool', def: false, desc: 'FPS を表示' },
  compass: { type: 'bool', def: true, desc: '索敵コンパス (銃声・足音・発見した敵の方向)' },
  markers: { type: 'bool', def: true, desc: '見えている敵の頭上に ▼ を表示' },
  touch: { type: 'enum', values: ['auto', 'on', 'off'], def: 'auto', desc: 'タッチ操作パッド (auto: タッチ端末で表示)' },
  killcam: { type: 'bool', def: true, desc: '復活なしで倒されたら、倒した相手の視点で観戦 (off: 自由視点)' },
  autojoin: { type: 'bool', def: true, desc: 'ホストのページでオフライン練習中に、管理者がサーバーの試合を始めたら自動で参加する (off: 知らせるだけ。:join で参加)' },
  autocam: { type: 'bool', def: true, desc: '観戦を自動カメラ (3D の中継視点。選手を自動で切り替え) で始める (観戦中は a で切り替え)' },
  autopip: { type: 'bool', def: true, desc: '自動カメラ中、追っている選手の視点を小窓 (ワイプ) で表示 (画面が広いときだけ)' },
  dmgnum: { type: 'bool', def: true, desc: '当てたダメージを数字で表示' },
  nameplates: { type: 'bool', def: true, desc: '頭上に名前を表示' },
  cardboard: { type: 'bool', def: true, desc: '段ボールの銃を、地面に落ちている銃と他の選手が持つ銃 (観戦や上から見下ろす視点で見えるもの) にも使う (off: 自分や観戦中の選手が手に持つ銃だけ)' },
  hpbars: { type: 'bool', def: true, desc: '頭上に体力ゲージ (観戦中・オフライン練習で表示)' },
  netstat: { type: 'bool', def: false, desc: '通信統計 (ping・受信間隔・通信量) を表示' },
  // ---- smoothing: `:set nosmooth` turns all of these off ----
  adsanim: { type: 'bool', def: true, smooth: true, desc: 'ADS・スコープの切り替えを滑らかに (off: 瞬時)' },
  moveaccel: { type: 'bool', def: true, smooth: true, desc: '移動の加速・減速 (off: 加速度無限大)' },
  turnanim: { type: 'bool', def: true, smooth: true, desc: ', . ~ の旋回を滑らかに (off: 瞬時)' },
  interp: { type: 'bool', def: true, smooth: true, desc: '他プレイヤーの位置を補間 (off: 受信した位置そのまま)' },
  bob: { type: 'bool', def: true, smooth: true, desc: '歩行の揺れ・射撃の反動の表示' },
  uianim: { type: 'bool', def: true, smooth: true, desc: '画面のアニメーション (通知のフェード、爆発など)' },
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
  if (OPTIONS[name]) return name;
  for (const [k, o] of Object.entries(OPTIONS)) {
    if (o.alias && o.alias.includes(name)) return k;
  }
  return null;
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
    this.listeners = [];
    this.load();
  }

  get(k) {
    if (k === 'smooth') return SMOOTH_GROUP.every((g) => this.values[g]);
    return this.values[k];
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  set(k, v) {
    this.values[k] = v;
    for (const fn of this.listeners) fn(k, v);
  }

  load() {
    if (!this.store) return;
    try {
      const saved = this.store.read();
      if (!saved || typeof saved !== 'object') return;
      for (const [k, v] of Object.entries(saved)) {
        if (!OPTIONS[k]) continue;
        const o = OPTIONS[k];
        if (o.type === 'number' && (typeof v === 'number' || v === 'inf')) this.values[k] = v === 'inf' ? Infinity : v;
        else if (o.type === 'bool' && typeof v === 'boolean') this.values[k] = v;
        else if (o.type === 'enum' && enumValue(o, v) != null) this.values[k] = enumValue(o, v);
        else if (o.type === 'string' && typeof v === 'string' && !(o.validate && o.validate(v))) this.values[k] = v;
      }
    } catch {
      // Unreadable storage: keep the defaults.
    }
  }

  save() {
    if (!this.store) return;
    const out = {};
    for (const [k, o] of Object.entries(OPTIONS)) {
      const v = this.values[k];
      if (v !== o.def) out[k] = v === Infinity ? 'inf' : v;
    }
    try {
      this.store.write(out);
    } catch {
      // Private mode etc.: settings last for this page only.
    }
  }

  format(k) {
    if (k === 'smooth') return this.get('smooth') ? '  smooth' : 'nosmooth';
    const o = OPTIONS[k];
    const v = this.values[k];
    if (o.type === 'bool') return (v ? '  ' : 'no') + k;
    if (v === Infinity) return `  ${k}=inf`;
    return `  ${k}=${v}`;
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
  /// { lines, error, changed }.
  command(args) {
    const lines = [];
    const changed = [];
    const tokens = Array.isArray(args) ? args : args.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      // Like Vim: the options that differ from their defaults.
      for (const [k, o] of Object.entries(OPTIONS)) {
        if (this.values[k] !== o.def) lines.push(this.format(k));
      }
      if (lines.length === 0) lines.push('(すべて初期値です)');
      return { lines, error: null, changed };
    }
    for (const tok of tokens) {
      const err = this.one(tok, lines, changed);
      if (err) return { lines, error: err, changed };
    }
    if (changed.length) this.save();
    return { lines, error: null, changed };
  }

  one(tok, lines, changed) {
    if (tok === 'all') {
      for (const k of Object.keys(OPTIONS)) lines.push(this.format(k));
      lines.push(this.format('smooth'));
      return null;
    }
    if (tok === 'all&') {
      for (const [k, o] of Object.entries(OPTIONS)) {
        if (this.values[k] !== o.def) {
          this.set(k, o.def);
          changed.push(k);
        }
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
        lines.push(this.format('smooth'));
        return null;
      } else if (op === '&') v = true;
      else if (op === '!' || inv) v = !this.get('smooth');
      else if (!op) v = !neg;
      else return `E474: Invalid argument: ${tok}`;
      for (const g of SMOOTH_GROUP) {
        if (this.values[g] !== v) {
          this.set(g, v);
          changed.push(g);
        }
      }
      return null;
    }

    const o = OPTIONS[name];
    if (op === '?') {
      lines.push(this.format(name));
      return null;
    }
    if (op === '&') {
      if (this.values[name] !== o.def) {
        this.set(name, o.def);
        changed.push(name);
      }
      return null;
    }
    if (o.type === 'bool') {
      let v;
      if (op === '!' || inv) v = !this.values[name];
      else if (!op) v = !neg;
      else return `E474: Invalid argument: ${tok}`;
      if (this.values[name] !== v) {
        this.set(name, v);
        changed.push(name);
      }
      return null;
    }
    if (neg || inv || op === '!') return `E474: Invalid argument: ${tok}`;
    if (!op) {
      // `:set sens` shows the value, as in Vim.
      lines.push(this.format(name));
      return null;
    }
    let v;
    if (o.type === 'number') {
      const n = val === 'inf' ? Infinity : Number(val);
      if (val === '' || Number.isNaN(n)) return `E521: Number required after =: ${tok}`;
      const cur = this.values[name];
      if (op === '+=') v = cur + n;
      else if (op === '-=') v = cur - n;
      else if (op === '^=') v = cur * n;
      else v = n;
      if (v < o.min || v > o.max) return `E474: Invalid argument: ${tok} (${o.min}〜${o.max === Infinity ? 'inf' : o.max})`;
    } else if (o.type === 'enum') {
      v = ['=', ':'].includes(op) ? enumValue(o, val) : null;
      if (v == null) return `E474: Invalid argument: ${tok} (${o.values.join(' / ')})`;
    } else {
      if (!['=', ':'].includes(op)) return `E474: Invalid argument: ${tok}`;
      if (o.maxlen && val.length > o.maxlen) return `E474: Invalid argument: ${name} (${o.maxlen} 文字まで)`;
      v = val.slice(0, o.maxlen || 16);
      const bad = o.validate && o.validate(v);
      if (bad) return `E474: Invalid argument: ${tok} (${bad})`;
    }
    if (this.values[name] !== v) {
      this.set(name, v);
      changed.push(name);
    }
    return null;
  }

  /// Completion candidates for a partial option name.
  complete(prefix) {
    const names = [...Object.keys(OPTIONS), 'smooth', 'all'];
    return names.filter((n) => n.startsWith(prefix));
  }

  /// ... and for a partial value, after `name=` (options with a fixed list
  /// of values only).
  completeValue(rawName, prefix) {
    const o = OPTIONS[resolveName(rawName)];
    return o && o.type === 'enum' ? o.values.filter((v) => v.startsWith(prefix)) : [];
  }
}
