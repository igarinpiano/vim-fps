// vim-fps browser client: title menu, connection, input, prediction, HUD.

import { BenchWindow } from './benchwin.js';
import { Replay, ReplayPlayer, SUFFIX, isReplay, parseTime } from './replay.js';
import { Reel } from './reel.js';
import { Settings, OPTIONS, SMOOTH_GROUP, cutText } from './settings.js';
import { Vim, Aim, MODES, plainKey } from './vim.js';
import { frames } from './frames.js';
import { WsConnection, LocalConnection, parseServerUrl, PROTOCOL } from './net.js';
import { World, wantVelocity, eyeHeight, GUNS, ITEMS, inHands, doing, ACCEL, RUN_SPEED, SNEAK_SPEED, wrapAngle, bearing, TANK, tankHold, pushOutOfTanks } from './world.js';
import { TouchPad } from './touch.js';
import { Director } from './director.js';
import { Sound, EVENT_SOUNDS } from './audio.js';
import { TEXTURE_SLOTS, MAX_TEXTURE_BYTES, TextureStore, slotOf, parseSize, loadImage, fetchPack } from './textures.js';
import { Profile } from './profile.js';
import { parseRc, applyRc, buildRc, customCommand, customNumber, tokenize, stepChoice, isRcName, CUSTOM_DEFAULTS, MAX_BOTS_BROWSER, RC_NAME, DOC_URL } from './rc.js';
import { candidates } from './complete.js';
import { places, placeText } from './ranks.js';
import { SkinStore, mergeSkins, skinLayer, skinName, readBundle, readZip, writeZip, filesFromDrop, UI_VARS } from './skin.js';
import { VERSION } from './version.js';
import { halfWidth } from './lens.js';
import { Callouts, RING, freeArea, project, windowSize } from './callout.js';
import { BOOT_TIME, deathScreen } from './death.js';
import { EQ_PRESETS, EQ_TYPE_NAMES, parseEq, formatEq, eqGraph, apoToEq, looksLikeApo } from './eq.js';
import { Screen, lagFor, practicePace } from './quality.js';
import { THEMES, DEFAULT_THEME, findTheme } from './themes.js';
import { ThemeHud } from './themehud.js';
import { decorate, lettering } from './themedeco.js';
import { paint } from './worldart.js';
import { Radar, inShades, mapColors, mapLegend, paintField, paintPickup, paintRing } from './mapview.js';

const $ = (id) => document.getElementById(id);
const DEG = Math.PI / 180;

const storage = (() => {
  try {
    const s = window.localStorage;
    s.getItem('x');
    return s;
  } catch {
    return null;
  }
})();
// Everything kept between visits (one localStorage key); its text form is
// .vimfpsrc (:mkvimrc / :source).
const profile = new Profile(storage);
const settings = new Settings(profile.section('set'));
const sound = new Sound(settings);
const aim = new Aim(settings);
let renderer = null;
let serverInfo = null;
// The theme on (:theme, themes.js). What it words or colours asks here.
let theme = findTheme(settings.get('theme')) || THEMES[0];

// ---------------------------------------------------------------- state

const game = {
  conn: null,
  practice: false,
  myId: null,
  map: null,
  world: null,
  roster: new Map(),
  snaps: [],
  /// How far behind the newest of them the others are shown (ms).
  lag: 100,
  grenades: [],
  me: null,
  left: 0,
  intermission: null,
  // Waiting for the host's admin to start the match, and the countdown
  // once they have.
  lobby: false,
  countdown: null,
  // The results end in the waiting room (a host's admin starts the next match).
  toLobby: false,
  pos: { x: 0, y: 0, z: 0 },
  vel: { x: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  alive: false,
  held: { fwd: false, back: false, left: false, right: false },
  // {n}hjkl under way: { dir, metres: left to go }, in a tank { dir, secs }.
  timed: null,
  shiftDown: false,
  sneak: false,
  fire: false,
  ads: false,
  zoom: 0,
  fov: 80,
  adsK: 0,
  turnLeft: 0,
  lastSend: 0,
  lastInput: '',
  lastHeld: '',
  pings: new Map(),
  pingSeq: 0,
  ping: null,
  steps: new Map(),
  specs: null,
  // Recent gunfire of others: {x, z, t, id}; spotted (*): id -> until.
  shots: [],
  spotted: new Map(),
  seen: new Map(),
  myStep: 0,
  bob: 0,
  kick: 0,
  // Kills since you last (re)spawned (some themes show them).
  streak: 0,
  // How good the bots are (1 to 5).
  botSkill: 3,
  // What the host sets for everyone, as words of :set (takeShared).
  shared: [],
  // Watching (spectator, or out of a no-respawn round): whom we follow
  // (player id), or a free camera {x, y, z, yaw, pitch}.
  watching: false,
  follow: null,
  keep: null, // the one player to stay with, asked for by name (:follow)
  fell: null, // { id, at, by }: whom one watched, just fallen
  free: null,
  // The automatic camera (director.js) is on, and its director.
  auto: false,
  director: null,
  bsodPending: false,
  range: false,
  respawnMode: true,
  // Tanks on the field (latest snapshot), the one you drive (its id) and
  // where it is drawn (smoothed between snapshots).
  tanks: [],
  myTank: null,
  tankView: null,
  // The ring: {x, z, r, nx, nz, nr, t, shrinking, dps, stage} or null.
  ring: null,
};

/// The time of the things in the match (ms): shots, marks, who fought whom. A
/// replay's stands still when it does, and runs as fast as it.
const matchNow = () => (game.replay ? game.replay.flow : performance.now());

function resetGame() {
  Object.assign(game, {
    conn: null,
    replay: null,
    practice: false,
    offlineName: null,
    myId: null,
    map: null,
    world: null,
    snaps: [],
    grenades: [],
    me: null,
    alive: false,
    timed: null,
    fire: false,
    ads: false,
    zoom: 0,
    turnLeft: 0,
    streak: 0,
    botSkill: 3,
    shared: [],
    ownLook: false,
    ranked: 0,
    intermission: null,
    lobby: false,
    countdown: null,
    toLobby: false,
    lastInput: '',
    watching: false,
    follow: null,
    keep: null,
    fell: null,
    free: null,
    auto: false,
    director: null,
    bsodPending: false,
    range: false,
    respawnMode: true,
    sky: null,
    tanks: [],
    myTank: null,
    tankView: null,
    ring: null,
  });
  tankSteps.clear();
  foes.clear();
  muzzleAt.clear();
  for (const id of ['ringwarn', 'prompt', 'hull']) show(id, false);
  clearPips();
  resetTaskbar();
  game.roster = new Map();
  game.steps = new Map();
  game.shots = [];
  game.spotted = new Map();
  game.seen = new Map();
  netStats.rtts = [];
  netStats.snaps = [];
  game.lag = 100;
  netStats.last = null;
  game.held = { fwd: false, back: false, left: false, right: false, up: false, down: false, tiltUp: false, tiltDown: false };
}

// Distance each tank has rolled since its last engine sound (by id).
const tankSteps = new Map();

/// The task bar as index.html has it: nothing in the hands, no match on.
function resetTaskbar() {
  const texts = { 'tb-weapon': '—', 'tb-items': '—', 'hp-text': '100', 'tb-ping': '', 'tb-kd': '', clock: '--:--' };
  for (const [id, text] of Object.entries(texts)) setText($(id), text);
  $('hp-fill').style.width = '100%';
  $('hp-fill').classList.remove('low');
}

// ---------------------------------------------------------------- helpers

const textCache = new WeakMap();
function setText(el, text) {
  if (textCache.get(el) !== text) {
    textCache.set(el, text);
    el.textContent = text;
  }
}

function show(id, on = true) {
  $(id).classList.toggle('hidden', !on);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function balloon(head, body = '', cls = '') {
  const b = document.createElement('div');
  b.className = `balloon ${cls}`;
  b.innerHTML = `<div class="h">${esc(head)}</div>${body ? `<div>${esc(body)}</div>` : ''}`;
  const box = $('balloons');
  box.appendChild(b);
  while (box.children.length > 5) box.firstChild.remove();
  // (Once before the next picture, however many come at a time.)
  wholeBalloons.soon ||= requestAnimationFrame(wholeBalloons);
  const life = cls === 'err' ? 6000 : 3500;
  setTimeout(() => {
    if (settings.get('uianim')) {
      b.classList.add('out');
      setTimeout(() => b.remove(), 400);
    } else b.remove();
  }, life);
}

/// Where there is little room for them (layoutHud), an older one that would
/// be cut in two is not shown at all.
function wholeBalloons() {
  wholeBalloons.soon = 0;
  const all = [...$('balloons').children];
  const cut = all.map((b, i) => i < all.length - 1 && b.offsetTop < 0);
  all.forEach((b, i) => (b.style.visibility = cut[i] ? 'hidden' : ''));
}

function chatLine(html, cls = '') {
  const log = $('chatlog');
  const d = document.createElement('div');
  if (cls) d.className = cls;
  d.innerHTML = html;
  log.appendChild(d);
  while (log.children.length > 8) log.firstChild.remove();
  setTimeout(() => d.classList.add('old'), 12000);
}

function nameOf(id) {
  const r = game.roster.get(id);
  return r ? `${r.name}${r.ai ? ' (AI)' : ''}` : `#${id}`;
}

function gunName(g) {
  return (GUNS[g] || { name: g || '—' }).name;
}

/// The theme's own wording for `key` (themes.js: words), or null when it
/// leaves it to the game.
function word(key, ...args) {
  const w = theme.words && theme.words[key];
  if (w === undefined) return null;
  return typeof w === 'function' ? w(...args) : w;
}

/// Lines of a theme's wording into an element: [class, text, more text …],
/// a <div> each with a <span> per text (never HTML; a line of class `px` is
/// drawn in big dots). What has not changed is left alone, so a countdown
/// on one line does not start the animations of the others over.
function paintLines(el, lines) {
  if (el.dataset.by !== theme.name) {
    el.dataset.by = theme.name;
    el.textContent = '';
  }
  lines.forEach(([cls, ...parts], i) => {
    let div = el.children[i];
    if (!div) {
      div = document.createElement('div');
      el.appendChild(div);
    }
    if (div.className !== cls) div.className = cls;
    parts.forEach((text, j) => {
      let span = div.children[j];
      if (!span) {
        span = document.createElement('span');
        div.appendChild(span);
      }
      if (!/\bpx\b/.test(cls)) return setText(span, text);
      if (span.dataset.px === text) return;
      span.dataset.px = text;
      span.innerHTML = lettering(text);
      span.setAttribute('role', 'img');
      span.setAttribute('aria-label', text);
    });
    while (div.children.length > parts.length) div.lastChild.remove();
  });
  while (el.children.length > lines.length) el.lastChild.remove();
}

function fmtTime(s) {
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- windows

/// A window of text. `lines`: a string is a line, an array the cells of a
/// row (see textTable; rows that follow one another are one table).
function showMsg(title, lines, isError = false) {
  // One that comes late (after a download) may find something else open.
  if (vim.mode === 'command') closeCommand();
  else if (vim.mode === 'insert') closeChat();
  else if (vim.mode === 'theme') closeThemes(false);
  $('msg-title').textContent = title;
  const body = $('msg-body');
  body.textContent = '';
  let rows = [];
  for (const l of [...lines, null]) {
    if (Array.isArray(l)) {
      rows.push(l);
      continue;
    }
    if (rows.length) body.appendChild(textTable(rows));
    rows = [];
    if (l === null) break;
    const div = document.createElement('div');
    if (isError) div.className = 'err';
    div.textContent = l;
    body.appendChild(div);
  }
  show('msgwin');
  body.scrollTop = 0;
  body.scrollLeft = 0;
  // (One message after another: back to what the first one covered.)
  if (vim.mode !== 'msg') msgReturn = vim.mode;
  // The screen it opened over (the title menu, the custom match form)
  // goes away until it closes: two windows at once would overlap.
  showBase(null);
  vim.setMode('msg');
}
let msgReturn = 'menu';

/// Rows of cells, each column as wide as what is in it (Japanese takes more
/// room than the same number of spaces). Columns of numbers line up at the
/// right, with the name over them.
function textTable(rows) {
  const cols = Math.max(...rows.map((r) => r.length));
  const number = Array.from({ length: cols }, (_, c) => rows.length > 1 && rows.slice(1).every((r) => /^\d+$/.test(r[c] ?? '')));
  const table = document.createElement('div');
  table.className = 'tbl';
  for (const r of rows) {
    const row = document.createElement('div');
    for (let c = 0; c < cols; c++) {
      const cell = document.createElement('span');
      if (number[c]) cell.className = 'num';
      cell.textContent = r[c] ?? '';
      row.appendChild(cell);
    }
    table.appendChild(row);
  }
  return table;
}

function closeMsg() {
  show('msgwin', false);
  showBase(msgReturn);
  vim.setMode(msgReturn);
  syncMode();
}

/// The window that belongs to a mode, back on screen (and only that one):
/// the title menu for MENU, the custom match form for FORM. null: neither
/// (a message or the game covers the screen). Whatever covered it (a
/// message, the command line) puts it back through here, so leaving one
/// never leaves an empty screen.
function showBase(mode) {
  show('title', mode === 'menu');
  show('customwin', mode === 'form');
  show('themewin', mode === 'theme');
  show('benchwin', mode === 'bench');
}

/// The mode that Esc goes back to from a form opened now: the title or the
/// form it came from, or the match that is on (never the title in the middle
/// of one).
function modeBehind() {
  if (['menu', 'form', 'normal', 'spectate'].includes(vim.mode)) return vim.mode;
  return game.map ? 'normal' : 'menu';
}

/// Every window closed, with what was being typed into it: another match
/// takes the screen, or the title does.
function shutWindows() {
  closeThemes(false);
  bench.close();
  showBase(null);
  for (const id of ['cmdwin', 'chatwin', 'msgwin', 'inventory', 'mapwin']) show(id, false);
  $('cmdinput').blur();
  $('chatinput').blur();
}

const HELP = [
  'vim-fps — マウス禁止。モードごとにキーの意味が変わります (同時には使えません)',
  '割り当てのないキーは何もしません。{n} は、その前に打つ数字です。',
  '',
  ['NORMAL', '移動', 'VIEW', 'v で構えて視点移動 (歩けません)'],
  ['  h j k l', '左 後 前 右 (:set forward=j で前後を逆に)', '  h j k l', '視点 (カーソルと同じ向き)'],
  ['  Shift', '押している間スニーク', '  H J K L', '速く回す (:set fastlook)'],
  ['  {n}k', 'n メートル歩く (h j l も)', '  {n}l', 'n 目盛り回す (:set step)'],
  ['  , .', '左 / 右に 45° 旋回 ({n}, も)', '  短押し', '1 目盛り (0.2°)'],
  ['  ~', '180° 振り返る', '  長押し', '回し続ける (スコープでは途中から加速)'],
  ['  Esc', '{n}k や旋回を途中で止める', '  v', 'スコープに切り替え (もう一度で戻る)'],
  ['  f', '撃つ / 選んだアイテムを使う', '  f r {n}dd e *', 'NORMAL と同じ'],
  ['  {n}dd', 'グレネード (n = 1〜5 で強さ)', '  Esc', 'NORMAL へ'],
  ['  r', 'リロード'],
  ['  y', '足元の銃を拾う (最大 2 丁)', 'INVENTORY', 's'],
  ['  gt', '銃を持ち替え', '  j k', '選ぶ (gg 先頭、G 末尾、数字)'],
  ['  *', '照準の近くの敵をマーク (6 秒)', '  Enter Esc', '閉じる → f で使う'],
  ['  e', '戦車に乗る / 降りる (近くで)'],
  ['  s', 'インベントリ', 'MAP', 'm'],
  ['  m', 'マップ', '  Esc m', '閉じる'],
  ['  i', 'チャット (全員に届きます)'],
  ['  :', 'コマンド', '', 'Esc の代わりに Ctrl-[ も使えます'],
  '',
  '索敵: 画面上のコンパスに、銃声 (赤 ●)・近くの足音 (橙 ●)・マークした敵 (黄 ▼) の方向が出ます。',
  '      見えている敵の頭上には ▼ が付きます。スニーク中の足音はコンパスに出ません。',
  '',
  '戦車: 近くで e で乗り込む。k / j で前進・後退、h / l で車体を旋回 (砲塔も一緒に回る)、v で砲を構えて hjkl で狙う (構え中は走れない)、',
  '      f で砲撃 (装填 3 秒、着弾で爆発)、e で降りる。{n}k / {n}j は n メートル、{n}h / {n}l は車体を n 度。',
  '      コンパスの下の図が車体の向きです (上が今見ている方。k は図の △ の方へ進む)。',
  '      銃弾はほとんど効かない (15%)。グレネードと砲弾が有効。壊されると中の人も倒れる。',
  'リング: オレンジ色の壁の外にいると体力が減ります (段階が進むほど速く)。マップ (m) に今の円 (赤) と次の円 (白) が出ます。',
  '',
  'コマンド (Tab で補完、↑ / ↓ で履歴、Ctrl-W / Ctrl-U で消す)',
  ['  :spec', '武器・移動などの数値 (弾速・ダメージ・連射速度…)'],
  ['  :set', '変更した設定 (:set all すべての設定、:options 一覧と説明)'],
  ['  :set {opt}&', '初期値に戻す'],
  ['  :name 名前', '名前 (16 文字まで)'],
  ['  :set adssens=30', '構えの長押し速度'],
  ['  :set sens=8', 'スコープの長押しの初速'],
  ['  :set accel=inf', '加速の後は即最高速'],
  ['  :set accelafter=800', 'ゆっくりの時間を長く'],
  ['  :set step=0.1', '1 目盛りの角度'],
  ['  :set zoomsens=0.5', '構え・スコープ中をさらに細かく (ズーム率に比例した上に掛かる)'],
  ['  :set forward=j', 'j を前進に'],
  ['  :set invert', '視点の上下反転'],
  ['  :set nosmooth', 'アニメーション・補間・加速をすべてオフ (瞬時に切り替わる)'],
  ['  :set noadsanim', 'ADS だけ瞬時'],
  ['  :set nomoveaccel', '移動の加速度を無限大に'],
  ['  :set touch=on', 'タッチパッド'],
  ['  :set nocompass', 'コンパスを消す'],
  ['  :set minimap=on', 'ミニマップを出す'],
  ['  :set nonameplates', '頭上の名前を消す'],
  ['  :set nohpbars', '頭上の体力ゲージを消す'],
  ['  :set nocardboard', '段ボールの銃を自分 (と観戦中の選手) の手の中だけにする (地面の銃・他の選手の銃は元の箱)'],
  ['  :ls', 'スコア'],
  ['  :net', '通信統計 (ping など。:set netstat で常に右上に表示)'],
  ['  :practice', '練習 (:practice 8 で bot 8 体)'],
  ['  :custom', 'カスタムマッチ'],
  ['  :range', '射撃訓練場'],
  ['  :bench', 'ベンチマーク (このブラウザーは bot 何体まで耐えられるか。グラフと総合スコア。1〜2 分)'],
  ['  :bots 5', 'bot の数 (練習のみ。数字なしで今の数)'],
  ['  :botskill 4', 'bot の強さ 1〜5 (練習のみ)'],
  ['  :connect URL', 'サーバーに接続 (つながるまでは今の試合が続きます)'],
  ['  :join', 'このページのサーバーに参加 (練習中に試合が始まると自動で参加: :set noautojoin で切る)'],
  ['  :watch', '観戦に回る'],
  ['  :play', '観戦から試合へ'],
  ['  :follow 名前', 'その人を追い続ける (倒れても、復活した場所へ。:follow だけでやめる)'],
  ['  :replay', 'リプレイのファイル (.vfreplay) を選んで再生 (ページに落としても始まります)。再生中の :replay 3:20 は、その時刻へ'],
  ['  :q', 'タイトルへ'],
  ['  :fs', 'フルスクリーン'],
  ['  :texture', '自分の画像を地面・壁などに貼る (:texture だけで使い方と一覧)'],
  ['  :sounds', '起動音・エラー音・終了音のファイルの状態'],
  ['  :speakers', 'サラウンド (5.1 / 7.1 など) の設定とスピーカーのテスト (:speakers test)'],
  ['  :set nospatial', '空間オーディオ (遠くの音・壁の向こうの音がこもる、建物の響き) を切る'],
  ['  :set reverb=50', '響きを半分に'],
  ['  :eq', 'イコライザー (低音を強くするなど。:eq bass  :eq steps  :eq off  :eq load でファイル)'],
  ['  :theme', 'テーマ (窓・HUD・3D の世界・効果音をまとめて着せ替え)。j / k で試して Enter'],
  ['  :theme 95', 'Windows 95 風に (:theme gta6 は GTA 6 風、:theme xp で元に戻す)'],
  ['  :set noworldtheme', 'テーマを窓・HUD・音だけにして、3D の世界はいつもの見た目に'],
  ['  :skin', 'スキン (テクスチャ・効果音・UI の色をまとめたもの)'],
  ['  :mkvimrc', '設定を .vimfpsrc に書き出す'],
  ['  :source', '.vimfpsrc を読み込む (:help config)'],
  '',
  ['SPECTATE', '観戦中'],
  ['  a', '自動カメラ (3D の中継視点。選手を自動で切り替え。もう一度押すと選手の視点)。:auto でも'],
  ['  n N', '次 / 前の選手'],
  ['  o', '自由視点 (k j 前後、h l 旋回、K J 上下、u d 見上げる・見下ろす、Shift で速く)'],
  ['  O', '空から (hjkl 移動、K J 高さ、u d 見下ろす角度、, . 回転)'],
  ['  m', '全員が載ったマップ'],
  '  復活なしの試合で倒されると、倒した相手の視点で観戦します (:set nokillcam で自由視点)',
  '',
  ['REPLAY', 'リプレイの再生中 (上の観戦のキーに加えて。止めている間も視点を変えられます)'],
  ['  Space', '止める / 動かす'],
  ['  [ ]', '5 秒 戻る / 進む (6] なら 30 秒)'],
  ['  { }', '前 / 次のキルへ'],
  ['  ( )', '1 コマ (60 分の 1 秒) 戻る / 進む'],
  ['  < >', '遅く / 速く (0.1〜8 倍)'],
  ['  gg G', '最初 / 最後へ'],
  '',
  'AI に遊んでもらう: Claude Code や Muse などの AI も、MCP でつないで試合に参加できます。',
  '      vimfps host の端末に「AI:」と出る URL (参加用の URL の後ろに /mcp を付けたもの) を、AI に渡してください。くわしくは :help ai',
  '',
  '設定の一覧と説明は :options',
  'ホストが全員の設定をそろえているときは、そのホストにいる間だけホストの設定が優先です (:set で「(ホスト)」と付くもの)。',
];

/// :spec — every number of the rules, from the server (or the practice wasm).
function specLines(sp) {
  const L = [];
  const f = (v, d = 1) => (Number.isInteger(v) ? String(v) : v.toFixed(d));
  if (sp.gravity && sp.guns.every((g) => g.muzzle_velocity)) {
    L.push(`弾: 実際に飛ぶ弾 (初速で撃ち出され、重力 ${sp.gravity} m/s² で落ちる。空気抵抗なし)`);
    L.push('    遠くの相手には「届くまでの時間ぶん先」と「落ちるぶん上」を狙います (SR のスコープの目盛り 1〜4 = 100〜400 m)');
    L.push('');
    const far = [100, 200, 300, 400];
    L.push(['到達時間 / 落下', ...far.map((d) => `${d} m`)]);
    for (const g of sp.guns) {
      const cells = far.map((d) => {
        if (d > g.range) return '(射程外)';
        const t = d / g.muzzle_velocity;
        return `${t.toFixed(2)}s ${Math.round(0.5 * sp.gravity * t * t * 100)}cm`;
      });
      L.push([`${g.name}  ${g.muzzle_velocity} m/s`, ...cells]);
    }
  } else {
    L.push('弾: ヒットスキャン (このサーバーは旧版: 撃った瞬間に着弾)');
  }
  L.push('');
  L.push(`HP ${sp.hp}   頭の当たり判定 半径 ${sp.head_radius} m   サーバー ${sp.tick_rate} Hz / 送信 ${sp.snap_rate} Hz`);
  L.push('');
  L.push(['武器', 'ダメージ (胴/頭)', '連射', '装弾/予備', 'リロード', '拡散 腰/構え/スコープ', '減衰 (距離→倍率)', '射程']);
  for (const g of sp.guns) {
    const dmg = `${f(g.damage)}${g.pellets > 1 ? `×${g.pellets}` : ''}/${f(g.damage * g.head_mult)}${g.pellets > 1 ? `×${g.pellets}` : ''}`;
    const rof = `${g.rpm}rpm${g.auto ? ' 連' : ' 単'}`;
    const spread = `${f(g.spread_hip)}°/${f(g.spread_ads)}°/${f(g.spread_scope)}°`;
    const fall = g.min_factor >= 1 ? 'なし' : `${g.falloff_start}m→${g.falloff_end}m ×${g.min_factor}`;
    L.push([g.name, dmg, rof, `${g.mag}/${g.reserve_max}`, `${g.reload}s`, spread, fall, `${g.range}m`]);
  }
  L.push('  (頭 = 胴 × 倍率。腰撃ちで歩いていると拡散 ×1.3。SG は 1 発で 9 粒。減衰は弾が飛んだ距離で決まる)');
  L.push('  (SR は構えると低倍率スコープ、v でさらに高倍率)');
  L.push('');
  L.push(`移動: 走り ${sp.run_speed} m/s · スニーク ${sp.sneak_speed} m/s · 加速度 ${sp.accel} m/s² (:set nomoveaccel で無限大) · 構え中は歩けない`);
  L.push(`回復キット: +${sp.medkit_heal} HP、${sp.medkit_time} 秒 (最大 ${sp.max_medkits} 個)`);
  L.push(`グレネード: 信管 ${sp.grenade_fuse} 秒、半径 ${sp.grenade_radius} m、最大 ${sp.grenade_damage} ダメージ (距離で減少・壁で遮断、最大 ${sp.max_grenades} 個)`);
  L.push(`  {n}dd の初速: ${sp.throw_speeds.map((v, i) => `${i + 1}dd=${v}m/s`).join(' ')}`);
  L.push(`復活: ${sp.respawn} 秒後 · 復活直後 ${sp.protect} 秒は無敵 (撃つか、グレネードを投げると解除)`);
  if (sp.tank_hp) {
    L.push('');
    L.push(`戦車: HP ${sp.tank_hp} · 前進 ${sp.tank_speed} m/s / 後退 ${sp.tank_reverse} m/s · 旋回 ${sp.tank_turn}°/秒 · 壊されて ${sp.tank_respawn} 秒後に元の場所へ戻る`);
    L.push(`  砲弾: 初速 ${sp.shell_speed} m/s (重力で落ちる) · 装填 ${sp.shell_reload} 秒 · 爆発半径 ${sp.shell_radius} m、最大 ${sp.shell_damage} ダメージ (直撃は即死)`);
    L.push(`  装甲: 銃弾は ${Math.round(sp.tank_bullet_factor * 100)}% だけ通る · グレネードと砲弾の爆発はそのまま · 中の人は無傷 (壊されると一緒に倒れる) · 走っている戦車にひかれると即死`);
  }
  if (sp.ring_radii && sp.ring_radii.length) {
    L.push('');
    L.push(`リング: 半径 ${sp.ring_radii.join(' → ')} m と ${sp.ring_radii.length} 段階で縮む (待ち時間と縮む時間は試合時間の 8%、10〜60 秒)`);
    L.push(`  外にいる間のダメージ: 毎秒 ${sp.ring_dps.join(' → ')} (段階ごと)。戦車の中でも受ける`);
  }
  return L;
}

async function showSpec() {
  let sp = game.specs;
  if (!sp) {
    try {
      sp = await LocalConnection.specs();
    } catch (e) {
      showMsg('エラー', [String(e.message || e)], true);
      return;
    }
  }
  showMsg(':spec — 仕様', specLines(sp));
}

function optionsHelp() {
  const lines = [];
  for (const [k, o] of Object.entries(OPTIONS)) {
    const v = settings.get(k);
    const cur = o.type === 'bool' ? (v ? k : `no${k}`) : `${k}=${v === Infinity ? 'inf' : v}`;
    const alias = o.alias ? ` (${o.alias.join(', ')})` : '';
    // (An equalizer can be hundreds of letters long: :set eq? has them all.)
    lines.push([cur.length > 28 ? `${cutText(cur, 27)}…` : cur, `${settings.isShared(k) ? '(ホスト) ' : ''}${o.desc || ''}${alias}`]);
  }
  lines.push([settings.get('smooth') ? 'smooth' : 'nosmooth', `${SMOOTH_GROUP.join(' ')} をまとめて切り替え`]);
  return lines;
}

function scoreboard() {
  const rows = [...game.roster.values()];
  if (!rows.length) return ['(試合に参加していません)'];
  const playing = rows.filter((r) => !r.spectator);
  const at = new Map(places(playing, game.respawnMode).map((p, i) => [playing[i], p]));
  return [
    ['   順位', '名前', 'キル', 'デス'],
    ...rows.map((r) => {
      const p = at.get(r);
      const tag = r.spectator ? '観戦' : r.out ? '脱落' : r.bot ? 'bot' : r.ai ? 'AI' : '';
      return [`${r.id === game.myId ? '%' : ' '}  ${p ? placeText(p) : '—'}`, r.name, String(r.kills), String(r.deaths), tag];
    }),
  ];
}

// ---------------------------------------------------------------- command line

let cmdReturn = 'menu';
/// Lines entered before, the newest last; where ↑ / ↓ are among them, and
/// what had been typed when they were first pressed (null: they were not).
const history = [];
let histPos = 0;
let typed = null;

function openCommand(prefill = '') {
  cmdReturn = vim.mode === 'command' ? cmdReturn : vim.mode;
  if (cmdReturn === 'msg') {
    // Typing a command closes the message: back to what it covered (a
    // command that opens a new message covers that again).
    show('msgwin', false);
    cmdReturn = msgReturn;
    showBase(cmdReturn);
  }
  vim.setMode('command');
  show('cmdwin');
  const input = $('cmdinput');
  input.value = prefill;
  histPos = history.length;
  typed = null;
  input.focus();
}

function closeCommand() {
  show('cmdwin', false);
  $('cmdinput').blur();
  if (vim.mode === 'command') vim.setMode(cmdReturn);
  syncMode();
}

/// ↑ / ↓, as in Vim: through the lines that begin with what is typed; past
/// the newest it is what was typed again.
function recall(input, step) {
  typed ??= input.value;
  let i = histPos + step;
  while (i >= 0 && i < history.length && !history[i].startsWith(typed)) i += step;
  if (i < 0) return;
  histPos = Math.min(i, history.length);
  input.value = history[histPos] ?? typed;
}

/// Ctrl with a letter where text is typed, as in Vim: Ctrl-W a word back,
/// Ctrl-U back to the start, Ctrl-H a letter back, Ctrl-B / Ctrl-E to the
/// start / end. Returns whether it was one of them.
function editKey(e) {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return false;
  const el = e.target;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  const before = el.value.slice(0, start);
  let keep = null;
  switch (e.key.toLowerCase()) {
    case 'w':
      // A run of letters and digits, or one of other signs.
      keep = before.replace(/(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)?\s*$/u, '');
      break;
    case 'u':
      keep = '';
      break;
    case 'h':
      keep = start === end ? [...before].slice(0, -1).join('') : before;
      break;
    case 'b':
      el.setSelectionRange(0, 0);
      return true;
    case 'e':
      el.setSelectionRange(el.value.length, el.value.length);
      return true;
    default:
      return false;
  }
  el.value = keep + el.value.slice(end);
  el.setSelectionRange(keep.length, keep.length);
  return true;
}

$('cmdinput').addEventListener('keydown', (e) => {
  const input = e.target;
  if (e.isComposing) return;
  const older = e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p');
  const newer = e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n');
  if (!older && !newer && !['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) typed = null;
  if (e.key === 'Enter') {
    e.preventDefault();
    submitCommand();
  } else if (e.key === 'Escape' || (e.ctrlKey && e.key === '[')) {
    e.preventDefault();
    closeCommand();
  } else if (e.key === 'Backspace' && input.value === '') {
    e.preventDefault();
    closeCommand();
  } else if (older || newer) {
    e.preventDefault();
    recall(input, older ? -1 : 1);
  } else if (e.key === 'Tab') {
    e.preventDefault();
    completeCommand(input, e.shiftKey ? -1 : 1);
  } else if (editKey(e) || browserKey(e)) {
    e.preventDefault();
  }
  e.stopPropagation();
});

/// What Tab last put into the command line: { value, head, cands, i }.
let completed = null;

/// Tab: completes commands, option names and values (:set) and themes
/// (complete.js). Again: the next candidate (Shift: the one before).
function completeCommand(input, step) {
  if (completed && completed.value === input.value && completed.cands.length > 1) {
    const n = completed.cands.length;
    completed.i = (completed.i + step + n) % n;
  } else {
    const found = candidates(input.value, settings, [...game.roster.values()].filter((r) => !r.spectator).map((r) => r.name));
    if (!found) return;
    completed = { ...found, i: 0 };
    if (completed.cands.length > 1) balloon('候補', completed.cands.join(' '));
  }
  completed.value = completed.head + completed.cands[completed.i];
  input.value = completed.value;
}

function submitCommand() {
  const line = $('cmdinput').value.trim();
  closeCommand();
  if (!line) return;
  // (A line entered again moves to the end, as in Vim.)
  const at = history.indexOf(line);
  if (at >= 0) history.splice(at, 1);
  history.push(line);
  runCommand(line);
}

/// :set with its words (tokenize). Says what came of it whatever that was:
/// what changed, that nothing did, or what is wrong and how far it got.
function setCommand(words) {
  const r = settings.command(words);
  const names = (list) => list.map((k) => (k === 'all' ? 'すべて初期値' : settings.format(k, settings.own(k)).trim())).join(' ');
  const done = names(r.changed);
  const notes = [...r.notes, ...(r.held.length ? [heldNote(r.held)] : [])];
  if (r.error) {
    const left = r.left.length && `この後は設定していません: ${r.left.join(' ')}`;
    return balloon(r.error, [done && `ここまでは設定しました: ${done}`, left, ...notes].filter(Boolean).join(' · '), 'err');
  }
  if (r.lines.length) return showMsg(':set', done ? [...r.lines, '', `設定しました: ${done}`, ...notes] : r.lines);
  if (done) return balloon('設定しました', [done, ...notes].join(' · '));
  return balloon('変わりません', [`もう ${names(r.same)} です`, ...notes].join(' · '));
}

/// Why options just set do not show: the host's are in force here.
function heldNote(names) {
  return `ここではホストの設定が優先です (${names.map((k) => settings.format(k).trim()).join(' ')})。自分の分は${whenOwn()}`;
}

/// When what is yours, underneath the host's, is used again: on the host's
/// own page, not before the host lets go of it.
function whenOwn() {
  if (game.replay) return '、:theme で自分のテーマを選ぶと使われます';
  return `、${homeShared.length ? 'ホストがそろえるのをやめる' : 'このサーバーを出る'}と使われます`;
}

/// The whole number a command takes, or null once it has said that `arg`
/// is not one from `min` to `max`.
function numberArg(arg, min, max) {
  if (/^[+-]?\d+$/.test(arg) && Number(arg) >= min && Number(arg) <= max) return Number(arg);
  balloon(`E474: Invalid argument: ${arg}`, `${min}〜${max} の数で`, 'err');
  return null;
}

/// :watch and :play: over to the spectators, and back into the match. The
/// server says nothing when that is where you are already.
function changeSides(cmd) {
  if (game.replay) return balloon(`E: リプレイでは使えません: ${cmd}`, ':q で終わります', 'err');
  if (!game.conn || !game.map) return balloon(`E: 試合中だけ使えます: ${cmd}`, '', 'err');
  const me = game.roster.get(game.myId);
  const watching = !!me && me.spectator;
  if (cmd === 'watch' && watching) return balloon('もう観戦しています', ':play で試合に参加');
  if (cmd === 'play' && !watching) {
    if (game.watching) return balloon('この試合ではもう倒されています', '次の試合から自動で参加します');
    return balloon('もう試合に参加しています', ':watch で観戦に回る');
  }
  return game.conn.send({ t: cmd });
}

function runCommand(input) {
  // (Colons and spaces before the command count for nothing, as in Vim.)
  const line = input.replace(/^[\s:]+/, '').trim();
  if (!line) return;
  const m = line.match(/^(\S+)\s*(.*)$/);
  const cmd = m[1];
  const args = m[2] || '';
  switch (cmd) {
    case 'se':
    case 'set':
      setCommand(tokenize(args));
      break;
    case 'spec':
    case 'specs':
      showSpec();
      break;
    case 'options':
    case 'opt':
      showMsg(':options — :set で変更できます', optionsHelp());
      break;
    case 'q':
    case 'q!':
    case 'qa':
    case 'qa!':
    case 'quit':
    case 'wq':
    case 'x':
      if (game.conn) leave();
      else if (hangUp()) balloon('接続をやめました');
      else balloon('ここがタイトルです', '終わるときは、ブラウザーのタブを閉じてください');
      break;
    case 'w':
    case 'write':
      settings.save(true);
      balloon('"settings" written');
      break;
    case 'h':
    case 'help':
      if (/^(config|rc|vimfpsrc|\.vimfpsrc|skin|skins|mkvimrc|source)$/.test(args)) showMsg(':help config', CONFIG_HELP);
      else if (/^(ai|mcp)$/i.test(args)) showMsg(':help ai', aiHelp());
      else showMsg(':help', HELP);
      break;
    case 'ls':
    case 'score':
    case 'buffers':
      showMsg(':ls — スコア', scoreboard());
      break;
    case 'c':
    case 'e':
    case 'connect':
    case 'join':
      if (args && cmd !== 'join') connect(args);
      else if (serverInfo) connect('');
      else if (cmd === 'join') balloon('E: このページはサーバーから開かれていません', ':connect URL で接続', 'err');
      else balloon('E471: Argument required', ':connect URL で接続 (例: connect https://….trycloudflare.com/#pw=合言葉)', 'err');
      break;
    case 'net':
    case 'netstat':
      showMsg(':net — 通信統計', netLines(performance.now()));
      break;
    case 'replay':
      replayCommand(args);
      break;
    case 'watch':
    case 'play':
      changeSides(cmd);
      break;
    case 'follow': {
      if (!game.watching) balloon('E: 観戦中だけ使えます: follow', '', 'err');
      else if (args) followName(args);
      else if (game.keep != null) {
        game.keep = null;
        balloon('追い続けるのをやめました', game.auto ? '映す選手は、また自動カメラが選びます' : '');
      } else balloon('E: 名前が必要です: follow', ':follow 名前 のように書くと、その人を追い続けます', 'err');
      break;
    }
    case 'auto':
      if (game.watching) setAuto(!game.auto);
      else balloon('E: 観戦中だけ使えます: auto', '', 'err');
      break;
    case 'range':
      startPractice(0, { range: true });
      break;
    case 'practice': {
      const n = args ? numberArg(args, 0, MAX_BOTS_BROWSER) : 5;
      if (n !== null) startPractice(n);
      break;
    }
    case 'bots': {
      if (!game.practice || !game.map) balloon('E: :bots は練習モードだけで使えます', '', 'err');
      else if (!args) balloon(`bot は ${[...game.roster.values()].filter((r) => r.bot).length} 体です`, `:bots 10 のように書くと変わります (0〜${MAX_BOTS_BROWSER})`);
      else {
        const n = numberArg(args, 0, MAX_BOTS_BROWSER);
        if (n !== null) game.conn.send({ t: 'bots', n });
      }
      break;
    }
    case 'botskill':
    case 'skill': {
      if (!game.practice || !game.map) balloon('E: :botskill は練習モードだけで使えます', '', 'err');
      else if (!args) balloon(`bot の強さは ${game.botSkill} です`, `${SKILL_NAMES[game.botSkill - 1]} · :botskill 1〜5 で変わります`);
      else {
        const level = numberArg(args, 1, SKILL_NAMES.length);
        if (level === null) break;
        game.botSkill = level;
        game.conn.send({ t: 'bot_skill', level });
      }
      break;
    }
    case 'bench':
    case 'benchmark':
      openBench();
      break;
    case 'custom':
      if (args) {
        const e = customCommand(tokenize(args), custom);
        if (e) balloon(e, '', 'err');
        else {
          saveCustom();
          if (vim.mode === 'form') renderCustom();
          balloon('カスタムマッチの設定を変えました', args);
        }
      } else openCustom();
      break;
    case 'so':
    case 'source':
      sourceCommand(args);
      break;
    case 'mkv':
    case 'mkvimrc':
      mkvimrc(false);
      break;
    case 'mkv!':
    case 'mkvimrc!':
      mkvimrc(true);
      break;
    case 'th':
    case 'theme':
    case 'themes':
    case 'colo':
    case 'colorscheme':
      themeCommand(args);
      break;
    case 'skin':
    case 'skins':
      skinCommand(args);
      break;
    case 'host':
      showMsg(':host — vimfps host の設定', hostLines());
      break;
    case 'tex':
    case 'texture':
    case 'textures':
      textureCommand(args);
      break;
    case 'sound':
    case 'sounds':
      showSounds();
      break;
    case 'eq':
      eqCommand(args);
      break;
    case 'speaker':
    case 'speakers':
    case 'spk':
      speakersCommand(args);
      break;
    case 'fs':
    case 'fullscreen':
      fullscreen();
      break;
    case 've':
    case 'version':
      showMsg(':version', [`vim-fps v${VERSION} (protocol ${PROTOCOL})`, serverInfo ? `サーバー: ${serverInfo.name} v${serverInfo.version}` : 'サーバー: なし']);
      break;
    case 'name':
      // (All of it is the name, spaces too.)
      setCommand([args ? `name=${args}` : 'name?']);
      break;
    default:
      balloon(`E492: Not an editor command: ${line}`, '', 'err');
  }
}

async function fullscreen() {
  if (!document.fullscreenEnabled) return balloon('ここではフルスクリーンにできません', 'アプリの中のブラウザーと iPhone では使えません (パソコンと iPad の Safari や Chrome では使えます)', 'err');
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    // Keep Esc for the game, and the keys with which Ctrl closes the tab or
    // opens another (Chromium, secure pages only).
    if (navigator.keyboard && navigator.keyboard.lock) await navigator.keyboard.lock(['Escape', 'KeyW', 'KeyT', 'KeyN']);
    else balloon('Esc でフルスクリーンが解除されます', 'Ctrl-[ を Esc の代わりに使ってください');
  } catch (e) {
    balloon('フルスクリーンにできません', String(e.message || e), 'err');
  }
  return undefined;
}

// ---------------------------------------------------------------- skins, textures and sounds (your own assets)
//
// The look and sound come from a stack of skins (skin.js), each over the one
// before: the one served with the game (web/assets/skin.json), the host's
// (`vimfps host --skin`), yours (`:skin`), then single textures (`:texture`).
// A theme (`:theme`) goes in under yours: it is a whole look of its own, so
// it takes the place of the first two (all but the sounds it does not have).
// A host may keep yours out (`--set nouserskin`, or a theme for everyone).

const texStore = new TextureStore(window.indexedDB);
const skinStore = new SkinStore(window.indexedDB);
const siteBase = new URL('../assets/', import.meta.url);
// slot -> { image, size, from, name }: what is on the world now.
const texState = new Map();
// slot -> { blob, size, name }: `:texture` (kept in this browser).
const texOverrides = new Map();
// The layers: null when there is none.
const skins = { site: null, host: null, mine: null };
// Your skins when this browser cannot keep them (no IndexedDB): name -> record.
const sessionSkins = new Map();
const imageCache = new Map();
let lookGen = 0;
let uiApplied = [];
const FROM = { site: '同梱', host: 'ホスト', theme: 'テーマ', mine: 'スキン', browser: ':texture' };

function cachedImage(src) {
  if (!imageCache.has(src)) {
    imageCache.set(
      src,
      loadImage(src).catch((e) => {
        imageCache.delete(src);
        throw e;
      }),
    );
  }
  return imageCache.get(src);
}

/// Everything in texState onto the world (once there is a renderer).
function applyTextures() {
  if (!renderer) return;
  for (const slot of Object.keys(TEXTURE_SLOTS)) {
    const t = texState.get(slot);
    const have = renderer.textures.get(slot);
    const size = t ? t.size : null;
    if ((t ? t.image : null) === (have ? have.tex.image : null) && (!t || (have.size === size && !!have.tint === !!t.tint))) continue;
    renderer.setTexture(slot, t ? t.image : null, size, t);
  }
}

/// The world of the theme on, or null: the usual one (the xp theme, or
/// :set noworldtheme).
function themeWorld() {
  return (settings.get('worldtheme') && theme.world) || null;
}

/// The theme as a layer of the stack: painted surfaces (worldart.js) and
/// tunes (audio.js) instead of files. null: the theme has nothing to add.
function themeLayer() {
  if (theme.name === DEFAULT_THEME) return null;
  const world = themeWorld();
  const textures = {};
  for (const [slot, t] of Object.entries((world && world.textures) || {})) {
    // Skies end in the colour of the haze at the horizon.
    const opts = slot === 'sky' ? { horizon: world.fog, ...t.opts } : t.opts;
    textures[slot] = { ...t, opts, name: t.paint };
  }
  const sounds = {};
  for (const [ev, notes] of Object.entries(theme.tunes || {})) sounds[ev] = { notes };
  return { name: theme.title, textures, sounds, ui: {}, warnings: [] };
}

/// Whether your own skin and textures are in use: not with :set nouserskin,
/// nor under a theme that the host has on everyone.
const ownSkin = () => settings.get('userskin') && !hostTheme();

/// Whether the theme is the host's, with the host's skin on it and none of
/// yours. (In a replay, until you put on one of yours: then it goes over it.)
const hostTheme = () => settings.isShared('theme') && !game.ownLook;
function ownLook() {
  if (!settings.lent) return;
  game.ownLook = true;
  if (settings.isLent('userskin')) settings.set('userskin', true, false);
}

/// The layers merged (skin.js: mergeSkins), as things are now.
function mergedSkin() {
  return mergeSkins({ ...skins, theme: themeLayer() }, { world: !!themeWorld(), hostTheme: hostTheme(), own: ownSkin() });
}

function applyUi(ui) {
  const st = document.documentElement.style;
  for (const k of uiApplied) st.removeProperty(`--${k}`);
  uiApplied = Object.keys(ui);
  for (const k of uiApplied) st.setProperty(`--${k}`, ui[k]);
}

/// Puts the stack on screen and in the speakers (after any layer changed).
async function refreshLook() {
  const gen = ++lookGen;
  const m = mergedSkin();
  applyUi(m.ui);
  sound.setSources(m.sounds);
  const next = new Map();
  for (const slot of Object.keys(TEXTURE_SLOTS)) {
    const o = ownSkin() ? texOverrides.get(slot) : null;
    const t = o ? { src: o.blob, size: o.size, name: o.name, from: 'browser' } : m.textures[slot];
    if (!t) continue;
    if (t.paint) {
      next.set(slot, { image: paint(t.paint, t.opts), size: t.size || TEXTURE_SLOTS[slot].size, from: t.from, name: t.name, pixel: !!t.pixel, tint: !!t.tint });
      continue;
    }
    try {
      next.set(slot, { image: await cachedImage(t.src), size: t.size || TEXTURE_SLOTS[slot].size, from: t.from, name: t.name || '' });
    } catch {
      console.warn(`texture ${slot}: ${t.name || t.src} could not be loaded`);
    }
  }
  if (gen !== lookGen) return;
  texState.clear();
  for (const [k, v] of next) texState.set(k, v);
  applyTextures();
}

/// The skin served with the game: assets/skin.json, or (before skins)
/// assets/textures/pack.json and assets/sounds/<event>.wav.
async function loadSiteSkin() {
  try {
    const res = await fetch(new URL('skin.json', siteBase), { cache: 'no-cache' });
    if (res.ok && !(res.headers.get('content-type') || '').startsWith('text/html')) {
      return skinLayer(await res.json(), (p) => new URL(p, siteBase).href, 'site');
    }
  } catch {
    // No skin.json: the old layout.
  }
  const layer = { name: '(同梱)', textures: {}, sounds: {}, ui: {}, warnings: [] };
  for (const e of await fetchPack(new URL('textures/', siteBase))) layer.textures[e.slot] = { src: e.url, size: e.size, name: e.url.split('/').pop() };
  for (const ev of Object.keys(EVENT_SOUNDS)) layer.sounds[ev] = ['wav', 'mp3', 'ogg'].map((x) => new URL(`sounds/${ev}.${x}`, siteBase).href);
  return layer;
}

/// A host's skin (`vimfps host --skin DIR`), served beside its page. `info`:
/// its server-info.json.
async function loadHostSkin(page, info) {
  if (!info || !info.skin) return null;
  const base = new URL('skin/', page);
  try {
    const res = await fetch(new URL('skin.json', base), { cache: 'no-store' });
    if (!res.ok) return null;
    return skinLayer(await res.json(), (p) => new URL(p, base).href, String(info.skin));
  } catch {
    return null;
  }
}

/// The skin of the host whose page this is, or null.
let homeSkin = null;

/// On a server that is not this page's (:connect): its skin, while you are
/// there (endMatch puts this page's back).
async function awaySkin(conn) {
  skins.host = null;
  const page = conn.stats.url.replace(/^ws/, 'http').replace(/ws$/, '');
  let skin = null;
  try {
    skin = await loadHostSkin(page, await (await fetch(new URL('server-info.json', page), { cache: 'no-store' })).json());
  } catch {
    // An older host, which tells only its own page.
  }
  if (game.conn !== conn) return;
  skins.host = skin;
  if (skin || homeSkin) refreshLook();
}

async function getSkinRecord(name) {
  if (sessionSkins.has(name)) return sessionSkins.get(name);
  try {
    return (await skinStore.get(name)) || null;
  } catch {
    return null;
  }
}

async function listSkinRecords() {
  let stored = [];
  try {
    stored = await skinStore.list();
  } catch {
    // No storage.
  }
  const names = new Set(stored.map((r) => r.name));
  return [...stored, ...[...sessionSkins.values()].filter((r) => !names.has(r.name))].sort((a, b) => a.name.localeCompare(b.name));
}

function recordLayer(rec) {
  return skinLayer(rec.manifest, (p) => (rec.files && rec.files[p]) || null, rec.name);
}

/// Your skin: the one named in the profile. Returns an error message
/// when it is named but not in this browser.
async function loadMySkin() {
  const name = profile.get('skin');
  if (!name) {
    skins.mine = null;
    return null;
  }
  const rec = await getSkinRecord(name);
  skins.mine = rec ? recordLayer(rec) : null;
  return rec ? null : `スキン "${name}" はこのブラウザーに入っていません (zip やフォルダーをドロップするか :skin load)`;
}

/// At start-up (after server-info.json): every layer, then :texture.
async function loadLook() {
  const [site, host] = await Promise.all([loadSiteSkin(), loadHostSkin(window.location.href, serverInfo)]);
  skins.site = site;
  homeSkin = host;
  if (!game.conn || game.practice || atHome()) skins.host = host;
  const missing = await loadMySkin();
  if (missing) console.warn(missing);
  try {
    for (const [slot, rec] of await texStore.all()) texOverrides.set(slot, rec);
  } catch {
    // No storage (private mode).
  }
  await refreshLook();
}

async function useSkin(name) {
  if (!name || name === 'off' || name === 'none') {
    profile.put('skin', null);
    skins.mine = null;
    await refreshLook();
    return balloon('スキンを外しました', skins.host ? 'ホストのスキンと同梱の素材だけになります' : '同梱の素材だけになります');
  }
  const rec = await getSkinRecord(name);
  if (!rec) return balloon(`E: スキン "${name}" はこのブラウザーにありません`, ':skin で一覧', 'err');
  profile.put('skin', rec.name);
  skins.mine = recordLayer(rec);
  ownLook();
  await refreshLook();
  return balloon(`スキン: ${rec.name}`, `${skinSummary(rec.manifest)}${asideNote()}`);
}

/// Why a skin or texture of yours is not in use, where it is not.
function asideNote() {
  if (ownSkin()) return '';
  const theirs = settings.isShared('theme') || settings.isShared('userskin');
  return theirs ? ` · ここではホストの設定なので、自分のスキンは${whenOwn()}` : ' · :set nouserskin なので使っていません (:set userskin で使う)';
}

function skinSummary(manifest) {
  const n = (o) => Object.keys((manifest && manifest[o]) || {}).length;
  return [`テクスチャ ${n('textures')}`, `効果音 ${n('sounds')}`, `UI ${n('ui')}`].join(' · ');
}

/// A dropped folder or zip (Map: path → Blob): its skin goes into this
/// browser and is put on; its .vimfpsrc is read (after the skin).
async function importBundle(files, fallbackName) {
  let b;
  try {
    b = await readBundle(files, skinName(fallbackName));
  } catch (e) {
    return balloon('読み込めません', String(e.message || e), 'err');
  }
  if (!b.skin && b.rc == null) {
    return balloon('スキンも .vimfpsrc も見つかりません', 'skin.json のあるフォルダー (zip)、または ground.png / startup.wav のような名前のファイルを入れてください', 'err');
  }
  if (b.skin) {
    const rec = { name: b.skin.name, manifest: b.skin.manifest, files: b.skin.files };
    let note = '';
    try {
      await skinStore.put(rec);
      sessionSkins.delete(rec.name);
    } catch {
      sessionSkins.set(rec.name, rec);
      note = ' (このブラウザーには保存できません: このページを閉じるまで)';
    }
    profile.put('skin', rec.name);
    skins.mine = recordLayer(rec);
    ownLook();
    balloon(`スキンを入れました: ${rec.name}${note}`, `${[skinSummary(rec.manifest), ...b.skin.warnings].join(' · ')}${asideNote()}`, b.skin.warnings.length ? 'err' : '');
  }
  if (b.rc != null) sourceText(b.rc, RC_NAME);
  await refreshLook();
  return undefined;
}

/// Files picked or dropped (not a folder). `loose`: what to do with plain
/// images: 'textures' (`:texture`, by file name) or 'skin' (a new skin).
async function importFiles(files, loose) {
  if (files.length === 1 && (files[0].name.toLowerCase().endsWith(SUFFIX) || (await isReplay(files[0])))) return openReplay(files[0]);
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) {
    try {
      return importBundle(await readZip(await files[0].arrayBuffer()), files[0].name.replace(/\.zip$/i, ''));
    } catch (e) {
      return balloon('zip を読めません', String(e.message || e), 'err');
    }
  }
  if (files.length === 1 && (isRcName(files[0].name) || (files[0].type || '').startsWith('text/'))) {
    const text = await files[0].text();
    if (!isRcName(files[0].name) && looksLikeApo(text)) return importEq(text, files[0].name);
    return sourceText(text, files[0].name);
  }
  if (loose === 'skin' || files.some((f) => f.name.toLowerCase() === 'skin.json' || isRcName(f.name))) {
    return importBundle(new Map(files.map((f) => [f.name, f])), 'my-skin');
  }
  return addTexturesByName(files);
}

/// Takes image files for slots: [[slot, File]]. Kept in this browser
/// (`:texture`), over every skin.
async function addTextures(pairs) {
  ownLook();
  const done = [];
  const failed = [];
  for (const [slot, file] of pairs) {
    try {
      if (file.size > MAX_TEXTURE_BYTES) throw new Error(`大きすぎます (${Math.round(file.size / 1048576)} MB、上限 ${MAX_TEXTURE_BYTES / 1048576} MB)`);
      await cachedImage(file);
      const size = (texState.get(slot) && texState.get(slot).size) || TEXTURE_SLOTS[slot].size;
      const rec = { blob: file, size, name: file.name || '' };
      texOverrides.set(slot, rec);
      done.push(`${slot} ← ${file.name || '画像'}`);
      try {
        await texStore.put(slot, rec);
      } catch (e) {
        failed.push(`${slot}: 保存できません (このページを閉じるまでは使えます): ${e.message || e}`);
      }
    } catch (e) {
      failed.push(`${file.name || slot}: ${e.message || e}`);
    }
  }
  await refreshLook();
  if (done.length) balloon('テクスチャを貼りました', `${done.join(' · ')}${asideNote()}`);
  if (failed.length) balloon('テクスチャを読めません', failed.join(' · '), 'err');
}

/// Files dropped or picked without naming a slot: matched by file name
/// (ground.png, wall-brick.jpg ...).
function addTexturesByName(files) {
  const pairs = [];
  const unknown = [];
  for (const f of files) {
    const slot = slotOf(f.name);
    if (slot) pairs.push([slot, f]);
    else unknown.push(f.name);
  }
  if (unknown.length) balloon('どこに貼る画像か分かりません', `${unknown.join(', ')} — ファイル名を ${Object.keys(TEXTURE_SLOTS).join(' / ')} で始めてください`, 'err');
  if (pairs.length) addTextures(pairs);
}

/// Opens the system's file chooser (the one place a pointer is needed), over
/// a window that says what is wanted and has the button for it: where a
/// chooser does not come up by itself (some browsers inside apps, those an AI
/// has the hands of), the file goes in there.
function pickFiles({ title, what, many = false, accept = 'image/*' }, onFiles) {
  const input = document.createElement('input');
  input.type = 'file';
  if (accept) input.accept = accept;
  input.multiple = many;
  input.className = 'pick';
  input.setAttribute('aria-label', what);
  const close = () => input.isConnected && vim.mode === 'msg' && closeMsg();
  input.addEventListener('change', () => {
    const files = [...(input.files || [])];
    close();
    if (files.length) onFiles(files);
  });
  input.addEventListener('cancel', close);
  // (The keys go on being the page's.)
  input.addEventListener('click', () => input.blur());
  showMsg(title, touch.active ? [what] : [what, '(このページにドロップしても読めます。Esc で閉じる)']);
  $('msg-body').appendChild(input);
  // The keys on the screen work as a finger comes down, and a browser opens
  // a file chooser only once it is lifted.
  const open = () => input.isConnected && input.click();
  if (!touch.active || navigator.userActivation?.isActive) open();
  else window.addEventListener('touchend', open, { once: true, capture: true });
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

function textureLines() {
  const L = ['自分の画像を、地形はそのままに面へ貼ります (このブラウザーに保存され、どのスキンよりも優先されます)。', ''];
  for (const [slot, o] of Object.entries(TEXTURE_SLOTS)) {
    const t = texState.get(slot);
    const state = !t ? '—' : `${FROM[t.from] || t.from}: ${t.name || '画像'} (${t.image.naturalWidth || t.image.width}×${t.image.naturalHeight || t.image.height}${o.size ? `、1 枚 ${t.size} m` : ''})`;
    L.push([`  ${slot}`, o.label, state]);
  }
  L.push('');
  L.push(['  :texture ground', '画像ファイルを選んで地面に貼る (ground の所は上の名前)']);
  L.push(['  :texture load', '複数のファイルをまとめて選ぶ (ファイル名の先頭で貼る場所を決める: ground.png, wall-brick.jpg …)']);
  L.push(['  :texture ground URL', 'URL の画像を貼る (その画像が他サイトからの読み込みを許可している場合)']);
  L.push(['  :texture ground size 12', '1 枚の画像が覆う大きさ (メートル)。小さいほど細かく繰り返す']);
  L.push(['  :texture ground none', ':texture で貼った画像を外す (スキンの画像か元の色に戻る)']);
  L.push(['  :texture reset', 'すべて外す']);
  L.push('  画像ファイルをこのページへドラッグ & ドロップしても貼れます (ファイル名で場所を決めます)。');
  L.push('');
  L.push('  テクスチャ・効果音・UI の色をまとめて配る・持ち運ぶにはスキンを使います (:skin、:help config)。');
  return L;
}

async function textureCommand(args) {
  const [a, b, c] = args.split(/\s+/);
  if (!a || a === 'list' || a === 'ls') return showMsg(':texture — テクスチャ', textureLines());
  if (a === 'load' || a === 'open') return pickFiles({ title: ':texture load — 画像を選ぶ', what: `画像のファイル (名前の始まりで貼る場所が決まります: ${Object.keys(TEXTURE_SLOTS).join(' ')})`, many: true }, addTexturesByName);
  if (a === 'reset' || a === 'clear') {
    texOverrides.clear();
    try {
      await texStore.clear();
    } catch {
      // Nothing stored.
    }
    await refreshLook();
    return balloon(':texture の画像をすべて外しました', 'スキンの画像か元の色に戻ります');
  }
  if (!Object.hasOwn(TEXTURE_SLOTS, a)) return balloon(`E: 貼る場所が分かりません: ${a}`, Object.keys(TEXTURE_SLOTS).join(' / '), 'err');
  if (!b) return pickFiles({ title: `:texture ${a} — 画像を選ぶ`, what: `${a} に貼る画像のファイル` }, (files) => addTextures([[a, files[0]]]));
  if (b === 'none' || b === 'off' || b === '-') {
    texOverrides.delete(a);
    try {
      await texStore.remove(a);
    } catch {
      // Nothing stored.
    }
    await refreshLook();
    return balloon(`${a}: :texture の画像を外しました`);
  }
  if (b === 'size' || parseSize(b) != null) {
    const size = parseSize(b === 'size' ? c : b);
    const t = texState.get(a);
    if (size == null) return balloon('E: 大きさ (メートル) は 0.1〜500 で', '', 'err');
    if (!t) return balloon(`E: ${a} にはまだ画像がありません`, `:texture ${a} で選んでください`, 'err');
    t.size = size;
    const o = texOverrides.get(a);
    if (o) {
      o.size = size;
      try {
        await texStore.put(a, o);
      } catch {
        // Not stored: for this page only.
      }
    }
    applyTextures();
    return balloon(`${a}: 1 枚 ${size} m`, o ? '' : 'スキンの画像の大きさは、このページを閉じるまで (変え続けるならスキンの skin.json の size で)');
  }
  // A URL.
  try {
    const res = await fetch(new URL(b, window.location.href));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    await addTextures([[a, new File([blob], b.split(/[\\/?#]/).filter(Boolean).pop() || 'image', { type: blob.type })]]);
  } catch (e) {
    balloon('画像を取得できません', `${b}: ${e.message || e}`, 'err');
  }
  return undefined;
}

// Dropped on the page: a replay → played, a folder or zip → a skin (and its
// .vimfpsrc), a .vimfpsrc → read, images → textures by file name.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  if (!e.dataTransfer) return;
  try {
    const { files, folder } = await filesFromDrop(e.dataTransfer);
    if (folder) importBundle(files, folder);
    else if (files.size) importFiles([...files.values()], 'textures');
  } catch (err) {
    balloon('読み込めません', String(err.message || err), 'err');
  }
});

/// :eq — the equalizer. No argument: the curve as a graph, the presets and
/// how to write one. `:eq bass`, `:eq ls100:+6,hs8k:+2` set it (as `:set
/// eq=`); `:eq load` reads an Equalizer APO / AutoEq file.
function eqCommand(arg) {
  sound.wake();
  if (arg === 'load' || arg === 'file') {
    pickFiles({ title: ':eq load — ファイルを選ぶ', what: 'イコライザーのファイル (Equalizer APO / AutoEq の .txt)', accept: '.txt,text/plain' }, async (files) => importEq(await files[0].text(), files[0].name));
    return;
  }
  if (arg) {
    const r = settings.command([`eq=${arg.replace(/\s+/g, '')}`]);
    if (r.error) return balloon(r.error, '', 'err');
  }
  showEq();
  return undefined;
}

function showEq() {
  const v = settings.get('eq');
  let eq;
  try {
    eq = parseEq(v === 'off' ? '' : v);
  } catch {
    eq = { pre: 0, bands: [] };
  }
  const L = [`今の設定: eq=${v}`];
  if (eq.bands.length || eq.pre) {
    L.push(`  展開すると: ${formatEq(eq)}`);
    if (eq.pre) L.push(`  プリアンプ ${eq.pre > 0 ? '+' : ''}${eq.pre} dB`);
    for (const b of eq.bands) {
      const gain = b.type === 'lp' || b.type === 'hp' ? '' : `${b.gain > 0 ? '+' : ''}${b.gain} dB`;
      L.push([`  ${EQ_TYPE_NAMES[b.type]}`, `${b.freq} Hz`, gain, `Q ${b.q}`]);
    }
  }
  L.push('');
  L.push(...eqGraph(eq));
  L.push('');
  L.push('プリセット (:eq 名前 / :set eq=名前):');
  for (const [k, p] of Object.entries(EQ_PRESETS)) L.push([`  ${k}`, `${p.desc}${p.curve ? `  (${p.curve})` : ''}`]);
  L.push('');
  L.push('自分で書く: 種類 周波数 : ゲイン(dB) : Q を , で並べます (Q は省略可)');
  L.push('  pk = ピーク (省略時)  ls = ローシェルフ  hs = ハイシェルフ  lp / hp = ローパス / ハイパス (ゲインなし)  pre±N = プリアンプ');
  L.push(['  :eq ls100:+6,pk3k:+3:1.4', '100 Hz 以下を +6 dB、3 kHz を +3 dB (Q 1.4)']);
  L.push(['  :eq bass,hs8k:+2,pre-2', 'プリセットに足す']);
  L.push(['  :eq load', 'Equalizer APO / AutoEq のファイル (ParametricEQ.txt) を読み込む (ページにドロップでも)']);
  L.push(['  :eq off', 'EQ なし']);
  L.push('');
  L.push(':mkvimrc で .vimfpsrc に set eq=… として書き出され、:source で読み込めます。音割れ防止のリミッターが掛かります。');
  showMsg(':eq — イコライザー', L);
}

/// :speakers — how the sound goes out (headphones or N speakers), the
/// channels in order, and `:speakers test` (noise on each in turn).
/// `:speakers 5.1` sets it (as `:set speakers=`).
function speakersCommand(arg) {
  sound.wake();
  if (arg === 'test') {
    const info = sound.outputInfo();
    const total = sound.speakerTest((label, k, n) => balloon(`スピーカーのテスト ${k + 1} / ${n}`, label));
    if (total) balloon(`スピーカーのテスト (${info.mode})`, `${Math.round(total)} 秒。鳴っている場所と表示が合っているか確かめてください`);
    return undefined;
  }
  if (arg) {
    const r = settings.command([`speakers=${arg}`]);
    if (r.error) return balloon(r.error, '', 'err');
    if (!r.changed.length) sound.rebuild();
  } else {
    // The OS output may have changed since (stereo → 5.1): look again.
    sound.rebuild();
  }
  // After the sound has rebuilt (its listener runs after this one).
  setTimeout(showSpeakers, 0);
  return undefined;
}

function showSpeakers() {
  const info = sound.outputInfo();
  const L = [`設定: speakers=${info.setting}  →  今の出し方: ${info.mode}`];
  if (info.note) L.push(`  ${info.note}`);
  L.push(`  このブラウザーの出力: 最大 ${info.max} チャンネル`);
  L.push('');
  if (info.layout) {
    L.push('チャンネルの順番 (この順に音声機器へ送ります):');
    info.layout.forEach((sp, i) => L.push([`  ${i + 1}.`, sp.name, sp.label, sp.lfe ? '(全部の音の低音を少し)' : `${sp.az}°`]));
    L.push('');
    L.push('  銃声・足音などは、その方向の両隣のスピーカーから鳴ります (高さは使いません)。');
    L.push('  起動音・被弾音など方向のない音は左右のフロントから鳴ります。');
  } else {
    L.push('  ヘッドホン用の立体音響 (HRTF) で、左右・前後・上下を 2 チャンネルに収めて鳴らします。');
  }
  L.push('');
  L.push('切り替え (:speakers 名前 / :set speakers=名前):');
  L.push(['  headphones', 'ヘッドホン (2 チャンネルの立体音響。初期値)']);
  L.push(['  stereo', 'スピーカー 2 本 (左右に振り分け。立体音響の加工なし)']);
  L.push(['  quad', 'スピーカー 4 本 (前 2・後ろ 2)']);
  L.push(['  5.1', '5.1ch (L R C LFE SL SR)']);
  L.push(['  7.1', '7.1ch (L R C LFE BL BR SL SR)']);
  L.push(['  auto', '出力のチャンネル数で選ぶ (8 → 7.1、6 → 5.1、4 → quad、2 → headphones)']);
  L.push('');
  L.push('  :speakers test   各スピーカーから順に音を出して確かめる');
  L.push('');
  L.push(`空間オーディオ: ${settings.get('spatial') ? `オン (響き ${settings.get('reverb')}%)` : 'オフ'}  — 壁の向こうや遠くの音がこもり、建物の中と外で響きが変わります (:set nospatial / :set reverb=50)`);
  L.push('  Windows Sonic / Dolby Atmos for Headphones をオンにすると出力が 7.1 に見えることが多く、:speakers auto で OS の立体音響を使えます。');
  L.push('');
  L.push('5.1 / 7.1 で鳴らすには、OS の音声出力を 5.1 / 7.1 にしてください (Windows: サウンドの設定 → スピーカーの構成)。');
  L.push('出力が 2 チャンネルのままだと、ブラウザーは 2 チャンネルしか出せません (上の「最大」の数)。');
  showMsg(':speakers — サラウンド', L);
}

/// An Equalizer APO / AutoEq file → `:set eq=`.
function importEq(text, label) {
  let r;
  try {
    r = apoToEq(text);
  } catch (e) {
    return balloon(`${label}: EQ として読めません`, String(e.message || e), 'err');
  }
  const res = settings.command([`eq=${r.value}`]);
  if (res.error) return balloon(`${label}: EQ として読めません`, res.error, 'err');
  balloon(`EQ を読み込みました: ${label}`, [`eq=${r.value}`, ...r.warnings].join(' · '), r.warnings.length ? 'err' : '');
  return undefined;
}

/// :sounds — the event sounds, where each comes from and whether it loaded.
function showSounds() {
  sound.wake();
  const st = sound.sampleStatus();
  const m = mergedSkin();
  const state = { file: '再生できます', tune: '合成音', none: 'ファイルなし (無音)', '?': '確認中 (キーを押してからもう一度)' };
  const L = ['次の場面で、スキンの "sounds" に書いた音声ファイルを鳴らします。', ''];
  for (const [name, when] of Object.entries(EVENT_SOUNDS)) {
    const src = m.sounds[name];
    const what = !src ? '' : typeof src === 'string' ? src.split('/').pop() : Array.isArray(src) ? `${name}.wav` : src.notes ? theme.title : 'ファイル';
    const from = src ? `${FROM[m.from.sounds[name]]}: ${what}` : '—';
    L.push([`  ${name}`, when, state[st[name]], from]);
  }
  L.push('');
  L.push('  .wav / .mp3 / .ogg を読みます。音量は :set volume=70。ファイルが無い場面では何も鳴りません (被弾だけは合成音)。');
  L.push('  自分の音にするには、スキンの skin.json に "sounds": { "startup": "sounds/boot.wav" } のように書きます (:help config)。');
  showMsg(':sounds — 効果音のファイル', L);
}

// ---------------------------------------------------------------- .vimfpsrc and :skin

/// Reads a .vimfpsrc (its text). `set`, `skin` and `custom` take effect;
/// `host` lines are kept for :mkvimrc (vimfps host reads them).
function sourceText(text, label) {
  const cmds = parseRc(text);
  const host = [];
  const notes = [];
  const held = new Set();
  let skinChanged = false;
  let n = 0;
  const errors = applyRc(cmds, {
    set: (args) => {
      n++;
      const r = settings.command(args);
      notes.push(...r.notes);
      for (const k of r.held) held.add(k);
      return r.error;
    },
    skin: (args) => {
      if (args.length !== 1) return 'E474: skin の後に名前を 1 つ (使わないなら skin off)';
      profile.put('skin', args[0] === 'off' || args[0] === 'none' ? null : args[0]);
      skinChanged = true;
      n++;
      return null;
    },
    custom: (args) => {
      const e = customCommand(args, custom);
      if (!e) {
        saveCustom();
        n++;
      }
      return e;
    },
    host: (raw) => {
      host.push(raw);
      return null;
    },
  });
  if (host.length) profile.put('host', host);
  if (skinChanged) {
    loadMySkin().then((missing) => {
      if (missing) balloon(missing, '', 'err');
      refreshLook();
    });
  }
  if (held.size) notes.push(heldNote([...held]));
  const what = `${n} 行を実行${host.length ? ` · host の行 ${host.length} 個 (vimfps host 用に保存)` : ''}`;
  if (errors.length) showMsg(`:source ${label} — エラー ${errors.length} 件`, [`${label}: ${what}`, ...notes, '', ...errors]);
  else balloon(`"${label}" を読み込みました`, [what, ...notes].join(' · '));
}

/// :source — a .vimfpsrc (or a zip with one): picked, or from a URL.
async function sourceCommand(args) {
  if (!args) return pickFiles({ title: ':source — ファイルを選ぶ', what: '.vimfpsrc (またはスキンと一緒にまとめた zip)', many: true, accept: '' }, (files) => importFiles(files, 'skin'));
  try {
    const res = await fetch(new URL(args, window.location.href), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const name = args.split(/[\\/?#]/).filter(Boolean).pop() || RC_NAME;
    if (/\.zip$/i.test(name) || (res.headers.get('content-type') || '').includes('zip')) return importBundle(await readZip(await res.arrayBuffer()), name.replace(/\.zip$/i, ''));
    return sourceText(await res.text(), name);
  } catch (e) {
    return balloon('読み込めません', `${args}: ${e.message || e}`, 'err');
  }
}

function rcText(skinDir) {
  return buildRc({ set: settings.changedArgs(), skin: profile.get('skin') || null, custom, host: profile.get('host') || [], skinDir });
}

const EXT_OF = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp' };

/// A skin as zip entries under `prefix`; `withTextures`: the `:texture`
/// images go in too (over the skin's).
async function skinEntries(rec, withTextures, prefix) {
  const manifest = rec ? JSON.parse(JSON.stringify(rec.manifest)) : { name: 'my-skin', textures: {}, sounds: {}, ui: {} };
  manifest.textures = manifest.textures || {};
  const files = { ...((rec && rec.files) || {}) };
  if (withTextures) {
    for (const [slot, o] of texOverrides) {
      const m = (o.name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
      const p = `textures/${slot}.${(m && m[1]) || EXT_OF[o.blob.type] || 'png'}`;
      files[p] = o.blob;
      manifest.textures[slot] = o.size ? { file: p, size: o.size } : p;
    }
  }
  const used = new Set([...Object.values(manifest.textures).map((t) => (typeof t === 'string' ? t : t.file)), ...Object.values(manifest.sounds || {})]);
  const out = [{ path: `${prefix}skin.json`, data: `${JSON.stringify(manifest, null, 2)}\n` }];
  for (const [p, blob] of Object.entries(files)) if (used.has(p)) out.push({ path: prefix + p, data: new Uint8Array(await blob.arrayBuffer()) });
  return out;
}

/// :mkvimrc — downloads .vimfpsrc. :mkvimrc! — a zip with .vimfpsrc and
/// your skin (with the :texture images): everything, to carry elsewhere.
async function mkvimrc(bang) {
  if (!bang) {
    download(new Blob([rcText(false)], { type: 'text/plain' }), RC_NAME);
    return balloon(`${RC_NAME} を書き出しました`, 'vimfps host でも使うなら ~/.vimfpsrc という名前で置きます (ブラウザーが vimfpsrc.txt などに変えていたら直してください)');
  }
  const name = profile.get('skin');
  const rec = name ? await getSkinRecord(name) : null;
  const hasSkin = !!rec || texOverrides.size > 0;
  const entries = [{ path: RC_NAME, data: rcText(hasSkin) }];
  if (hasSkin) entries.push(...(await skinEntries(rec, true, 'skin/')));
  download(writeZip(entries), 'vimfps-profile.zip');
  return balloon('vimfps-profile.zip を書き出しました', `${RC_NAME}${hasSkin ? ` とスキン (${rec ? rec.name : 'my-skin'})` : ''}。別のブラウザーでは、この zip をドロップすれば全部入ります`);
}

async function skinLines() {
  const L = ['スキン — テクスチャ・効果音・UI の色をまとめたもの。下ほど優先して重なります (書いていない項目は下の段から)。', ''];
  const row = (label, layer, extra = '') => L.push([`  ${label}`, `${layer ? `${layer.name}  (${skinSummary(layer)})` : '—'}${extra}`]);
  row('1. 同梱', skins.site);
  row('2. ホスト', skins.host, serverInfo && serverInfo.skin && !skins.host ? '  (読み込めませんでした)' : '');
  const under = hostTheme() ? 'ホストが全員でそろえています。使っている間は 1 の代わりで、2 はこの上に重なります' : '使っている間は 1 と 2 の代わり。:theme';
  L.push(['  3. テーマ', theme.name === DEFAULT_THEME ? '—' : `${theme.title}  (${under})`]);
  row('4. 自分のスキン', skins.mine, profile.get('skin') && !skins.mine ? `  ("${profile.get('skin')}" はこのブラウザーにありません)` : '');
  L.push(['  5. :texture', texOverrides.size ? [...texOverrides.keys()].join(', ') : '—']);
  if (asideNote()) L.push(`  4 と 5 は使っていません${asideNote()}`);
  L.push('');
  L.push('このブラウザーに入っているスキン:');
  const recs = await listSkinRecords();
  if (!recs.length) L.push('  (なし)');
  for (const r of recs) L.push([`  ${r.name === profile.get('skin') ? '*' : ' '} ${r.name}`, `${skinSummary(r.manifest)}${sessionSkins.has(r.name) ? '  (保存できていません)' : ''}`]);
  L.push('');
  L.push(['  :skin 名前', 'そのスキンを使う']);
  L.push(['  :skin off', '使わない (ホスト・同梱の分だけ)']);
  L.push(['  :skin load', 'zip や skin.json と素材のファイルを選んで入れる (フォルダーや zip をドロップしても入ります)']);
  L.push(['  :skin export [名前]', 'スキンを zip で書き出す']);
  L.push(['  :skin rm 名前', 'このブラウザーから消す']);
  L.push(['  :mkvimrc!', '.vimfpsrc とスキンをまとめた zip を書き出す (別のブラウザーへの引っ越しに)']);
  L.push('');
  L.push(`  skin.json の書き方: :help config / ${DOC_URL}`);
  return L;
}

async function skinCommand(args) {
  const [a, b] = tokenize(args);
  if (!a || a === 'list' || a === 'ls') return showMsg(':skin — スキン', await skinLines());
  if (a === 'load' || a === 'open') return pickFiles({ title: ':skin load — ファイルを選ぶ', what: 'スキンの zip (または skin.json と、その画像・音のファイル)', many: true, accept: '' }, (files) => importFiles(files, 'skin'));
  if (a === 'export') {
    const name = b || profile.get('skin');
    const rec = name ? await getSkinRecord(name) : null;
    if (!rec) return balloon(`E: 書き出すスキンがありません${name ? `: ${name}` : ''}`, ':skin で一覧', 'err');
    download(writeZip(await skinEntries(rec, false, '')), `${rec.name}.zip`);
    return balloon(`${rec.name}.zip を書き出しました`, 'ドロップすれば入ります。vimfps host --skin で全員に配るときは展開したフォルダーを指定します');
  }
  if (a === 'rm' || a === 'delete' || a === 'del') {
    if (!b) return balloon('E: 消すスキンの名前を書いてください', ':skin rm 名前', 'err');
    sessionSkins.delete(b);
    try {
      await skinStore.remove(b);
    } catch {
      // Not stored.
    }
    if (profile.get('skin') === b) await useSkin('off');
    return balloon(`スキン "${b}" を消しました`);
  }
  return useSkin(a);
}

/// :help ai — how an AI gets into a match: the short version of the README.
function aiHelp() {
  const { origin, hostname } = window.location;
  const here = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  // (Hosts take AI players since 1.10.)
  const [major, minor] = (serverInfo?.version || '0.0').split('.').map(Number);
  const host = major > 1 || (major === 1 && minor >= 10);
  return [
    'AI に遊んでもらう — Claude Code や Muse などの AI が、MCP (AI に道具を渡すための決まり) でつないで、同じ試合に参加できます。',
    '',
    '  1. vimfps host で試合を開く (クラウドで動く AI と遊ぶなら vimfps host --tunnel)',
    '  2. 端末に「AI:」と出る URL を AI に渡す。参加用の URL の後ろに /mcp を付けたものです (合言葉があれば、それも)',
    '     管理ページの「AI に遊んでもらう: 案内をコピー」なら、そのまま AI との会話に貼れます',
    ...(host ? ['', `  このホストの URL: ${origin}/mcp${here ? '  (ホストと同じパソコンで動く AI だけがつなげます)' : ''}`] : []),
    '',
    ['  Claude Code', `claude mcp add --transport http vimfps ${host ? origin : 'http://localhost:7777'}/mcp`],
    ['  ほかの AI', 'その URL を、リモートの MCP サーバー (Streamable HTTP、サインイン不要) として登録'],
    '',
    'ホストが決められること (vimfps host のオプション。管理ページでも)',
    ['  --ai-range 10', '敵の手がかりを出す距離 (m、0〜250。既定 10)。もっと遠くの敵は、AI が画像の中から見つけて指します'],
    ['  --ai-see both', '渡すもの (both 画像とテキスト、picture 画像だけ、text テキストだけ。既定 both)'],
    ['  --ai-skill 3', '反応と狙いの良さ (1〜5。既定 3)'],
    ['  --no-ai', 'AI を参加させない'],
    '',
    `くわしくは ${AI_DOC_URL}`,
  ];
}
const AI_DOC_URL = 'https://github.com/igarinpiano/vim-fps#ai-に遊んでもらう-mcp';

/// :help config — the short version of docs/config.md.
const CONFIG_HELP = [
  '設定ファイル (.vimfpsrc) とスキン — くわしくは ' + DOC_URL,
  '',
  '.vimfpsrc: 設定を 1 つのテキストファイルに。Vim の vimrc と同じ書き方 (" から行末までコメント)',
  ['  set adssens=30 forward=j nocompass', ':set と同じ'],
  ['  set theme=95', 'テーマ (:theme で一覧)'],
  ['  skin my-skin', 'このブラウザーに入れたスキンを使う (skin off で使わない)'],
  ['  custom bots=8 skill=4 rule=last time=15', 'カスタムマッチのフォームの値'],
  ['  host bots=5 time-limit=15 tunnel', 'vimfps host のオプション (~/.vimfpsrc に置くと host が読みます)'],
  ['  host set theme=95 fov=90', '参加者全員の設定をそろえる (vimfps host --set と同じ)'],
  '',
  ['  :mkvimrc', '今の設定を .vimfpsrc として書き出す'],
  ['  :mkvimrc!', '.vimfpsrc とスキンをまとめた zip を書き出す (別のブラウザーへの引っ越しに)'],
  ['  :source', '.vimfpsrc (か zip) を選んで読み込む。:source URL も可。ページへのドロップでも読めます'],
  '',
  'スキン: テクスチャ・効果音・UI の色を、skin.json のある 1 つのフォルダー (zip) に',
  '  { "name": "my-skin",',
  '    "textures": { "ground": "textures/grass.png", "wall": { "file": "textures/brick.jpg", "size": 3 } },',
  '    "sounds": { "startup": "sounds/boot.wav", "error2": "sounds/hit.ogg" },',
  '    "ui": { "window": "#ece9d8", "crosshair": "#00ff66" } }',
  `  textures: ${Object.keys(TEXTURE_SLOTS).join(' ')}`,
  `  sounds:   ${Object.keys(EVENT_SOUNDS).join(' ')}`,
  `  ui:       ${Object.keys(UI_VARS).join(' ')}`,
  '',
  '  重なる順 (右ほど優先): 同梱 (web/assets/skin.json) < ホスト (vimfps host --skin DIR) < テーマ (:theme) < 自分のスキン (:skin) < :texture',
  '  :skin で一覧と使い方。フォルダーや zip をこのページにドロップすると入ります',
];

function hostLines() {
  const lines = profile.get('host') || [];
  return [
    'host の行は vimfps host が読む設定です (ブラウザーでは使いません)。:source で読んだ .vimfpsrc の分を覚えていて、:mkvimrc で書き戻します。',
    '',
    ...(lines.length ? lines.map((l) => `  ${l}`) : ['  (なし)']),
    '',
    '  書ける項目: port bind tunnel password bots bot-skill max-players time-limit frag-limit seed name',
    '              no-respawn no-ring no-tanks quality tick send max-ai ai-skill ai-range ai-see no-ai no-update-check no-network-check web',
    '              skin admin admin-port admin-bind admin-tunnel autostart replay',
    '  全員の設定をそろえる: host set theme=95 fov=90 nocompass (:set と同じ書き方)',
    `  くわしくは ${DOC_URL}`,
  ];
}

// ---------------------------------------------------------------- themes
//
// A theme (themes.js) is on as <html data-theme="…">, which its part of
// themes.css goes by. The rest of it is put on here: what the windows are
// called, the world (render.js), the sounds and textures (its layer of the
// skins above) and the read-outs it brings along (themehud.js).

const themeHud = new ThemeHud($('themehud'));
const radar = new Radar($('radar').firstElementChild);
// How it is shown (themes.css), read once each time it appears.
let radarRound = null;

/// The names in the title bars, as index.html has them.
const WINDOW_TITLES = {};
for (const id of ['title', 'inventory', 'mapwin', 'chatwin', 'cmdwin', 'customwin', 'themewin', 'resultwin']) WINDOW_TITLES[id] = windowTitle(id).textContent;
const TITLE_LOGO = $('title-logo').innerHTML;
const MAP_LEGEND = $('map-hint').innerHTML;
const TITLE_TAG = $('title-tag').textContent;

function windowTitle(id) {
  return document.querySelector(`#${id} .titlebar span`);
}

/// Puts the theme named in the settings on the page and the world.
function applyTheme() {
  theme = findTheme(settings.get('theme')) || THEMES[0];
  if (theme.name === DEFAULT_THEME) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme.name;
  frameBox = null;
  radarRound = null;
  const names = word('windows') || {};
  for (const [id, text] of Object.entries(WINDOW_TITLES)) setText(windowTitle(id), names[id] ?? text);
  // (A theme's logo is markup of ours, from themes.js.)
  const logo = word('logo') || TITLE_LOGO;
  $('title-logo').innerHTML = logo.px ? lettering(logo.px, logo.rough) : logo;
  const tag = word('tag') ?? TITLE_TAG;
  setText($('title-tag'), Array.isArray(tag) ? tag[Math.floor(Math.random() * tag.length)] : tag);
  $('map-hint').innerHTML = theme.map ? mapLegend(mapColors(theme)) : MAP_LEGEND;
  decorate($('deco'), theme.name);
  themeHud.set(theme.hud || null);
  applyMode(vim.mode);
  applyWorld();
  refreshLook();
  if (vim.mode === 'menu') renderMenu();
  if (vim.mode === 'map') drawMap();
  layoutHud(true);
}

/// The world's part of the theme, onto the renderer (once there is one).
function applyWorld() {
  if (!renderer) return;
  renderer.setLook(themeWorld());
  // (Its windows may leave the view more or less room.)
  renderer.resize();
}

/// How much of the page the frame around the view takes (px): the bars at
/// the bottom, the top and the left (style.css: --bar …).
let frameBox = null;
/// How high the game is: the page, but for the strip under a replay.
const pageHeight = () => $('app').clientHeight;

function frameInsets() {
  if (!frameBox) {
    const cs = getComputedStyle(document.documentElement);
    const px = (k) => parseFloat(cs.getPropertyValue(k)) || 0;
    frameBox = { bottom: px('--bar'), top: px('--bar-top'), left: px('--bar-left') };
  }
  return frameBox;
}
window.addEventListener('resize', () => {
  frameBox = null;
  radarRound = null;
});
// Where the page changes its size without the window saying so (a browser
// inside an app, whose bars come and go): said here, to all who listen.
let pageSize = '';
const sizeNow = () => `${$('app').clientWidth} ${pageHeight()}`;
window.addEventListener('resize', () => (pageSize = sizeNow()));
new ResizeObserver(() => {
  if (sizeNow() !== pageSize) window.dispatchEvent(new Event('resize'));
}).observe($('app'));

/// :theme — alone, the list to try them on; with a name, that one.
function themeCommand(arg) {
  if (!arg) return openThemes();
  const t = findTheme(arg);
  if (!t) return balloon(`E185: Cannot find color scheme '${arg}'`, `${THEMES.map((x) => x.name).join(' / ')} (:theme で一覧)`, 'err');
  settings.command([`theme=${t.name}`]);
  if (settings.isShared('theme')) return balloon(`ここではホストのテーマです: ${theme.title}`, `${t.title} は${whenOwn()}`);
  return sayTheme(t);
}

/// Says which theme is on, in place of what was said of the one before.
let themeSaid = null;
function sayTheme(t) {
  if (themeSaid) themeSaid.remove();
  balloon(`テーマ: ${t.title}`, themeNote(t));
  themeSaid = $('balloons').lastChild;
}

function themeNote(t) {
  if (t.name === DEFAULT_THEME) return t.desc;
  const usual = settings.get('worldtheme') ? '' : ' · 3D の世界はいつもの見た目のまま (:set worldtheme で一緒に)';
  return `${t.desc}${usual} · :theme xp で元に戻ります`;
}

// The list of themes: the row, where it was opened from, and the theme to
// go back to when it is closed without choosing.
const picker = { sel: 0, back: 'menu', was: DEFAULT_THEME, open: false };

function openThemes() {
  // (Nothing to try on: the host has one on everybody.)
  if (settings.isShared('theme') && !settings.lent) return balloon(`テーマはホストが全員でそろえています: ${theme.title}`, `:theme 名前 で選んだ自分のテーマは${whenOwn()}`);
  picker.back = modeBehind();
  picker.was = theme.name;
  picker.own = settings.own('theme');
  picker.lent = settings.isLent('theme') ? theme.name : null;
  picker.open = true;
  picker.sel = THEMES.indexOf(theme);
  showBase('theme');
  vim.setMode('theme');
  renderThemes();
}

function renderThemes() {
  const ol = $('theme-list');
  ol.innerHTML = '';
  THEMES.forEach((t, i) => {
    const li = document.createElement('li');
    li.className = `${i === picker.sel ? 'sel' : ''}${t.name === picker.was ? ' on' : ''}`;
    const chips = (t.chips || []).map((c) => `<i style="background:${c}"></i>`).join('');
    li.innerHTML = `<span class="chips">${chips}</span><b>${esc(t.name)}</b> — ${esc(t.title)}<span class="sub">${esc(t.desc)}</span>`;
    ol.appendChild(li);
  });
  const sel = ol.children[picker.sel];
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
}

/// Moves in the list and tries that theme on (it is kept with Enter).
function themeMove(n, absolute) {
  const last = THEMES.length - 1;
  const to = absolute ? (n < 0 ? last : n) : picker.sel + n;
  const sel = Math.max(0, Math.min(last, to));
  if (sel === picker.sel) return;
  picker.sel = sel;
  settings.set('theme', THEMES[sel].name, false);
  renderThemes();
  sound.event('startup');
}

/// Closes the list: the theme tried on stays (`keep`), or the one from
/// before comes back. Also when something else takes the screen (a match
/// that ends, a lost connection): see the mode callback.
function closeThemes(keep) {
  if (!picker.open) return;
  picker.open = false;
  if (keep) {
    settings.set('theme', theme.name);
    settings.save();
  } else if (theme.name !== picker.was || settings.isLent('theme') !== (picker.lent !== null)) settings.putBack('theme', picker.own, picker.lent);
  show('themewin', false);
  if (vim.mode !== 'theme') return;
  showBase(picker.back);
  vim.setMode(picker.back);
  syncMode();
  if (keep && theme.name !== picker.was) sayTheme(theme);
}

/// What the theme's own read-outs show (themehud.js), once a frame.
function updateThemeHud(now) {
  const el = $('radar');
  const want = settings.get('minimap');
  const on = (want === 'on' || (want === 'auto' && !!theme.minimap)) && game.alive && !game.watching && game.intermission == null;
  el.classList.toggle('hidden', !on);
  document.body.classList.toggle('radar', on);
  if (!on) radarRound = null;
  else {
    if (radarRound === null) {
      radarRound = getComputedStyle(el).borderTopLeftRadius === '50%';
      radar.resize(el.clientWidth, el.clientHeight);
    }
    const mine = game.myTank;
    radar.draw({
      map: game.map,
      x: game.pos.x,
      z: game.pos.z,
      yaw: game.yaw,
      col: mapColors(theme),
      round: radarRound,
      pickups: lastPickups,
      shots: game.shots.filter((s) => now - s.t < 3500),
      tanks: game.tanks.map((t) => ({ x: t.x, z: t.z, yaw: t.yaw, mine: t.id === mine, driven: t.driver != null })),
      ring: game.ring,
    });
  }
  if (!theme.hud) return;
  const r = game.roster.get(game.myId);
  const tank = myTank();
  const gun = heldGun();
  const sp = game.specs || {};
  themeHud.update({
    me: game.watching ? null : game.me,
    name: r ? r.name : settings.get('name'),
    kills: r ? r.kills : 0,
    deaths: r ? r.deaths : 0,
    streak: game.streak,
    tank: tank ? { hp: Math.max(0, tank.hp), max: sp.tank_hp || 400, reload: tank.reload } : null,
    gun,
    gunName: gun ? gunName(gun.gun) : '',
    // What is in the hands, as the inventory calls it.
    held: () => (tank ? '戦車' : (invEntries().find((e) => e.slot === game.me.inv.sel) || {}).label || ''),
    // Shots in a full magazine; how much one can carry.
    mag: gun ? ((sp.guns || []).find((g) => g.id === gun.gun) || {}).mag : 0,
    most: { medkits: sp.max_medkits || 3 },
    mode: MODES[vim.mode] || '',
    sneak: game.sneak,
    x: game.pos.x,
    z: game.pos.z,
    half: game.map.half,
  });
}

// ---------------------------------------------------------------- chat

function openChat() {
  if (!game.conn) return;
  vim.setMode('insert');
  show('chatwin');
  const input = $('chatinput');
  input.value = '';
  input.focus();
}

function submitChat() {
  const text = $('chatinput').value.trim();
  if (text && game.conn) game.conn.send({ t: 'chat', text });
  closeChat();
}

function closeChat() {
  show('chatwin', false);
  $('chatinput').blur();
  if (vim.mode === 'insert') vim.setMode(game.watching ? 'spectate' : 'normal');
}

$('chatinput').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    submitChat();
  } else if (e.key === 'Escape' || (e.ctrlKey && e.key === '[')) {
    e.preventDefault();
    closeChat();
  } else if (editKey(e) || browserKey(e)) {
    e.preventDefault();
  }
  e.stopPropagation();
});

// ---------------------------------------------------------------- inventory

function invEntries() {
  const inv = game.me && game.me.inv;
  if (!inv) return [];
  const g = (i) => inv.guns[i];
  const gunRow = (i, slot) =>
    g(i)
      ? { slot, label: gunName(g(i).gun), sub: `${g(i).ammo} / ${g(i).reserve}`, ok: true }
      : { slot, label: '(空き)', sub: '銃は 2 丁まで (y で拾う)', ok: false };
  return [
    gunRow(0, 'gun0'),
    gunRow(1, 'gun1'),
    { slot: 'medkit', label: '回復キット', sub: `× ${inv.medkits}  (f で使用 +60)`, ok: inv.medkits > 0 },
    { slot: 'grenade', label: 'グレネード', sub: `× ${inv.grenades}  (f で投げる / dd)`, ok: inv.grenades > 0 },
  ];
}

let invCursor = 0;

function renderInventory() {
  const list = $('inv-list');
  const rows = invEntries();
  const sel = game.me && game.me.inv.sel;
  list.innerHTML = '';
  rows.forEach((r, i) => {
    const li = document.createElement('li');
    if (i === invCursor) li.className = 'sel';
    if (!r.ok) li.classList.add('disabled');
    li.innerHTML = `${r.slot === sel ? `${word('hand') || '▶'} ` : ''}${esc(r.label)}<span class="sub">${esc(r.sub)}</span>`;
    list.appendChild(li);
  });
}

function invSelect(n, absolute) {
  const rows = invEntries();
  if (!rows.length) return;
  if (absolute) invCursor = n < 0 ? rows.length - 1 : Math.min(n, rows.length - 1);
  else invCursor = Math.max(0, Math.min(rows.length - 1, invCursor + n));
  const r = rows[invCursor];
  if (r.ok && game.conn) {
    game.conn.send({ t: 'select', slot: r.slot });
    game.me.inv.sel = r.slot;
    sound.click();
  } else if (absolute && !r.ok) balloon(r.slot === 'medkit' ? '回復キットがありません' : r.slot === 'grenade' ? 'グレネードがありません' : '銃は 1 丁だけです', '持っているものは、前のままです', 'err');
  renderInventory();
}

// ---------------------------------------------------------------- map window

const PLAYER_HUES = [0.0, 0.58, 0.12, 0.33, 0.8, 0.5, 0.05, 0.68, 0.22, 0.9];

let mapDrawn = 0;

function drawMap() {
  if (!game.map) return;
  const col = mapColors(theme);
  // Few colours take a pass over every pixel: ten times a second will do.
  if (col.shades) {
    const now = performance.now();
    if (now - mapDrawn < 100) return;
    mapDrawn = now;
  }
  const c = $('mapcanvas');
  const ctx = c.getContext('2d');
  paintMap(ctx, c.width, col);
  if (col.shades) inShades(ctx, c.width, c.height, col.shades);
}

/// A name next to a mark at (x, y), inside the map: on its left where there
/// is no room on the right.
function mapName(ctx, W, text, x, y) {
  const w = ctx.measureText(text).width;
  const left = x + 7 + w <= W - 3 ? x + 7 : Math.max(3, x - 7 - w);
  const base = Math.max(12, Math.min(W - 5, y));
  ctx.strokeText(text, left, base);
  ctx.fillText(text, left, base);
}

function paintMap(ctx, W, col) {
  const map = game.map;
  const k = W / (map.half * 2);
  const tx = (x) => (x + map.half) * k;
  const font = `12px ${theme.world?.labels?.font || 'system-ui, sans-serif'}`;
  paintField(ctx, map, W, col);
  for (const p of renderer ? [...lastPickups] : []) paintPickup(ctx, tx(p.x), tx(p.z), 3.5, col, p.kind);
  // Gunfire heard in the last seconds.
  const now = matchNow();
  for (const sh of game.shots) {
    if (now - sh.t > 3500) continue;
    ctx.strokeStyle = col.shot;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(tx(sh.x), tx(sh.z), 7, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Tanks: a square, with a line where the gun points.
  for (const t of game.tanks) {
    const mine = t.id === game.myTank;
    ctx.save();
    ctx.translate(tx(mine ? game.pos.x : t.x), tx(mine ? game.pos.z : t.z));
    ctx.rotate(-t.yaw);
    ctx.fillStyle = t.driver != null ? col.driven : col.tank;
    ctx.strokeStyle = mine ? '#fff' : '#000';
    ctx.lineWidth = 1.5;
    ctx.fillRect(-5, -6.5, 10, 13);
    ctx.strokeRect(-5, -6.5, 10, 13);
    ctx.restore();
    const aim = mine ? game.yaw : t.aim;
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tx(t.x), tx(t.z));
    ctx.lineTo(tx(t.x) - Math.sin(aim) * 11, tx(t.z) - Math.cos(aim) * 11);
    ctx.stroke();
  }
  // The ring: now (red), and where it is going (white, dashed).
  if (game.ring) paintRing(ctx, game.ring, k, tx, [0, 0, W, W], col);
  // Watching: everyone, with names (the one followed in yellow).
  if (game.watching) {
    const snap = game.snaps[game.snaps.length - 1];
    ctx.font = font;
    for (const p of snap ? snap.players.values() : []) {
      if (!p.alive) continue;
      const followed = p.id === game.follow;
      ctx.fillStyle = followed ? col.view : col.player || `hsl(${(PLAYER_HUES[p.id % PLAYER_HUES.length] * 360).toFixed(0)}, 65%, 50%)`;
      ctx.strokeStyle = '#000';
      ctx.lineWidth = followed ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.arc(tx(p.x), tx(p.z), followed ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Facing.
      ctx.beginPath();
      ctx.moveTo(tx(p.x), tx(p.z));
      ctx.lineTo(tx(p.x) - Math.sin(p.yaw) * 10, tx(p.z) - Math.cos(p.yaw) * 10);
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 3;
      mapName(ctx, W, `${nameOf(p.id)}${p.hp != null ? ` ${Math.round(p.hp)}` : ''}`, tx(p.x), tx(p.z) - 6);
    }
    // Your own view: where the camera is, and the wedge it looks along
    // (whichever camera it is: a player's eyes, automatic, free, the sky).
    const cx = tx(game.pos.x);
    const cz = tx(game.pos.z);
    const halfFov = halfWidth(game.fov, renderer.camera.aspect);
    // Looking down, the view reaches less far across the ground.
    const reach = 46 * Math.max(0.35, Math.cos(game.camPitch || 0));
    const dir = -game.yaw - Math.PI / 2;
    ctx.fillStyle = col.wedge;
    ctx.strokeStyle = col.view;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cz);
    ctx.arc(cx, cz, reach, dir - halfFov, dir + halfFov);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = col.view;
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cz, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (game.sky) {
      // From the sky: the spot in the middle of the screen.
      ctx.strokeStyle = col.view;
      ctx.lineWidth = 2;
      ctx.strokeRect(tx(game.sky.x) - 6, tx(game.sky.z) - 6, 12, 12);
    }
    ctx.font = font;
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000';
    ctx.fillStyle = col.view;
    mapName(ctx, W, '視点', cx, cz + 14);
    return;
  }
  // You: a triangle pointing where you look.
  ctx.save();
  ctx.translate(tx(game.pos.x), tx(game.pos.z));
  ctx.rotate(-game.yaw);
  ctx.fillStyle = col.you;
  ctx.strokeStyle = '#000';
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.lineTo(6, 7);
  ctx.lineTo(-6, 7);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}
let lastPickups = [];

// ---------------------------------------------------------------- title menu

/// `was`: the row before a number was typed (that of the number shows while
/// it is), or null.
const menu = { items: [], sel: 0, was: null };

function buildMenu() {
  menu.items = [];
  menu.was = null;
  // Offline games on a host's page are only for warming up: the label
  // says they are not the server's match (that one the admin runs).
  const off = serverInfo ? 'ひとりで (サーバーの試合とは別)' : 'オフライン';
  if (serverInfo) {
    const mode = serverInfo.respawn === false ? ' · 復活なし' : '';
    const managed = serverInfo.managed ? ' · 試合は管理者が開始' : '';
    menu.items.push({
      label: 'このサーバーに参加',
      sub: `${serverInfo.name} · v${serverInfo.version}${mode}${serverInfo.password ? ' · 合言葉あり' : ''}${managed}`,
      run: () => connect(''),
    });
    menu.items.push({ label: 'このサーバーを観戦', sub: '試合には出ずに見る (:play で途中参加)', run: () => connect('', true) });
  }
  menu.items.push({ label: '射撃訓練場', sub: `${off} · 10〜400 m の的 · 全武器 · 弾無限`, run: () => startPractice(0, { range: true }) });
  // A match with its own rules is the admin's business on a host.
  if (!serverInfo) menu.items.push({ label: 'カスタムマッチ', sub: 'オフライン · bot の数・強さ・ルール・時間を選ぶ', run: () => openCustom() });
  menu.items.push({ label: '練習する', sub: `${off} · bot 5 体`, run: () => startPractice(5) });
  menu.items.push({ label: '練習する (復活なし)', sub: `${off} · bot 5 体 · 最後の 1 人が勝ち`, run: () => startPractice(5, { noRespawn: true }) });
  menu.items.push({ label: 'リプレイを見る', sub: `${SUFFIX} のファイルを選ぶ (ここに落としても始まります)`, run: () => pickReplay() });
  menu.items.push({ label: 'URL を指定して接続', sub: ':connect URL', run: () => openCommand('connect ') });
  menu.items.push({ label: '操作説明', sub: ':help', run: () => showMsg(':help', HELP) });
  menu.items.push({ label: '設定', sub: ':options', run: () => showMsg(':options — :set で変更できます', optionsHelp()) });
  menu.items.push({ label: 'テーマ', sub: settings.isShared('theme') ? `ホストが全員でそろえています: ${theme.title}` : ':theme · Windows 95 風・GTA 6 風など', run: () => openThemes() });
  menu.sel = Math.min(menu.sel, menu.items.length - 1);
  renderMenu();
}

function renderMenu() {
  const ol = $('menu');
  ol.innerHTML = '';
  menu.items.forEach((it, i) => {
    const li = document.createElement('li');
    if (i === menu.sel) li.className = 'sel';
    li.innerHTML = `${esc(it.label)}<span class="sub">${esc(it.sub)}</span>`;
    ol.appendChild(li);
  });
  // A short screen scrolls the menu: keep the selected row in view.
  const sel = ol.children[menu.sel];
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
  const name = settings.get('name');
  $('title-name').innerHTML = `名前: <b>${esc(name || '(未設定 — :set name=名前)')}</b>`;
  $('title-version').textContent = `v${VERSION}`;
}

function showTitle() {
  shutWindows();
  document.body.dataset.scene = 'title';
  show('title');
  show('hud', false);
  buildMenu();
  vim.setMode('menu');
}

// ---------------------------------------------------------------- connection

/// What the host of this page has set for everyone, as words of :set (none
/// on any other page).
let homeShared = [];

/// Whether you are on the server whose page this is (not one of :connect).
function atHome() {
  return !!serverInfo && !!game.conn && !game.practice && game.conn.stats.url === parseServerUrl('', window.location).ws;
}

/// Puts into force what a host has set for everyone (`vimfps host --set
/// theme=95`), over your own settings: that of the server you are on; off
/// it, on the title and in practice, that of the host whose page this is.
/// Returns whether that is something new.
function takeShared() {
  if (atHome()) homeShared = game.shared;
  const was = settings.sharedWords().join(' ');
  const theme0 = settings.isShared('theme');
  // (In a replay it is how the match looked: one may have it otherwise.)
  settings.share(game.conn && !game.practice ? game.shared : homeShared, !!game.replay);
  if (settings.sharedWords().join(' ') === was) return false;
  if (settings.isShared('theme') !== theme0) {
    // There is none to choose from the list now; and your own skin goes
    // (and comes back) with it.
    closeThemes(false);
    refreshLook();
  }
  if (!game.map) buildMenu();
  return true;
}

/// Says what that is: `change`, when you were there before.
function sayShared(change) {
  const now = settings.sharedWords().join(' ');
  if (now && game.replay) balloon(change ? 'ホストが全員の設定を変えました' : 'ホストがそろえた設定で再生します', `${now} · :theme や :set で、自分の設定に変えられます`);
  else if (now && change) balloon('ホストが全員の設定を変えました', now);
  else if (now) balloon('ホストが全員の設定をそろえています', `${now} · ${homeShared.length ? 'このホストのページ' : 'このサーバー'}にいる間だけです (自分の設定は変わりません)`);
  else if (change) balloon('ホストが設定をそろえるのをやめました', '自分の設定に戻りました');
}

/// Nothing of the match that was on stays, in play or on the screen.
function endMatch() {
  hangUp();
  vim.replay = false;
  sound.quiet = false;
  reel.show(null);
  if (game.conn) game.conn.close();
  resetGame();
  lastPickups = [];
  if (renderer) renderer.clear();
  hideDeath();
  showLobby(false);
  for (const id of ['resultwin', 'progress']) show(id, false);
  $('chatlog').textContent = '';
  takeShared();
  if (skins.host !== homeSkin) {
    skins.host = homeSkin;
    refreshLook();
  }
}

/// The match on `conn` (it begins with its welcome) in place of the one on.
function attach(conn, practice) {
  endMatch();
  game.conn = conn;
  game.practice = practice;
  conn.onmessage = onMessage;
  conn.onclose = (reason) => {
    if (game.conn !== conn) return;
    leave();
    showMsg('切断', [reason], true);
  };
}

function joinMsg(password, spectate = false) {
  return { t: 'join', name: settings.get('name') || '', password: password || null, protocol: PROTOCOL, spectate, hz: display.hz };
}

/// The server being called: { conn, timer }, or null. What is on goes on
/// until it has let you in.
let dialing = null;
/// How long it has to pick up, and then to answer (ms).
const DIAL_TIMEOUT = 15000;
/// How often it is called again when it hangs up before its first word: too
/// many came at the same moment.
const REDIALS = 4;

/// Gives up on the server being called. Returns whether there was one.
function hangUp() {
  if (!dialing) return false;
  clearTimeout(dialing.timer);
  dialing.conn.close();
  dialing = null;
  return true;
}

function connect(input, spectate = false) {
  let target;
  let password;
  try {
    target = parseServerUrl(input, window.location);
    const own = window.location.hash.match(/pw=([^&]*)/);
    password = target.password ?? (own ? decodeURIComponent(own[1]) : null);
  } catch {
    balloon(`E: URL が読めません: ${input}`, '', 'err');
    return;
  }
  if (window.location.protocol === 'https:' && !target.secure) {
    balloon('https のページから ws:// には接続できません', 'ホストのページ (http://...) を直接開くか、トンネルの https URL を使ってください', 'err');
    return;
  }
  if (game.conn && game.conn.stats.url === target.ws) {
    balloon('もうこのサーバーに接続しています', ':watch で観戦、:play で参加、:q でやめる');
    return;
  }
  hangUp();
  balloon('接続中…', target.ws);
  dial(target, password, spectate, REDIALS);
}

function dial(target, password, spectate, redials) {
  let conn;
  try {
    conn = new WsConnection(target.ws);
  } catch (e) {
    dialing = null;
    connectFailed([String(e.message || e)]);
    return;
  }
  const failed = (lines) => {
    if (!dialing || dialing.conn !== conn) return;
    hangUp();
    connectFailed(lines);
  };
  const wait = () => setTimeout(() => failed([target.ws, 'サーバーから応答がありません']), DIAL_TIMEOUT);
  dialing = { conn, timer: wait() };
  conn.onopen = () => {
    clearTimeout(dialing.timer);
    dialing.timer = wait();
    conn.send(joinMsg(password, spectate));
  };
  conn.onclose = (reason) => {
    if (!dialing || dialing.conn !== conn) return;
    if (!conn.opened || !redials) {
      failed([target.ws, reason]);
      return;
    }
    // (Each at a moment of its own.)
    clearTimeout(dialing.timer);
    dialing.timer = setTimeout(() => dial(target, password, spectate, redials - 1), 200 + Math.random() * 1300);
  };
  // The server's first word is the welcome, or why not.
  conn.onmessage = (m) => {
    if (m.t === 'error') failed([m.text, '', '合言葉は URL の末尾に #pw=合言葉 を付けて開くか、:connect URL#pw=合言葉']);
    if (m.t !== 'welcome') return;
    clearTimeout(dialing.timer);
    dialing = null;
    attach(conn, false);
    onMessage(m);
  };
}

/// No connection came of it: a window on the title screen, or a notice when
/// it would be in the way (a match is on, something is being typed or read).
function connectFailed(lines) {
  if (!game.map && ['menu', 'form'].includes(vim.mode)) showMsg('接続できません', lines, true);
  else balloon('接続できません', lines.filter(Boolean).join(' · '), 'err');
}

// ---------------------------------------------------------------- watching this page's host
//
// On a host's page but not on its server (the title, or practising offline
// while the match waits for its admin), the host's /match.json is checked
// every 1.5 s: for what it sets for everyone, and, in practice, for the
// match: when the admin starts one the practice ends and the page joins it
// (:set noautojoin: only a notice).

const serverWatch = { phase: null, players: 0, busy: false, heard: 0 };
/// A host not heard from for so long (ms) is gone, and what it set with it.
const HOST_GONE = 8000;
const SERVER_PHASES = { lobby: '待機中', countdown: 'まもなく開始', live: '試合中', results: '結果' };

async function pollServer() {
  const waiting = () => serverInfo.managed && game.practice && !!game.map;
  if (!serverInfo || !waiting()) serverWatch.phase = null;
  if (!serverInfo || serverWatch.busy) return;
  if (game.conn && !game.practice) {
    serverWatch.heard = performance.now();
    return;
  }
  serverWatch.busy = true;
  const conn = game.conn;
  try {
    const r = await fetch('match.json', { cache: 'no-store' });
    const st = await r.json();
    if (game.conn !== conn || !st.phase) return;
    serverWatch.heard = performance.now();
    homeShared = st.shared || [];
    if (takeShared()) sayShared(true);
    // The menu says what the rules are, which may have changed since.
    if (st.rules && st.rules.respawn !== serverInfo.respawn) {
      serverInfo.respawn = st.rules.respawn;
      buildMenu();
    }
    if (!waiting()) return;
    const was = serverWatch.phase;
    serverWatch.phase = st.phase;
    serverWatch.players = st.players;
    const starting = st.phase === 'countdown' || (st.phase === 'live' && was != null && was !== 'live');
    if (starting && was !== 'countdown') {
      if (settings.get('autojoin')) {
        balloon('サーバーの試合が始まります', `練習を終えて参加します${st.countdown != null ? ` (${st.countdown} 秒後に開始)` : ''}`);
        sound.event('startup');
        connect('');
      } else balloon('サーバーの試合が始まります', ':join で参加 (:set autojoin で自動)');
    } else if (was == null) {
      balloon(
        st.phase === 'live' ? 'サーバーは試合中です' : 'サーバーの試合を待っています',
        st.phase === 'live' ? ':join で途中参加できます' : settings.get('autojoin') ? '管理者が試合を始めたら自動で参加します (:set noautojoin で切る)' : ':join で参加',
      );
    }
  } catch {
    // The host is gone or busy: try again next time.
    if (game.conn === conn && homeShared.length && performance.now() - serverWatch.heard > HOST_GONE) {
      homeShared = [];
      takeShared();
      balloon('ホストから返事がありません', '自分の設定に戻しました');
    }
  } finally {
    serverWatch.busy = false;
  }
}
setInterval(pollServer, 1500);

/// The task bar's ping: "練習 12 ms" offline (or the mode's name), "34 ms"
/// on a server.
function pingLabel() {
  const base = pingBase();
  if (!game.practice || !serverWatch.phase) return base;
  return `${base} · サーバー ${SERVER_PHASES[serverWatch.phase] || ''} ${serverWatch.players} 人`;
}

function pingBase() {
  if (game.replay) return 'リプレイ';
  const tag = game.practice ? (game.offlineName || offlineName({})).short : '';
  if (game.ping == null) return tag;
  const ms = `${game.ping < 10 ? game.ping.toFixed(1) : Math.round(game.ping)} ms`;
  return tag ? `${tag} ${ms}` : ms;
}

/// What an offline game is called: short (task bar) and long (messages).
function offlineName(mode) {
  if (mode.range) return { short: '訓練場', long: '射撃訓練場' };
  if (mode.custom) return { short: 'カスタム', long: 'カスタムマッチ' };
  return { short: '練習', long: mode.noRespawn ? '練習モード (復活なし)' : '練習モード' };
}

async function startPractice(bots, mode = {}) {
  const name = offlineName(mode);
  balloon(`${name.long}を準備中…`);
  try {
    const seed = mode.seed || Math.floor(Math.random() * 100000);
    const conn = await LocalConnection.create(seed, Number.isFinite(bots) ? bots : 5, { ...mode, pace: practicePace(settings, display.hz) });
    attach(conn, true);
    game.offlineName = name;
    conn.onopen = () => conn.send(joinMsg(null));
  } catch (e) {
    showMsg('エラー', [String(e.message || e)], true);
  }
}

// ---------------------------------------------------------------- replays

const reel = new Reel($('reel'), (key) => vim.reel(key));

function pickReplay() {
  // (Phones know no such kind of file: any may be picked.)
  pickFiles({ title: 'リプレイを見る', what: `リプレイのファイル (${SUFFIX})`, accept: touch.active ? '' : SUFFIX }, (files) => openReplay(files[0]));
}

/// Plays a replay from its file, in place of what was on (not of a match on
/// a server: nobody leaves one for a file that slipped).
async function openReplay(file) {
  if (game.conn && !game.practice && !game.replay) return balloon('試合に出ている間は、リプレイを開けません', ':q で抜けてから、もう一度どうぞ', 'err');
  if (!('DecompressionStream' in window)) return balloon('このブラウザーではリプレイを開けません', '新しい版のブラウザーで開いてください', 'err');
  balloon('リプレイを読んでいます…', file.name);
  const was = game.conn;
  try {
    const replay = await Replay.open(await file.arrayBuffer());
    if (game.conn !== was) return undefined;
    const player = new ReplayPlayer(replay);
    attach(player, false);
    game.replay = player;
    vim.replay = true;
    player.onjump = jumped;
    player.onkill = showKill;
    player.onclose = (why) => {
      if (game.replay !== player) return;
      leave();
      showMsg('リプレイ', [why], true);
    };
    // (Dropped from another window: the keys are for this one.)
    window.focus();
    reel.show(player);
    await player.start();
  } catch (e) {
    balloon('リプレイを開けません', `${file.name}: ${e.message || e}`, 'err');
  }
  return undefined;
}

/// The replay is at another time: what was in the air, on the marks and in
/// the messages was not of it.
function jumped() {
  if (renderer) renderer.clearEffects();
  foes.clear();
  muzzleAt.clear();
  tankSteps.clear();
  game.steps.clear();
  game.spotted.clear();
  game.seen.clear();
  Object.assign(game, { snaps: [], shots: [], fell: null, kick: 0, intermission: null });
  if (game.director) game.director.jump();
  // (Who was at it with whom then.)
  for (const [ago, m] of game.replay.hits(6000)) fought(m, ago);
  clearPips();
  for (const id of ['chatlog', 'balloons', 'dmgdir']) $(id).textContent = '';
  show('resultwin', false);
}

/// It went to a kill: the automatic camera is with the two of it (unless it
/// is to stay with somebody).
function showKill({ killer, victim }) {
  if (!game.auto || game.keep != null) return;
  fought({ attacker: killer, victim });
  const there = game.snaps.length ? game.snaps[game.snaps.length - 1].players : new Map();
  const who = [killer, victim].find((id) => there.get(id)?.alive);
  if (who != null) director().force(who);
}

/// Two of them at it, so long ago (ms): for the camera, and for the card,
/// which shows the other side's health.
function fought({ attacker, victim }, ago = 0) {
  if (!victim) return;
  if (game.director) game.director.note('hit', attacker, victim);
  if (attacker === victim) return;
  const t = matchNow() - ago;
  foes.set(attacker, { id: victim, t });
  foes.set(victim, { id: attacker, t });
}

/// The keys of a replay (and the buttons under it).
function wind(what, n = 1) {
  const p = game.replay;
  if (!p) return;
  // (Wound on fast there is nothing but noise.)
  setTimeout(() => (sound.quiet = !!game.replay && game.replay.speed > 2));
  if (what === 'toggle') p.toggle();
  else if (what === 'back') p.seek(p.at - 5000 * n);
  else if (what === 'on') p.seek(p.at + 5000 * n);
  else if (what === 'kill-') p.kill(-n);
  else if (what === 'kill+') p.kill(n);
  else if (what === 'step-') p.step(-n);
  else if (what === 'step+') p.step(n);
  else if (what === 'slower') p.faster(-n);
  else if (what === 'faster') p.faster(n);
  else if (what === 'start') p.seek(0);
  else if (what === 'end') p.seek(p.length);
}

/// :replay — a file to play; :replay 3:20, to that time in the one that is on.
function replayCommand(arg) {
  if (!arg) return pickReplay();
  const at = parseTime(arg);
  if (at == null) return balloon(`E475: Invalid argument: ${arg}`, ':replay 3:20 のように、分:秒で', 'err');
  if (!game.replay) return balloon('E: リプレイを見ている間だけ使えます', ':replay だけなら、ファイルを選びます', 'err');
  return game.replay.seek(at);
}

/// Back to the title.
function leave() {
  endMatch();
  showTitle();
}

async function ensureRenderer() {
  if (renderer) return;
  const { Renderer } = await import('./render.js');
  renderer ||= new Renderer($('view'), settings);
}

async function onWelcome(m) {
  game.myId = m.id;
  game.map = m.map;
  game.world = new World(m.map);
  sound.setWorld(game.world);
  game.specs = m.specs;
  game.range = !!m.range;
  game.respawnMode = m.respawn !== false;
  game.botSkill = m.bot_skill || 3;
  game.shared = m.shared || [];
  const conn = game.conn;
  try {
    await ensureRenderer();
  } catch (e) {
    if (game.conn !== conn) return;
    leave();
    showMsg('エラー', ['3D 表示 (WebGL) を開始できません', String(e.message || e)], true);
    return;
  }
  if (game.conn !== conn) return;
  // Whatever was open (the form it was started from, a message, a command
  // half typed) goes: the keys are the match's now.
  shutWindows();
  document.body.dataset.scene = 'game';
  show('hud');
  if (takeShared()) sayShared(false);
  if (!game.practice && !game.replay && !atHome()) awaySkin(conn);
  applyWorld();
  renderer.buildMap(m.map);
  applyTextures();
  renderer.setPickups(lastPickups);
  vim.setMode('normal');
  // (The first snapshot may have seen to it while the renderer loaded.)
  if (m.spectator && !game.watching) startWatching(null);
  if (game.replay) balloon('リプレイ', touch.active ? '下の帯で、止める・戻す・進める' : 'Space で止める · [ ] で 5 秒戻る・進む · 視点は観戦と同じ (a n o O) · :q で終わる');
  else if (game.range) balloon('射撃訓練場', 'うしろの台で y: 銃を持ち替え · 的は 10〜400 m · 弾は減りません · :q で終了');
  else
    balloon(
      game.practice ? (game.offlineName || offlineName({})).long : `${serverInfo ? serverInfo.name : 'サーバー'} に${m.spectator ? '観戦で' : ''}参加しました`,
      `${Math.round(m.time_limit / 60)} 分 · ${m.respawn === false ? '復活なし (最後の 1 人が勝ち)' : m.frag_limit > 1e6 ? 'キル数の上限なし' : `${m.frag_limit} キル先取`} · bot の強さ ${m.bot_skill || 3}${m.ring ? ' · リングあり' : ''} · :help で操作説明`,
    );
  if (m.version !== VERSION && !game.replay) balloon('バージョンが違います', `サーバー v${m.version} / このページ v${VERSION}`, 'err');
}

function onMessage(m) {
  switch (m.t) {
    case 'welcome':
      onWelcome(m);
      break;
    case 'error':
      // (Practice; for a server see connect.)
      leave();
      showMsg('始められません', [m.text], true);
      break;
    case 'snap':
      onSnap(m);
      break;
    case 'roster':
      game.roster = new Map(m.players.map((p) => [p.id, p]));
      for (const id of [...(renderer ? renderer.players.keys() : [])]) if (!game.roster.has(id)) renderer.removePlayer(id);
      if (game.keep != null && (game.roster.get(game.keep)?.spectator ?? true)) game.keep = null;
      break;
    case 'pickups':
      lastPickups = m.list;
      if (renderer) renderer.setPickups(m.list);
      break;
    case 'shot': {
      const mine = m.id === game.myId;
      // Through someone's eyes, their shots look and sound like your own.
      const eyes = m.id === eyesId();
      if (!mine) game.shots.push({ x: m.from.x, z: m.from.z, id: m.id, t: matchNow() });
      muzzleAt.set(m.id, matchNow());
      if (game.director) game.director.note('shot', m.id);
      if (renderer) renderer.tracer(m.from, m.to, eyes, m.vel, game.specs && game.specs.gravity);
      sound.shot(m.gun, eyes ? null : m.from);
      if (eyes) {
        if (renderer) renderer.muzzle();
        if (settings.get('bob')) game.kick = 0.06;
      }
      break;
    }
    case 'shell': {
      const mine = m.id === game.myId;
      const eyes = m.id === eyesId();
      if (!mine) game.shots.push({ x: m.from.x, z: m.from.z, id: m.id, t: matchNow() });
      if (game.director) game.director.note('shot', m.id);
      if (renderer) renderer.shell(m.from, m.to, m.vel, game.specs && game.specs.gravity);
      sound.cannon(eyes ? null : m.from);
      if (eyes && settings.get('bob')) game.kick = 0.12;
      break;
    }
    case 'hit':
      fought(m);
      if (m.victim !== m.attacker) pipMark(m.attacker, m.head ? 'head' : 'hit');
      pipMark(m.victim, 'hurt');
      if ((m.attacker === eyesId() || pips.has(m.attacker)) && m.victim !== m.attacker) {
        if (m.attacker === eyesId()) {
          hitMark(m.head ? 'head' : 'hit');
          sound.hit(m.head);
        }
        const snap = game.snaps[game.snaps.length - 1];
        const v = snap && snap.players.get(m.victim);
        if (v && renderer && settings.get('dmgnum')) renderer.damageNumber({ x: v.x, y: v.y + (m.head ? 2.0 : 1.4), z: v.z }, m.dmg, m.head, m.victim);
      }
      if (game.watching && m.victim === eyesId()) {
        // The one you watch through was hit: the arc toward the shooter (or
        // back into the ring).
        damageArc(m.from);
        if (m.attacker === m.victim) sound.ringTick();
        else sound.hurt();
      }
      if (m.victim === game.myId && !game.watching) {
        damageArc(m.from);
        // Outside the ring (you "hit" yourself): a tick, and the arc points
        // back to the middle of the circle.
        // error2 from its file; without one, the synthesized sounds.
        if (sound.damage()) {
          // Played.
        } else if (m.attacker === m.victim && ringOutside() > 0) sound.ringTick();
        else sound.hurt();
      }
      break;
    case 'kill': {
      const ring = m.cause === 'ring';
      const how = m.cause === 'grenade' ? 'グレネード' : m.cause === 'tank' ? '戦車' : ring ? 'リングの外' : gunName(m.cause && m.cause.gun);
      const self = m.killer === m.victim;
      const dist = !self && m.dist ? ` · ${m.dist >= 10 ? Math.round(m.dist) : m.dist.toFixed(1)} m` : '';
      const mine = m.killer === game.myId && !self;
      const detail = `${how}${m.head ? ' · ヘッドショット' : ''}${dist}`;
      const [head, body] = word('kill', { killer: nameOf(m.killer), victim: nameOf(m.victim), mine, self: self && !ring, ring, how: detail }) || [
        ring ? `${nameOf(m.victim)} はリングの外で倒れました` : self ? `${nameOf(m.victim)} は自爆しました` : mine ? `キル: ${nameOf(m.victim)}` : `${nameOf(m.killer)} ▶ ${nameOf(m.victim)}`,
        detail,
      ];
      balloon(head, body, `kill${mine ? ' mine' : ''}`);
      if (mine) game.streak += 1;
      if (!self && m.killer === eyesId()) hitMark('kill');
      if (!self) pipMark(m.killer, 'kill');
      if (m.victim === game.myId && !game.watching) {
        game.alive = false;
        sound.event('error');
        showBsod(self ? null : nameOf(m.killer), detail, m.cause);
        leaveViews();
        // Nothing held goes on while dead or into the next life, and nothing
        // half typed (3d) waits there.
        releaseInputs();
        vim.clear();
        if (!game.respawnMode) {
          // Out of the round: after the stop screen, watch through the
          // killer's eyes (or a free camera with :set nokillcam).
          game.bsodPending = true;
          const killer = self ? null : m.killer;
          const conn = game.conn;
          setTimeout(() => {
            if (game.conn !== conn) return;
            game.bsodPending = false;
            if (game.alive) return;
            hideDeath();
            startWatching(settings.get('killcam') ? killer : 'free');
          }, 1600);
        }
      }
      if (game.director) game.director.note('kill', m.killer, m.victim);
      // Whom we watched fell: after a moment, on to the one who got them.
      if (game.watching && m.victim === game.follow) game.fell = { id: m.victim, at: matchNow(), by: m.killer };
      break;
    }
    case 'explode':
      if (renderer) renderer.explosion(m.pos);
      sound.explosion(m.pos);
      break;
    case 'shared':
      game.shared = m.set || [];
      // (Before the match is on the screen, onWelcome sees to it.)
      if (document.body.dataset.scene === 'game' && takeShared()) sayShared(true);
      break;
    case 'chat':
      chatLine(`<b>${esc(m.name)}</b>: ${esc(m.text)}`);
      sound.click();
      break;
    case 'sys':
      chatLine(esc(m.text), 'sys');
      break;
    case 'item':
      balloon(m.text);
      sound.ding();
      break;
    case 'respawn':
      game.pos = { x: m.pos.x, y: m.pos.y, z: m.pos.z };
      game.vel = { x: 0, z: 0 };
      game.yaw = m.yaw;
      game.pitch = 0;
      game.alive = true;
      game.timed = null;
      game.turnLeft = 0;
      game.myTank = null;
      game.tankView = null;
      game.streak = 0;
      hideDeath();
      if (game.watching) stopWatching();
      resetControls();
      sound.event('startup');
      break;
    case 'match_end':
      // A host's admin starts the next match: back to waiting, not "next match".
      game.toLobby = !!m.to_lobby;
      // The match is over now, not at the next snapshot: the death screen
      // must not come back over the results in between.
      game.intermission = m.next_in;
      // (Those who go now were in it.)
      game.ranked = m.ranking.length;
      game.most = Math.max(0, ...m.ranking.map((r) => r.kills));
      // An open map or inventory would lie under the results.
      leaveViews();
      resetControls();
      showResult(m);
      sound.event('shutdown');
      break;
    case 'match_start':
      show('resultwin', false);
      showLobby(false);
      resetControls();
      if (m.respawn !== undefined) game.respawnMode = m.respawn !== false;
      if (m.bot_skill) game.botSkill = m.bot_skill;
      balloon(
        '試合が始まりました',
        m.time_limit
          ? `${Math.round(m.time_limit / 60)} 分 · ${m.respawn === false ? '復活なし (最後の 1 人が勝ち)' : m.frag_limit > 1e6 ? 'キル数の上限なし' : `${m.frag_limit} キル先取`}${m.ring ? ' · リングあり' : ''}`
          : '',
      );
      break;
    case 'pong': {
      const t = game.pings.get(m.id);
      if (t) {
        game.ping = performance.now() - t;
        game.pings.delete(m.id);
        netStats.rtts.push(game.ping);
        if (netStats.rtts.length > 30) netStats.rtts.shift();
      }
      break;
    }
    default:
      break;
  }
}

let hitTimer = null;
/// How long each mark stays (ms).
const MARK_MS = { hit: 160, head: 160, kill: 500, hurt: 350 };
/// The mark in the middle of the view: a hit ('hit'), one on the head
/// ('head') or a kill ('kill', which the next hits do not take away).
function hitMark(kind) {
  const el = $('hitmarker');
  if (kind !== 'kill' && el.className === 'mark kill') return;
  el.className = `mark ${kind}`;
  clearTimeout(hitTimer);
  hitTimer = setTimeout(() => show('hitmarker', false), MARK_MS[kind]);
}

/// Whose eyes the screen shows: yours while playing, the followed
/// player's while watching through them (not the automatic, free or sky
/// camera). null: nobody's.
function eyesId() {
  if (!game.watching) return game.myId;
  if (game.auto || game.free || game.sky) return null;
  return game.follow;
}

/// When each player last fired (the muzzle flash in the wipe).
const muzzleAt = new Map();

/// id -> {id, t}: whom each player last traded hits with, and when.
const foes = new Map();

/// The one the watched player is fighting: the automatic camera's rival,
/// or whom they traded hits with in the last 8 seconds (alive).
function opponentOf(id, view) {
  const d = game.director;
  if (game.auto && d && d.subject === id && d.rival != null && d.rival !== id && view.get(d.rival)?.alive) return d.rival;
  const f = foes.get(id);
  if (f && matchNow() - f.t < 8000 && view.get(f.id)?.alive) return f.id;
  return null;
}

// ---------------------------------------------------------------- HUD layout
//
// The boxes along the top each have a place; on a narrow screen they would
// land on one another. They are laid out in this order, so the compass and
// the key line stay at the top and the card of whom you watch goes below:
// the bars in the middle first step to the left of the box in the corner
// (narrowing if they must), and anything that would still overlap a box
// already placed goes down below it. The read-out of the connection (:set
// netstat) comes last and lies in front of what it cannot get clear of.
// (A theme's own read-outs, `th-…`, are placed by themes.css: the others
// go around them.)
const TOP_HUD = ['th-tl', 'th-tr', 'rank', 'compass', 'hull', 'watchbar', 'lobbywin', 'followcard', 'fps', 'netstat'];
/// In the corner: the bars in the middle step aside for these.
const HUD_CORNER = new Set(['rank', 'th-tr']);
/// Centred bars that step aside rather than go down (the key line goes
/// down: it is wide, and a narrower one wraps into more lines).
const HUD_SIDESTEP = new Set(['compass']);
const BARS = ['taskbar', 'start', 'tray'];
let hudLaidAt = 0;
/// Where they are (as laid out last), and where the notices come.
let hudAt = [];
/// Where the read-out of the connection is, and since when it could be
/// higher: what is above it comes and goes, and it does not hop with that.
const netstatAt = { top: 0, free: 0 };
const NETSTAT_STAYS = 3000;

/// The radar is at the top left on a touch screen: room for a bar beside it,
/// from `top` down, `w` wide or as wide as what is on the right leaves (120
/// px at least). { left, width, top }, or null.
function besideRadar(radar, top, w, h, others, right) {
  while (top < radar.bottom) {
    const near = others.filter((p) => p.right > radar.right && p.top < top + h + 4 && p.bottom > top - 4);
    const room = Math.min(right, ...near.map((p) => p.left - 8)) - radar.right - 8;
    if (room >= 120) return { left: radar.right + 8, width: Math.min(w, Math.floor(room)), top };
    if (!near.length) return null;
    top = Math.min(...near.map((p) => p.bottom)) + 6;
  }
  return null;
}

function layoutHud(force = false) {
  const now = performance.now();
  if (!force && now - hudLaidAt < 150) return;
  hudLaidAt = now;
  const placed = [];
  const left = frameInsets().left + 12;
  const hits = (r, top, p) => r.left < p.right + 4 && r.right > p.left - 4 && top < p.bottom + 4 && top + r.height > p.top - 4;
  const touching = document.body.classList.contains('touch');
  const radar = touching && !$('radar').classList.contains('hidden') ? $('radar').getBoundingClientRect() : null;
  const frame = frameInsets();
  const middle = (frame.top + pageHeight() - frame.bottom) / 2;
  // (The task bar, or what stands in for it, is up there in some themes.)
  const bars = BARS.map((id) => $(id).getBoundingClientRect()).filter((p) => p.width && p.height && p.bottom < middle);
  for (const id of TOP_HUD) {
    const el = $(id);
    if (!el) continue;
    el.style.top = '';
    if (HUD_SIDESTEP.has(id)) {
      el.style.left = '';
      el.style.width = '';
    }
    if (el.classList.contains('hidden') || !el.offsetParent) continue;
    let r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const box = el.offsetParent.getBoundingClientRect();
    if (HUD_SIDESTEP.has(id)) {
      const corner = placed.find((p) => p.corner && hits(r, r.top, p));
      if (corner) {
        // Room from the left edge to the corner box.
        const room = corner.left - 8 - (box.left + left);
        if (room >= Math.min(r.width, 150)) {
          const w = Math.min(r.width, room);
          if (w < r.width) el.style.width = `${Math.floor(w)}px`;
          const centre = Math.min(box.left + box.width / 2, corner.left - 8 - w / 2);
          el.style.left = `${Math.round(centre - box.left)}px`;
          r = el.getBoundingClientRect();
          // Never past the left edge (if it cannot narrow that far, it
          // goes down below the corner instead).
          if (r.left < box.left + left) {
            el.style.left = `${Math.round(left + r.width / 2)}px`;
            r = el.getBoundingClientRect();
          }
        }
      }
    }
    let top = r.top;
    const around = id === 'netstat' ? [...placed, ...bars, radar].filter(Boolean) : HUD_CORNER.has(id) || HUD_SIDESTEP.has(id) ? placed : [...placed, ...bars];
    for (let i = 0; i < around.length; i++) {
      const hit = around.find((p) => hits(r, top, p));
      if (!hit) break;
      top = hit.bottom + 6;
    }
    if (id === 'netstat') {
      if (top >= netstatAt.top || now - netstatAt.free > NETSTAT_STAYS) netstatAt.top = top;
      if (top >= netstatAt.top) netstatAt.free = now;
      // Never over the middle of the view, where one aims.
      top = Math.max(r.top, Math.min(netstatAt.top, middle - 24 - r.height));
    }
    if (radar && HUD_SIDESTEP.has(id) && hits(r, top, radar)) {
      const keys = [...document.querySelectorAll('#touchpad button')].map((b) => b.getBoundingClientRect()).filter((q) => q.width);
      const to = besideRadar(radar, top, r.width, r.height, [...placed, ...keys], box.right - 12);
      if (to) {
        el.style.width = `${to.width}px`;
        el.style.left = `${Math.round(to.left + to.width / 2 - box.left)}px`;
        r = el.getBoundingClientRect();
      }
      top = to ? to.top : radar.bottom + 6;
    }
    if (top !== r.top) el.style.top = `${Math.round(top - box.top)}px`;
    placed.push({ id, left: r.left, right: r.right, top, bottom: top + r.height, corner: HUD_CORNER.has(id) });
  }
  // Notices (kills, items) on a touch screen: clear of the boxes along the
  // top, of the keys and of the middle of the view, over it or under it,
  // where there is more room (older ones go first when it is tight).
  const bal = $('balloons');
  if (bal) {
    for (const k of ['top', 'bottom', 'maxHeight']) bal.style[k] = '';
    if (touching) {
      const r = bal.getBoundingClientRect();
      const beside = (q) => q.width !== 0 && q.right > r.right - 340 && q.left < r.right;
      const keys = [...document.querySelectorAll('#touchpad button')].map((b) => b.getBoundingClientRect()).filter(beside);
      const ceil = placed.filter(beside).reduce((m, p) => Math.max(m, p.bottom), 0) + 8;
      const floor = keys.length ? Math.min(...keys.map((k) => k.top)) - 8 : r.bottom;
      const over = middle - 40 - ceil;
      const under = floor - middle - 40;
      bal.style.bottom = over > under ? 'auto' : `${Math.round(pageHeight() - floor)}px`;
      if (over > under) bal.style.top = `${Math.round(ceil)}px`;
      bal.style.maxHeight = `${Math.max(0, Math.round(Math.max(over, under)))}px`;
      wholeBalloons();
      // A bar (a reload, a medkit) is over there too: when one of them would
      // lie on it, only as many as there is room for under it.
      const el = $('progress');
      el.style.left = el.style.top = '';
      let bar = el.getBoundingClientRect();
      // (Itself, beside the card of whom one watches, or under it.)
      const card = placed.find((p) => p.id === 'followcard');
      if (bar.width && card && hits(bar, bar.top, card)) {
        if (card.right + 8 + bar.width < window.innerWidth / 2 + 60) el.style.left = `${Math.round(card.right + 8)}px`;
        else el.style.top = `${Math.round(card.bottom + 6)}px`;
        bar = el.getBoundingClientRect();
      }
      const boxes = getComputedStyle(bal).borderTopStyle === 'none' ? [...bal.children] : [bal];
      if (bar.width && over <= under && boxes.some((b) => hits(bar, bar.top, b.getBoundingClientRect()))) {
        bal.style.maxHeight = `${Math.max(0, Math.round(floor - bar.bottom - 6))}px`;
      }
    }
    wholeBalloons();
    // (Room for four of them, there or not: the small view keeps clear.)
    const r = bal.getBoundingClientRect();
    const tall = Math.min(250, touching ? parseFloat(bal.style.maxHeight) : Infinity);
    const down = bal.style.bottom === 'auto';
    noticesAt = { left: r.right - Math.max(200, r.width), right: r.right, top: down ? r.top : r.bottom - tall, bottom: down ? r.top + tall : r.bottom };
  }
  if (force || placed.some((p, i) => !hudAt[i] || hudAt[i].id !== p.id || Math.abs(hudAt[i].bottom - p.bottom) > 2 || Math.abs(hudAt[i].left - p.left) > 8)) boxes.at = -Infinity;
  hudAt = placed;
  // The chat log grows up from the bottom: it stops short of the boxes
  // above it (older lines go first, and whole ones).
  const log = $('chatlog');
  if (log) {
    log.style.maxHeight = '';
    const r = log.getBoundingClientRect();
    const above = placed.filter((p) => p.left < r.right && p.right > r.left).reduce((m, p) => Math.max(m, p.bottom), 0);
    if (above && r.top < above + 6) {
      const lines = [...log.children].map((e) => e.getBoundingClientRect().top).filter((top) => top >= above + 6);
      log.style.maxHeight = `${lines.length ? Math.ceil(r.bottom - Math.min(...lines)) : 0}px`;
    }
  }
}
/// What the small view keeps clear of: the boxes along the top, the minimap,
/// the keys, and the notices.
let noticesAt = null;
let boxes = { at: -Infinity, list: [] };
function hudBoxes() {
  const now = performance.now();
  if (now - boxes.at < 150) return boxes.list;
  const els = [$('radar'), ...BARS.map($), $('ringwarn-text'), ...document.querySelectorAll('#touchpad button, #themehud > *')];
  const more = els.filter((e) => e && e.offsetParent).map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
  if (noticesAt) more.push(noticesAt);
  // (The card grows by the other side's health when a fight begins.)
  const grown = (p) => (p.id === 'followcard' && !document.querySelector('#followcard .foe') ? { ...p, bottom: p.bottom + 44 } : p);
  boxes = { at: now, list: [...hudAt.map(grown), ...more] };
  return boxes.list;
}

window.addEventListener('resize', () => {
  netstatAt.top = 0;
  layoutHud(true);
});
// A box that grows (the card, when a fight begins) moves the others in the
// same frame: they never lie on one another. (Not those layoutHud itself
// makes narrower.)
const hudSizes = new ResizeObserver(() => {
  if (game.map) layoutHud(true);
});
for (const id of TOP_HUD) if ($(id) && !HUD_SIDESTEP.has(id)) hudSizes.observe($(id));

/// A fresh start (a respawn, a new match): nothing carries over from the
/// life before — not VIEW (aiming), not an open inventory or map, no key
/// still held and not sneaking (the touch pad's Shift is a toggle).
function resetControls() {
  if (!game.watching) leaveViews();
  game.ads = false;
  game.zoom = 0;
  game.turnLeft = 0;
  releaseInputs();
  syncMode();
}

/// Out of VIEW, the inventory and the map, and no way back into them from a
/// command being typed or a message being read.
function leaveViews() {
  const rest = game.watching ? 'spectate' : 'normal';
  const out = (mode) => (['view', 'inventory', 'map'].includes(mode) ? rest : mode);
  vim.setMode(out(vim.mode));
  cmdReturn = out(cmdReturn);
  msgReturn = out(msgReturn);
}

/// Let go of everything held: walking, looking, firing, sneaking, on the
/// keyboard and on the touch pad. Killed, respawned, or the page left: a
/// key that was down then must be pressed again (on a phone its "up" may
/// never come, and the Shift toggle would keep sneaking into the next life).
function releaseInputs() {
  vim.releaseAll();
  touch.releaseAll();
  touch.releaseShift();
  game.shiftDown = false;
  if (vim.mode !== 'view') game.sneak = false;
  game.held = { fwd: false, back: false, left: false, right: false, up: false, down: false, tiltUp: false, tiltDown: false };
  game.fire = false;
  game.timed = null;
  aim.clear();
}

/// Keep the key mode in step with what is on screen: watching is always
/// SPECTATE (never NORMAL or VIEW, whatever window was open when it began),
/// and playing is never SPECTATE.
function syncMode() {
  if (!game.conn || !game.map) return;
  const m = vim.mode;
  if (game.watching) {
    if (m === 'normal' || m === 'view' || m === 'inventory') vim.setMode('spectate');
  } else if (m === 'spectate') vim.setMode('normal');
}

// ---------------------------------------------------------------- death screen

/// The stop screen shown when you are killed. It "reboots" (boot screen)
/// for the last BOOT_TIME seconds before the respawn (death.js).
let bsodState = { killer: null, how: '' };

function bsodCode(name) {
  // Four hex words from the killer's name, for the "technical information".
  const bytes = [...new TextEncoder().encode(name || 'SELF')].slice(0, 4);
  while (bytes.length < 4) bytes.push(0);
  return bytes.map((b) => `0x${b.toString(16).toUpperCase().padStart(8, '0')}`).join(', ');
}

function showBsod(killer, how, cause = null) {
  bsodState = { killer, how, cause, at: performance.now() };
  renderBsod(null);
  show('boot', false);
  show('bsod');
  document.body.classList.add('dead');
}

/// What a theme's wording gets to know about it.
function deathFacts(left) {
  const { killer, how, cause } = bsodState;
  const r = game.roster.get(game.myId);
  return { name: r ? r.name : settings.get('name') || 'you', killer, ring: cause === 'ring', how, count: left == null ? null : Math.max(0, Math.ceil(left - BOOT_TIME)), kills: r ? r.kills : 0 };
}

function renderBsod(left) {
  const { killer, how, cause } = bsodState;
  const lines = word('death', deathFacts(left));
  if (lines) paintLines($('bsod-text'), lines);
  else renderStopScreen(killer, how, cause, left);
}

/// The usual one: a blue stop screen.
function renderStopScreen(killer, how, cause, left) {
  const ring = cause === 'ring';
  const id = (killer ? `KILLED_BY_${killer}` : ring ? 'OUT_OF_RING' : 'SELF_DESTRUCT').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const count = left == null ? '' : ` ${Math.max(0, Math.ceil(left - BOOT_TIME))}`;
  const lines = [
    '<span class="hl"> vim-fps </span>',
    '',
    'プレイヤーが倒されたため、問題が起きないようにシステムを停止しました。',
    '',
    esc(id),
    '',
    killer ? `倒した相手: ${esc(killer)}` : ring ? '原因: リングの外にいた' : cause === 'tank' ? '原因: 自分の砲撃' : '原因: 自分のグレネード',
    `詳細: ${esc(how)}`,
    '',
    ring ? 'このエラーが続く場合は、マップ (m) で円を確かめ、早めに中へ入ってください。' : 'このエラーが続く場合は、遮蔽物に隠れるか、先に撃ってください。',
    '',
    `自動的に再起動します…${count}`,
    '',
    '技術情報:',
    '',
    `*** STOP: 0x000000DE (${bsodCode(killer)})`,
    '***  E492: Not an editor command: alive',
  ];
  const el = $('bsod-text');
  delete el.dataset.by;
  el.innerHTML = lines.join('\n');
}

/// The boot screen before the respawn: the theme's lines, or the usual one.
function renderBoot() {
  const lines = word('boot', deathFacts(0)) || [['', '再起動しています…']];
  paintLines($('boot-text'), lines);
}

function updateDeath(serverLeft) {
  // Until the first snapshot after the kill arrives, the last one still says
  // "alive, 0 s": count from the moment of death instead. Once the match is
  // over the results come first: no stop or boot screen over them (the
  // respawn waits for the next match).
  const booting = !$('boot').classList.contains('hidden');
  const { screen, left } = deathScreen({
    alive: game.alive,
    respawnMode: game.respawnMode,
    intermission: game.intermission,
    serverLeft,
    since: (performance.now() - (bsodState.at || 0)) / 1000,
    total: (game.specs && game.specs.respawn) || 3,
    booting,
  });
  if (screen == null) {
    if (booting || !$('bsod').classList.contains('hidden')) hideDeath();
  } else if (screen === 'bsod') {
    renderBsod(left);
  } else if (!booting) {
    renderBoot();
    show('bsod', false);
    show('boot');
  }
}

/// The usual stop screen covers the view. Where a theme leaves it in sight
/// (greyed, behind a dialog) the view stands still, as it was when you
/// fell: nobody gets to see more than others do.
function viewStands() {
  return theme.name !== DEFAULT_THEME && document.body.classList.contains('dead') && !renderer.stale;
}

function hideDeath() {
  show('bsod', false);
  show('boot', false);
  document.body.classList.remove('dead');
}

function damageArc(from) {
  const dx = from.x - game.pos.x;
  const dz = from.z - game.pos.z;
  // Angle of the attacker relative to where you look (0 = ahead).
  const ang = wrapAngle(Math.atan2(-dx, -dz) - game.yaw);
  const arc = document.createElement('div');
  arc.className = 'arc';
  arc.style.transform = `rotate(${-ang}rad)`;
  $('dmgdir').appendChild(arc);
  setTimeout(() => arc.remove(), 700);
}

function showResult(m) {
  const t = $('result-table');
  t.innerHTML = '<thead><tr><th>#</th><th>名前</th><th>キル</th><th>デス</th></tr></thead>';
  const body = document.createElement('tbody');
  const at = places(m.ranking, game.respawnMode);
  m.ranking.forEach((r, i) => {
    const tr = document.createElement('tr');
    if (r.id === game.myId) tr.className = 'me';
    tr.innerHTML = `<td>${at[i].place}</td><td>${esc(r.name)}${r.bot ? ' (bot)' : r.ai ? ' (AI)' : ''}</td><td>${r.kills}</td><td>${r.deaths}</td>`;
    body.appendChild(tr);
  });
  t.appendChild(body);
  const i = m.ranking.findIndex((r) => r.id === game.myId);
  const mine = m.ranking[i];
  // (Level at the top without a kill between them, nobody has won.)
  const won = !!mine && at[i].place === 1 && !(at[i].shared && !mine.kills);
  const banner = mine ? word('result', { name: mine.name, rank: at[i].place, tied: at[i].shared, total: m.ranking.length, kills: mine.kills, deaths: mine.deaths, won }) : null;
  if (banner) paintLines($('result-banner'), banner);
  show('result-banner', !!banner);
  show('resultwin');
  hideDeath();
  // A long ranking scrolls: start where you are in it.
  const box = $('result-scroll');
  box.scrollTop = 0;
  const me = t.querySelector('tr.me');
  const row = resultRow();
  if (me && me.offsetTop + row > box.clientHeight) box.scrollTop = Math.round((me.offsetTop - box.clientHeight / 2) / row) * row;
  const more = box.scrollHeight > box.clientHeight + 1;
  setText($('result-hint'), touch.active ? '上下にスワイプか j / k でスクロール' : 'j / k でスクロール (1 行ずつ) · Ctrl-d / Ctrl-u 半ページ · gg / G 先頭 / 末尾');
  show('result-hint', more);
}

/// The result table is up and longer than its box.
function resultScrolls() {
  if ($('resultwin').classList.contains('hidden')) return false;
  const box = $('result-scroll');
  return box.scrollHeight > box.clientHeight + 1;
}

/// Height of one row of the result table (px).
function resultRow() {
  const tr = $('result-table').querySelector('tbody tr');
  return (tr && tr.getBoundingClientRect().height) || 26;
}

let resultG = 0;
/// Scrolling the result table with the keys (a long ranking does not fit):
/// j / k a row, Ctrl-d / Ctrl-u half the box, Ctrl-f / Ctrl-b all of it,
/// gg / G the top and the bottom. Only while it is up and scrolls.
function resultScroll(ev) {
  if (ev.type !== 'down' || $('resultwin').classList.contains('hidden')) return false;
  if (!['normal', 'view', 'spectate'].includes(vim.mode)) return false;
  const box = $('result-scroll');
  if (box.scrollHeight <= box.clientHeight + 1) return false;
  const row = resultRow();
  const rows = Math.max(1, Math.floor(box.clientHeight / row) - 1);
  const at = Math.round(box.scrollTop / row);
  const k = plainKey(ev);
  if (resultG && k !== 'g') {
    // Not gg after all: the g goes where it would have.
    resultG = 0;
    vim.key({ type: 'down', key: 'g', code: 'KeyG', shift: false, ctrl: false, repeat: false });
    vim.key({ type: 'up', key: 'g', code: 'KeyG', shift: false, ctrl: false });
  }
  let to = null;
  if (!ev.ctrl && (k === 'j' || k === 'ArrowDown')) to = at + 1;
  else if (!ev.ctrl && (k === 'k' || k === 'ArrowUp')) to = at - 1;
  else if (ev.ctrl && k === 'd') to = at + Math.ceil(rows / 2);
  else if (ev.ctrl && k === 'u') to = at - Math.ceil(rows / 2);
  else if (ev.ctrl && k === 'f') to = at + rows;
  else if (ev.ctrl && k === 'b') to = at - rows;
  else if (!ev.ctrl && k === 'G') to = 1e6;
  else if (!ev.ctrl && k === 'g') {
    const now = performance.now();
    if (now - resultG < 600) {
      resultG = 0;
      to = 0;
    } else {
      resultG = now;
      return true;
    }
  }
  if (to == null) return false;
  box.scrollTop = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, to * row));
  return true;
}

/// The clock in the task bar.
function clockText() {
  if (game.replay && game.intermission != null) return fmtTime(0);
  if (game.lobby) return game.countdown != null ? `開始 ${Math.ceil(game.countdown)}` : '待機中';
  if (game.intermission != null) return `${game.toLobby ? '待機へ' : '次'} ${fmtTime(game.intermission)}`;
  return fmtTime(game.left);
}

/// Under the result table: what follows it.
/// Why the match of a replay ended with time left on the clock.
function whyOver() {
  const { frag_limit: most, respawn } = game.replay.replay.header.welcome;
  if (!(game.left > 1)) return '';
  if (respawn === false) return `決着がついて終了 (残り ${fmtTime(game.left)}) · `;
  return game.most >= most ? `${most} キル先取で終了 (残り ${fmtTime(game.left)}) · ` : '';
}

function resultNext() {
  if (game.replay) return `${whyOver()}リプレイはここまでです · ${touch.active ? '▶' : 'Space'} で最初から · :q で終わる`;
  const n = Math.ceil(game.intermission);
  return game.toLobby ? `${n} 秒後に待機画面へ戻ります (次の試合は管理者が開始します)` : `${n} 秒後に次の試合`;
}

// ---------------------------------------------------------------- waiting room

/// Into the waiting room: nobody is on the field, so the view starts high
/// over the middle of the map (the watching keys move it).
function enterLobby() {
  show('resultwin', false);
  hideDeath();
  if (!game.watching) startWatching(null);
  game.auto = false;
  game.pos = { x: 0, y: 0, z: 0 };
  startSky();
  showLobby(true);
}

function showLobby(on) {
  show('lobbywin', on);
  if (!on) lobbyKey = '';
}

let lobbyKey = '';
function renderLobby() {
  const rows = [...game.roster.values()];
  const playing = rows.filter((r) => !r.spectator);
  const watching = rows.filter((r) => r.spectator && !r.bot);
  const humans = playing.filter((r) => !r.bot).length;
  const bots = playing.length - humans;
  const cd = game.countdown;
  const key = JSON.stringify([cd, rows.map((r) => [r.id, r.name, r.spectator, r.bot]), game.myId]);
  if (key === lobbyKey) return;
  lobbyKey = key;
  const me = game.roster.get(game.myId);
  setText($('lobby-title'), cd != null ? 'まもなく試合開始' : `待機中 — ${serverInfo ? serverInfo.name : 'サーバー'}`);
  setText(
    $('lobby-status'),
    cd != null
      ? me && me.spectator
        ? '観戦で見ます (:play で試合に参加)'
        : '試合が始まります。準備してください'
      : `管理者が試合を開始するまでお待ちください · ${humans} 人${bots ? ` + bot ${bots}` : ''}${watching.length ? ` · 観戦 ${watching.length}` : ''}`,
  );
  const count = $('lobby-count');
  show('lobby-count', cd != null);
  if (cd != null) count.textContent = String(Math.max(0, Math.ceil(cd)));
  const ul = $('lobby-list');
  ul.innerHTML = '';
  for (const r of [...playing.filter((r) => !r.bot), ...playing.filter((r) => r.bot), ...watching]) {
    const li = document.createElement('li');
    li.className = r.id === game.myId ? 'me' : r.bot ? 'bot' : r.spectator ? 'watch' : '';
    li.textContent = `${r.name}${r.bot ? ' (bot)' : r.ai ? ' (AI)' : ''}${r.spectator ? ' (観戦)' : ''}`;
    ul.appendChild(li);
  }
}

function onSnap(m) {
  if (m.watching && !game.watching && !game.bsodPending) startWatching(null);
  if (!m.watching && game.watching && m.me) stopWatching();
  const wasLobby = game.lobby;
  game.lobby = !!m.lobby;
  game.toLobby = !!m.to_lobby;
  game.countdown = m.countdown ?? null;
  if (game.lobby && !wasLobby) enterLobby();
  else if (!game.lobby && wasLobby) showLobby(false);
  if (game.lobby) renderLobby();
  game.me = m.me;
  game.left = m.left;
  game.intermission = m.intermission;
  game.grenades = m.grenades;
  const now = matchNow();
  const players = new Map(m.players.map((p) => [p.id, p]));
  const tanks = new Map((m.tanks || []).map((t) => [t.id, t]));
  // Engines: a rumble for every couple of metres a tank rolls.
  for (const t of tanks.values()) {
    const was = game.tanks.find((o) => o.id === t.id);
    const acc = (tankSteps.get(t.id) || 0) + (was ? Math.hypot(t.x - was.x, t.z - was.z) : 0);
    if (acc > 2.2) {
      sound.rumble(t.driver === game.myId && !game.watching ? null : { x: t.x, y: t.y + 1, z: t.z });
      tankSteps.set(t.id, 0);
    } else tankSteps.set(t.id, acc);
  }
  game.tanks = m.tanks || [];
  game.ring = m.ring || null;
  const before = game.snaps.at(-1);
  game.snaps.push({ t: now, players, tanks });
  netStats.snaps.push(now);
  while (netStats.snaps.length > 60 && netStats.snaps[0] < now - 3000) netStats.snaps.shift();
  while (game.snaps.length > 12 && game.snaps[1].t < now - 300) game.snaps.shift();
  // How far behind the others are shown. (Farther at once, nearer only bit by
  // bit: a line that has been unsteady may be so again.)
  const rate = (game.specs && game.specs.snap_rate) || 20;
  const lag = lagFor(netStats.snaps.slice(-60).map((t, i, all) => t - all[i - 1]).slice(1), rate);
  game.lag = rate > 20 && lag < game.lag ? game.lag + (lag - game.lag) / rate : lag;
  const since = rate > 20 ? Math.min(0.1, before ? (now - before.t) / 1000 : 1 / rate) : 1 / rate;
  const mine = players.get(game.myId);
  const drove = game.myTank;
  game.myTank = mine && mine.alive && mine.tank != null && !m.watching ? mine.tank : null;
  if (game.myTank !== drove) {
    // (A count is metres on foot and time in a tank.)
    game.timed = null;
    const tank = tanks.get(game.myTank);
    if (tank) {
      // At the controls you face where the tank does: k goes that way.
      game.turnLeft = wrapAngle(tank.yaw - game.yaw);
      game.pitch = 0;
    }
  }
  if (mine) {
    if (mine.alive && !game.alive && game.me && game.me.respawn === 0) {
      game.alive = true;
      game.pos = { x: mine.x, y: mine.y, z: mine.z };
      hideDeath();
      resetControls();
    }
    if (mine.alive && game.alive) {
      // Reconcile the predicted position with the server's.
      const ex = mine.x - game.pos.x;
      const ez = mine.z - game.pos.z;
      const err = Math.hypot(ex, ez);
      if (err > 2.0) {
        game.pos.x = mine.x;
        game.pos.z = mine.z;
      } else {
        game.pos.x += ex * 0.15;
        game.pos.z += ez * 0.15;
      }
      if (game.world) game.pos.y = game.world.height(game.pos.x, game.pos.z);
    }
  }
  // Footsteps of others (positional).
  for (const p of m.players) {
    if (p.id === game.myId || !p.alive || !p.mv) continue;
    const acc = (game.steps.get(p.id) || 0) + (p.sneak ? SNEAK_SPEED : RUN_SPEED) * (m.dt ?? since);
    if (acc > 2.2) {
      sound.footstep({ x: p.x, y: p.y, z: p.z }, p.sneak);
      game.steps.set(p.id, 0);
    } else game.steps.set(p.id, acc);
  }
  if (renderer) renderer.setGrenades(m.grenades);
  if (vim.mode === 'inventory') renderInventory();
}

// ---------------------------------------------------------------- input → actions

/// Look speed and step while aiming: in proportion to the zoom (so one step
/// moves the same distance on screen), times :set zoomsens. A scoped SR
/// (14° of view) turns about 0.18× as fast as the hip, 0.04° per step.
function zoomFactor() {
  if (!game.ads) return 1;
  const ratio = Math.min(1, targetFov() / settings.get('fov'));
  return ratio * settings.get('zoomsens');
}

function applyLook(d) {
  game.yaw = wrapAngle(game.yaw + d.yaw * DEG);
  game.pitch = Math.max(-1.45, Math.min(1.45, game.pitch + d.pitch * DEG));
}

/// A medkit in hand and nothing to heal: it is not used, and nothing would
/// happen. (A scratch shows as full health, too: only the host knows, so
/// this is asked again once it has had its say.)
function atFullHealth() {
  const { me } = game;
  return game.alive && !game.watching && game.myTank == null && !!me && me.inv.sel === 'medkit' && me.inv.medkits > 0 && me.heal < 0 && me.hp >= (game.specs?.hp || 100);
}

const vim = new Vim(settings, {
  // Down: the stop screen covers all of these.
  closed: () => document.body.classList.contains('dead'),
  mode(mode, prev) {
    if (prev === 'theme') closeThemes(false);
    applyMode(mode);
    $('crosshair').dataset.mode = mode === 'view' ? 'view' : mode === 'normal' ? 'normal' : 'other';
    show('inventory', mode === 'inventory');
    show('mapwin', mode === 'map');
    if (mode === 'view') {
      game.ads = true;
      game.zoom = 1;
      game.timed = null;
    } else if (prev === 'view') {
      game.ads = false;
      game.zoom = 0;
      aim.clear();
      game.sneak = game.shiftDown;
    }
    if (mode === 'inventory') {
      const rows = invEntries();
      const i = rows.findIndex((r) => game.me && r.slot === game.me.inv.sel);
      invCursor = Math.max(0, i);
      renderInventory();
    }
    if (mode === 'map') drawMap();
    if (mode !== 'normal' && mode !== 'view') {
      game.fire = false;
      game.timed = null;
    }
  },
  showcmd(s) {
    setText($('tb-showcmd'), settings.get('showcmd') ? s : '');
    if (vim.mode === 'form') renderCustom(/^\d+$/.test(s) ? s : '');
  },
  move(dir, down) {
    // Flying a camera, a tap goes a little way, too: the key counts as held
    // for a moment at least.
    clearTimeout(taps.get(dir)?.timer);
    const t = performance.now();
    const left = down || !(game.free || game.sky) ? 0 : (taps.get(dir)?.at ?? -Infinity) + TAP - t;
    if (left > 0) taps.get(dir).timer = setTimeout(() => (game.held[dir] = false), left);
    else game.held[dir] = down;
    if (!down) return;
    taps.set(dir, { at: t, timer: 0 });
    game.timed = null;
  },
  moveTimed(dir, n) {
    if (game.myTank == null) game.timed = { dir, metres: n };
    // In a tank the server drives, so what counts is how long the key is
    // down: for n metres, or (h / l) n degrees of the hull.
    else if (dir === 'left' || dir === 'right') game.timed = { dir, secs: (n * DEG) / TANK.turn };
    else game.timed = { dir, secs: tankHold(n, dir === 'back' ? -tankSpeed() : tankSpeed(), dir === 'back' ? TANK.reverse : TANK.speed) };
  },
  stop() {
    game.timed = null;
    game.turnLeft = 0;
  },
  sneak(on) {
    game.shiftDown = on;
    if (vim.mode !== 'view') game.sneak = on;
  },
  fire(down) {
    game.fire = down;
    if (down) aimed({ t: 'trigger' });
    if (down && atFullHealth()) setTimeout(() => atFullHealth() && balloon('体力は満タンです', '回復キットは使わずに残ります', 'err'), 200 + (game.ping || 0));
  },
  throw(power) {
    aimed({ t: 'throw', power });
  },
  reload() {
    if (game.conn) game.conn.send({ t: 'reload' });
  },
  pickup() {
    if (game.conn) game.conn.send({ t: 'pickup' });
  },
  use() {
    if (!game.conn || !game.alive) return;
    // Someone is in it already: say so, not to look like a dead key.
    const taken = game.myTank == null && !tankInReach() && game.tanks.find((t) => t.driver != null && inReach(t));
    if (taken) balloon(`${nameOf(taken.driver)} が乗っている戦車です`, '乗れるのは、だれも乗っていない戦車だけです', 'err');
    else game.conn.send({ t: 'use' });
  },
  swapGun() {
    const inv = game.me && game.me.inv;
    if (!inv || inv.guns.length < 2) return;
    const slot = inv.sel === 'gun0' ? 'gun1' : 'gun0';
    inv.sel = slot;
    game.conn.send({ t: 'select', slot });
  },
  follow(n) {
    game.keep = null;
    if (game.auto) {
      // The automatic camera stays on: tell it whom to show.
      const list = alivePlayers();
      if (!list.length) return;
      const i = list.findIndex((p) => p.id === game.follow);
      const k = i < 0 ? 0 : (((i + n) % list.length) + list.length) % list.length;
      director().force(list[k].id);
    } else followNext(n);
  },
  autocam() {
    setAuto(!game.auto);
  },
  reel: (what, n) => wind(what, n),
  skycam() {
    game.auto = false;
    if (game.sky) {
      game.sky = null;
      followNext(1);
    } else startSky();
  },
  themeMove: (n, absolute) => themeMove(n, absolute),
  themeKeep: () => closeThemes(true),
  themeCancel: () => closeThemes(false),
  formMove: customMove,
  formChange: (n) => customChange(n),
  formSet: (n) => customSet(n),
  formSubmit: () => customSubmit(),
  formCancel: () => customCancel(),
  freecam() {
    game.auto = false;
    if (game.free) {
      game.free = null;
      followNext(1);
    } else startFree();
  },
  turn(deg) {
    // (Whole circles on top of a turn end where it does: one at most.)
    game.turnLeft += (deg % 360 || Math.sign(deg) * 360) * DEG;
    if (!settings.get('turnanim')) {
      game.yaw = wrapAngle(game.yaw + game.turnLeft);
      game.turnLeft = 0;
    }
  },
  look(dir, down, fast) {
    if (down) applyLook(aim.press(dir, fast, zoomFactor()));
    else aim.release(dir);
  },
  lookStep(dir, n, fast) {
    applyLook(aim.stepDelta(dir, n, fast, zoomFactor()));
  },
  spot() {
    // The enemy closest to the crosshair (within 6°) that you can see.
    if (!game.world || !game.alive) return;
    const eye = { x: game.pos.x, y: game.pos.y + eyeHeight(game.sneak), z: game.pos.z };
    const snap = game.snaps[game.snaps.length - 1];
    if (!snap) return;
    let best = null;
    for (const [id, p] of snap.players) {
      if (id === game.myId || !p.alive) continue;
      const head = { x: p.x, y: p.y + (p.sneak ? 1.2 : 1.6), z: p.z };
      const dx = head.x - eye.x;
      const dy = head.y - eye.y;
      const dz = head.z - eye.z;
      const dist = Math.hypot(dx, dy, dz);
      const yawErr = Math.abs(bearing(dx, dz, game.yaw));
      const pitchErr = Math.abs(Math.atan2(dy, Math.hypot(dx, dz)) - game.pitch);
      const err = Math.hypot(yawErr, pitchErr);
      if (err > 6 * DEG || dist > 250) continue;
      if (!game.world.lineOfSight(eye, head)) continue;
      if (!best || err < best.err) best = { id, err };
    }
    if (best) {
      game.spotted.set(best.id, matchNow() + 6000);
      balloon(`${nameOf(best.id)} をマークしました`, '6 秒間、壁越しでも ▼ が見えます');
      sound.click();
    } else balloon('E486: Pattern not found', '照準の近くに見えている敵がいません');
  },
  zoom() {
    game.zoom = game.zoom === 2 ? 1 : 2;
  },
  invSelect,
  insert: () => (game.replay ? balloon('リプレイでは話せません') : openChat()),
  command: () => openCommand(''),
  benchKey(key, n) {
    if (!bench.key(key, n)) closeBench();
  },
  closeMsg,
  msgScroll(kind, n) {
    const body = $('msg-body');
    const line = parseFloat(getComputedStyle(body).lineHeight) || 20;
    // In whole lines, from the line now at the top (no drift, no half
    // lines at the top).
    const rows = Math.max(1, Math.floor(body.clientHeight / line));
    const at = Math.round(body.scrollTop / line);
    const to = (k) => {
      body.scrollTop = Math.max(0, k) * line;
    };
    if (kind === 'line') to(at + n);
    else if (kind === 'half') to(at + n * Math.max(1, Math.floor(rows / 2)));
    else if (kind === 'page') to(at + n * Math.max(1, rows - 1));
    else if (kind === 'top') body.scrollTop = 0;
    else if (kind === 'bottom') body.scrollTop = body.scrollHeight;
    else if (kind === 'side') body.scrollLeft += n * 8 * (line / 1.5);
  },
  menuShow(n) {
    // The row of the number typed so far (without one: the row before);
    // null: the number is done with.
    menu.was ??= menu.sel;
    menu.sel = n !== null && n <= menu.items.length ? n - 1 : menu.was;
    if (n === null) menu.was = null;
    renderMenu();
  },
  menuMove(n, absolute) {
    const last = menu.items.length - 1;
    const to = absolute ? (n < 0 ? last : n) : menu.sel + n;
    menu.sel = Math.max(0, Math.min(last, to));
    renderMenu();
  },
  menuPick(i) {
    if (i !== null) {
      if (!menu.items[i]) return;
      menu.sel = i;
    }
    renderMenu();
    menu.items[menu.sel].run();
  },
});

/// The mode's name on the task bar (a theme may write it its own way).
function applyMode(mode) {
  const name = MODES[mode] || mode.toUpperCase();
  setText($('mode'), word('mode', name) || name);
  $('start').dataset.mode = MODES[mode] || '';
  document.body.dataset.mode = MODES[mode] || '';
}

/// Ctrl with one of these is a habit from Vim, and in a browser it finds,
/// prints, downloads, bookmarks …: not in the middle of a match. (Closing
/// the tab and opening one are the browser's alone outside full screen; it
/// asks before it closes, see beforeunload.)
const CTRL_KEYS = 'bdefghjklnopstuwy';
function browserKey(e) {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || !game.conn || !game.map) return false;
  return e.key.length === 1 && CTRL_KEYS.includes(e.key.toLowerCase());
}

window.addEventListener('beforeunload', (e) => {
  if (!game.conn || !game.map) return;
  e.preventDefault();
  e.returnValue = '';
});

const capsLock = (e) => !!e.getModifierState && e.getModifierState('CapsLock');

let imeTimer = null;
window.addEventListener('keydown', (e) => {
  sound.wake();
  if (vim.mode === 'insert' || vim.mode === 'command') return;
  if (e.isComposing || e.key === 'Process' || e.keyCode === 229) {
    show('imewarn');
    clearTimeout(imeTimer);
    imeTimer = setTimeout(() => show('imewarn', false), 3000);
    e.preventDefault();
    return;
  }
  if (e.metaKey || e.altKey || /^F\d+$/.test(e.key)) return;
  const ev = { type: 'down', key: e.key, code: e.code, shift: e.shiftKey, ctrl: e.ctrlKey, caps: capsLock(e), repeat: e.repeat };
  if (resultScroll(ev)) {
    e.preventDefault();
    return;
  }
  const used = vim.key(ev);
  if (used || !e.ctrlKey || browserKey(e)) e.preventDefault();
});

window.addEventListener('keyup', (e) => {
  vim.key({ type: 'up', key: e.key, code: e.code, shift: e.shiftKey, ctrl: e.ctrlKey, caps: capsLock(e) });
});

// Losing focus, or the page hidden (a phone switching apps or locking,
// where blur does not always come): nothing stays held.
window.addEventListener('blur', () => releaseInputs());
window.addEventListener('pagehide', () => releaseInputs());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseInputs();
});

let mouseNote = 0;
for (const ev of ['mousedown', 'wheel', 'contextmenu']) {
  window.addEventListener(
    ev,
    (e) => {
      if (vim.mode === 'insert' || vim.mode === 'command') return;
      if (e.target && e.target.closest && e.target.closest('#touchpad, #reel, .pick')) return;
      e.preventDefault();
      if (touch.active) return;
      const now = performance.now();
      if (now - mouseNote > 5000) {
        mouseNote = now;
        balloon('マウスは使えません', 'キーボードだけで操作します (:help)');
      }
    },
    { passive: false },
  );
}

settings.onChange((k, v) => {
  if (k === 'speakers' && sound.ctx) {
    setTimeout(() => {
      const info = sound.outputInfo();
      if (info.note) balloon(`speakers: ${info.mode} で鳴らします`, info.note, 'err');
    }, 0);
  }
  if (k === 'uianim') document.body.classList.toggle('uianim', v);
  if (k === 'showfps') show('fps', v);
  if (k === 'name' && vim.mode === 'menu') renderMenu();
  if (k === 'theme' && v !== theme.name) applyTheme();
  // (The same one, yours and no longer a replay's: your skin is on it.)
  else if (k === 'theme' && settings.lent) refreshLook();
  if (k === 'userskin') refreshLook();
  if (k === 'worldtheme') {
    applyWorld();
    refreshLook();
  }
  if (k === 'quality' && renderer) renderer.unsized = renderer.stale = true;
  // Guns on the ground change at once (players' guns on the next frame).
  if (k === 'cardboard' && renderer) renderer.setPickups(lastPickups);
});
document.body.classList.toggle('uianim', settings.get('uianim'));
show('fps', settings.get('showfps'));

// ---------------------------------------------------------------- frame loop

function moveAxes() {
  const h = game.held;
  let mx = (h.right ? 1 : 0) - (h.left ? 1 : 0);
  let mz = (h.fwd ? 1 : 0) - (h.back ? 1 : 0);
  if (game.timed) {
    const d = game.timed.dir;
    if (d === 'fwd') mz = 1;
    else if (d === 'back') mz = -1;
    else if (d === 'left') mx = -1;
    else mx = 1;
  }
  const active = vim.mode === 'normal' && game.alive && game.intermission == null;
  return active ? { mx, mz } : { mx: 0, mz: 0 };
}

/// Angles go out in steps of 0.00001 rad (0.0006°): far below the finest
/// step there is to aim with.
const fine = (rad) => Math.round(rad * 1e5) / 1e5;

/// Where you look and what is held down, when it has changed (and now and
/// then when not). The angles alone at most about as often as the server
/// counts (60 times a second), however fast the screen is: it takes only
/// so many messages. `all`: whatever has changed, now.
function sendInput(now, all = false) {
  if (!game.conn || !game.map) return;
  const { mx, mz } = moveAxes();
  const keys = {
    t: 'input',
    mx,
    mz,
    sneak: game.sneak,
    ads: game.ads,
    zoom: game.zoom,
    fire: game.fire && (vim.mode === 'normal' || vim.mode === 'view'),
    instant: !settings.get('moveaccel'),
  };
  const msg = { ...keys, yaw: fine(game.yaw), pitch: fine(game.pitch) };
  const held = JSON.stringify(keys);
  const json = JSON.stringify(msg);
  const since = now - game.lastSend;
  // (Where one looks goes out 80 times a second, or as often as a finer match
  // has a use for.)
  const gap = Math.max(2, Math.min(12, 720 / ((game.specs && game.specs.tick_rate) || 60)));
  if (json === game.lastInput ? since <= 250 : held === game.lastHeld && since < gap && !all) return;
  game.conn.send(msg);
  game.lastInput = json;
  game.lastHeld = held;
  game.lastSend = now;
}

/// Something done where you look: the server first gets to know where that
/// is (a step of the aim since the last frame counts).
function aimed(msg) {
  if (!game.conn) return;
  sendInput(performance.now(), true);
  game.conn.send(msg);
}

/// The two snapshots around a tenth of a second ago (game.lag) and how far between them that is.
function snapPair(now) {
  // (A replay has all of them: it is as it was at this very moment.)
  const exact = game.replay && game.replay.pair();
  if (exact) return exact;
  const snaps = game.snaps;
  const t = now - game.lag;
  let a = snaps[0];
  let b = snaps[snaps.length - 1];
  for (let i = snaps.length - 1; i > 0; i--) {
    if (snaps[i - 1].t <= t) {
      a = snaps[i - 1];
      b = snaps[i];
      break;
    }
  }
  const k = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 1;
  return { a, b, k };
}

/// Tanks as drawn: between snapshots, like the players.
function interpolatedTanks(now) {
  const snaps = game.snaps;
  if (!snaps.length) return [];
  if (!settings.get('interp') || snaps.length < 2) return [...snaps[snaps.length - 1].tanks.values()];
  const { a, b, k } = snapPair(now);
  const out = [];
  for (const tb of b.tanks.values()) {
    const ta = a.tanks.get(tb.id);
    if (!ta) {
      out.push(tb);
      continue;
    }
    out.push({
      ...tb,
      x: ta.x + (tb.x - ta.x) * k,
      y: ta.y + (tb.y - ta.y) * k,
      z: ta.z + (tb.z - ta.z) * k,
      yaw: ta.yaw + wrapAngle(tb.yaw - ta.yaw) * k,
      aim: ta.aim + wrapAngle(tb.aim - ta.aim) * k,
      pitch: ta.pitch + (tb.pitch - ta.pitch) * k,
    });
  }
  return out;
}

/// What a tank's name plate says.
function tankLabel(t) {
  return t.driver != null ? `戦車 · ${nameOf(t.driver)}` : '戦車';
}

/// The tank you drive (latest snapshot), or null.
function myTank() {
  if (game.myTank == null) return null;
  return game.tanks.find((t) => t.id === game.myTank) || null;
}

/// How fast the tank you drive rolls along its hull (m/s, back: negative),
/// by the last two snapshots.
function tankSpeed() {
  // (Not two that are nearly the same moment: how far it came is rounded.)
  const b = game.snaps.at(-1);
  const a = b && (game.snaps.findLast((s) => s.t <= b.t - 45) || game.snaps[0]);
  const ta = a && a.tanks.get(game.myTank);
  const tb = b && b.tanks.get(game.myTank);
  if (!ta || !tb || b.t <= a.t) return 0;
  const along = -(tb.x - ta.x) * Math.sin(tb.yaw) - (tb.z - ta.z) * Math.cos(tb.yaw);
  return Math.max(-TANK.reverse, Math.min(TANK.speed, (along * 1000) / (b.t - a.t)));
}

const inReach = (t) => Math.hypot(t.x - game.pos.x, t.z - game.pos.z) < TANK.enter;

/// An empty tank close enough to get into.
function tankInReach() {
  if (!game.alive || game.myTank != null || game.watching) return null;
  return game.tanks.find((t) => t.driver == null && inReach(t)) || null;
}

/// How far outside the ring you are (metres; negative inside, -Infinity
/// without a ring).
function ringOutside() {
  const r = game.ring;
  if (!r) return -Infinity;
  return Math.hypot(game.pos.x - r.x, game.pos.z - r.z) - r.r;
}

function interpolated(now) {
  const snaps = game.snaps;
  if (!snaps.length) return new Map();
  if (!settings.get('interp') || snaps.length < 2) return snaps[snaps.length - 1].players;
  const { a, b, k } = snapPair(now);
  const out = new Map();
  for (const [id, pb] of b.players) {
    const pa = a.players.get(id);
    if (!pa || !pa.alive || !pb.alive) {
      out.set(id, pb);
      continue;
    }
    out.set(id, {
      ...pb,
      x: pa.x + (pb.x - pa.x) * k,
      y: pa.y + (pb.y - pa.y) * k,
      z: pa.z + (pb.z - pa.z) * k,
      yaw: pa.yaw + wrapAngle(pb.yaw - pa.yaw) * k,
      pitch: pa.pitch + (pb.pitch - pa.pitch) * k,
    });
  }
  return out;
}

/// The field of view with a sight up to the eye: the sight's own, but never
/// wider than without it.
const sightFov = (fov) => Math.min(settings.get('fov'), fov);

function targetFov() {
  if (!game.ads) return settings.get('fov');
  if (game.myTank != null) return sightFov(game.zoom === 2 ? TANK.scope : TANK.ads);
  const inv = game.me && game.me.inv;
  const gi = inv ? (inv.sel === 'gun1' ? 1 : 0) : 0;
  const gun = inv && inv.guns[gi] ? GUNS[inv.guns[gi].gun] : GUNS.ar;
  return sightFov(game.zoom === 2 ? gun.scope : gun.ads);
}

function heldGun() {
  const inv = game.me && game.me.inv;
  if (!inv || !inv.guns.length) return null;
  const i = inv.sel === 'gun1' && inv.guns[1] ? 1 : 0;
  return inv.guns[i];
}

/// What this screen can show.
const display = new Screen();
let last = performance.now();
let fpsAcc = 0;
let fpsN = 0;
let pingTimer = 0;

function frame(now) {
  display.see(now);
  const passed = (now - last) / 1000;
  const dt = Math.min(0.1, passed);
  last = now;
  vim.expire();
  syncMode();
  if (game.conn && game.map && renderer && game.watching) {
    const { replay } = game;
    if (replay) {
      const gone = replay.advance(dt);
      if (game.replay === replay) watchFrame(replay.flow, dt, gone, passed);
    } else watchFrame(now, dt, dt, passed);
  } else if (game.conn && game.map && renderer) {
    // Look (VIEW) and quick turns.
    // Held hjkl: one steady speed at the first stage, speeding up only at
    // the second (the scope).
    if (vim.mode === 'view') applyLook(aim.update(dt, zoomFactor(), game.zoom === 2));
    if (game.turnLeft) {
      const step = settings.get('turnanim') ? Math.min(Math.abs(game.turnLeft), 12 * dt) * Math.sign(game.turnLeft) : game.turnLeft;
      game.yaw = wrapAngle(game.yaw + step);
      game.turnLeft -= step;
      if (Math.abs(game.turnLeft) < 1e-4) game.turnLeft = 0;
    }
    // {n}hjkl: on foot by the way gone, at whatever speed (Shift may be let
    // go meanwhile); a wall does not hold it up for ever either.
    const walk = game.timed;
    if (walk && walk.metres != null) {
      const v = Math.hypot(game.vel.x, game.vel.z);
      walk.metres -= v * passed;
      // Coming to a stop takes v² / 2a more (and to the nearest frame).
      const roll = settings.get('moveaccel') ? (v * v) / (2 * ACCEL) : 0;
      if (walk.metres <= roll + (v * dt) / 2) game.timed = null;
    } else if (walk) {
      walk.secs -= passed;
      if (walk.secs <= 0) game.timed = null;
    }
    // In a tank: the server drives it; follow it smoothly, and turn with
    // the hull (the turret rides on it).
    const tank = myTank();
    if (tank) {
      let tv = game.tankView;
      if (!tv || tv.id !== tank.id) tv = game.tankView = { id: tank.id, x: tank.x, y: tank.y, z: tank.z, yaw: tank.yaw };
      const k = settings.get('interp') ? 1 - Math.exp(-dt * 14) : 1;
      tv.x += (tank.x - tv.x) * k;
      tv.z += (tank.z - tv.z) * k;
      const turn = wrapAngle(tank.yaw - tv.yaw) * k;
      tv.yaw = wrapAngle(tv.yaw + turn);
      tv.y = game.world.height(tv.x, tv.z);
      game.yaw = wrapAngle(game.yaw + turn);
      game.pitch = Math.max(TANK.pitch[0], Math.min(TANK.pitch[1], game.pitch));
      game.pos = { x: tv.x, y: tv.y, z: tv.z };
      game.vel = { x: 0, z: 0 };
    } else game.tankView = null;
    // Own movement, predicted with the server's rules.
    const { mx, mz } = moveAxes();
    const want = game.ads ? { x: 0, z: 0 } : wantVelocity(mx, mz, game.yaw, game.sneak);
    if (!settings.get('moveaccel')) game.vel = { x: want.x, z: want.z };
    else {
      const dx = want.x - game.vel.x;
      const dz = want.z - game.vel.z;
      const l = Math.hypot(dx, dz);
      const max = ACCEL * dt;
      game.vel = l <= max ? { x: want.x, z: want.z } : { x: game.vel.x + (dx / l) * max, z: game.vel.z + (dz / l) * max };
    }
    if (game.alive && game.intermission == null && !tank) {
      const before = { ...game.pos };
      game.pos = pushOutOfTanks(game.world, game.world.slide(game.pos, game.vel.x * dt, game.vel.z * dt), game.tanks);
      const moved = Math.hypot(game.pos.x - before.x, game.pos.z - before.z);
      if (moved > 0) {
        game.myStep += moved;
        if (game.myStep > 2.4) {
          game.myStep = 0;
          sound.footstep(null, true);
        }
        game.bob += moved * 2.2;
      }
    }
    sendInput(now);

    // Field of view and the gun in your hands.
    const tf = targetFov();
    if (settings.get('adsanim')) {
      const k = Math.min(1, dt * 14);
      game.fov += (tf - game.fov) * k;
      game.adsK += ((game.ads ? 1 : 0) - game.adsK) * k;
    } else {
      game.fov = tf;
      game.adsK = game.ads ? 1 : 0;
    }
    const gun = tank ? null : heldGun();
    const sel = game.me && game.me.inv.sel;
    renderer.setHeld(tank ? null : sel === 'medkit' || sel === 'grenade' ? sel : gun ? gun.gun : null);
    // The SR looks through its scope at both stages (low / high power).
    const scoped = game.ads && gun && gun.gun === 'sr' && game.adsK > 0.5;
    show('scope', scoped);
    if (scoped) updateHoldover();
    const style = game.ads && game.adsK > 0.6 && !scoped && !tank ? renderer.adsStyle() : null;
    $('crosshair').dataset.mode = style ? `ads-${style}` : vim.mode === 'view' ? 'view' : vim.mode === 'normal' ? 'normal' : 'other';
    const bobOn = settings.get('bob');
    if (bobOn) game.kick = Math.max(0, game.kick - dt * 0.6);
    else game.kick = 0;
    const bobY = bobOn && !game.ads ? Math.sin(game.bob) * 0.012 : 0;

    // Others.
    const view = interpolated(now);
    for (const [id, p] of view) {
      if (id === game.myId) continue;
      renderer.setPlayer(id, p, nameOf(id), markOf(id, p, now));
    }
    // Tanks: your own where you see it (no lag), turret on your aim.
    renderer.setTanks(
      interpolatedTanks(now).map((t) => (tank && t.id === tank.id ? { ...t, ...game.tankView, aim: game.yaw, pitch: game.pitch } : t)),
      game.specs && game.specs.tank_hp,
      tank ? tank.id : null,
      tankLabel,
    );
    renderer.setRing(game.ring);
    renderer.updateEffects(dt);
    const eye = tank ? TANK.eye : eyeHeight(game.sneak);
    const cam = {
      x: game.pos.x,
      y: game.pos.y + eye + (bobOn && !game.ads && !tank ? Math.abs(Math.sin(game.bob)) * 0.04 : 0),
      z: game.pos.z,
      yaw: game.yaw,
      pitch: game.pitch,
      fov: game.fov,
    };
    if (!viewStands()) renderer.render(cam, { ads: game.adsK, hide: scoped || !game.alive || !!tank, bob: bobY, kick: game.kick });
    sound.listener(cam.x, cam.y, cam.z, game.yaw, cam.pitch || 0);
    if (vim.mode === 'map') drawMap();
  }
  touch.setScene(touchScene());
  if (game.conn && game.map && renderer) {
    if (!game.replay) pingTimer += dt;
    if (pingTimer > 1) {
      pingTimer = 0;
      game.pingSeq += 1;
      game.pings.set(game.pingSeq, now);
      // With the last round trip measured: the host shows it to its admin.
      game.conn.send(game.ping != null ? { t: 'ping', id: game.pingSeq, rtt: Math.round(game.ping * 10) / 10 } : { t: 'ping', id: game.pingSeq });
    }
    updateHud(dt);
    layoutHud();
    updateCompass(now);
    updateNetStats(now);
  }
  if (settings.get('showfps')) {
    fpsAcc += dt;
    fpsN += 1;
    if (fpsAcc > 0.5) {
      setText($('fps'), `${Math.round(fpsN / fpsAcc)} fps`);
      fpsAcc = 0;
      fpsN = 0;
    }
  }
}

// ---------------------------------------------------------------- network statistics

const netStats = { rtts: [], snaps: [], frames: [], last: null, rateIn: 0, rateOut: 0, msgRate: 0, at: 0 };

function fmtBytes(n) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/// Round-trip times: last, average, minimum, maximum, jitter (mean change).
function rttSummary() {
  const r = netStats.rtts;
  if (!r.length) return null;
  const avg = r.reduce((a, b) => a + b, 0) / r.length;
  let jitter = 0;
  for (let i = 1; i < r.length; i++) jitter += Math.abs(r[i] - r[i - 1]);
  jitter = r.length > 1 ? jitter / (r.length - 1) : 0;
  return { last: r[r.length - 1], avg, min: Math.min(...r), max: Math.max(...r), jitter };
}

/// Snapshots per second over the last ones, and how uneven their spacing is.
function snapSummary(now) {
  const t = netStats.snaps.filter((x) => now - x < 3000);
  if (t.length < 2) return null;
  const gaps = [];
  for (let i = 1; i < t.length; i++) gaps.push(t[i] - t[i - 1]);
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length);
  return { rate: 1000 / mean, mean, sd, maxGap: Math.max(...gaps), age: now - t[t.length - 1] };
}

/// Frames a second over the last one, how long one takes and the longest did.
function frameSummary() {
  const t = netStats.frames;
  if (t.length < 2) return null;
  let slowest = 0;
  for (let i = 1; i < t.length; i++) slowest = Math.max(slowest, t[i] - t[i - 1]);
  const mean = (t[t.length - 1] - t[0]) / (t.length - 1);
  return { rate: 1000 / mean, mean, slowest };
}

/// The rows of :net. `short`: for a narrow screen, each on a line of its own.
function netLines(now, short = false) {
  const c = game.conn;
  if (!c || !c.stats) return ['(接続していません)'];
  const st = c.stats;
  const r = rttSummary();
  const sn = snapSummary(now);
  const fr = frameSummary();
  const sp = game.specs;
  const f = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  const rows = [
    ['接続', `${st.kind}${st.url ? `  ${st.url}` : ''}`],
    ['FPS', fr ? `${Math.round(fr.rate)} · 1 コマ ${f(fr.mean)} ms · 最長 ${f(fr.slowest)} ms` : '(測定中)'],
    ['Ping', r ? `${f(r.last)} ms (平均 ${f(r.avg)} · 最小 ${f(r.min)} · 最大 ${f(r.max)} · ゆれ ${f(r.jitter)} ms)` : '(測定中)'],
    ['受信', sn ? `${sn.rate.toFixed(1)} 回/秒${short ? '' : ` (サーバーの送信 ${sp ? sp.snap_rate : 20} Hz)`} · 間隔 ${f(sn.mean)} ± ${f(sn.sd)} ms · 最大${short ? '' : 'の空き'} ${f(sn.maxGap)} ms` : '(測定中)'],
    ['通信量', `下り ${fmtBytes(Math.round(netStats.rateIn))}/s · 上り ${fmtBytes(Math.round(netStats.rateOut))}/s · ${netStats.msgRate.toFixed(0)} メッセージ/秒`],
    ['合計', `下り ${fmtBytes(st.bytesIn)} (${st.msgsIn}) · 上り ${fmtBytes(st.bytesOut)} (${st.msgsOut})`],
  ];
  if (sp) rows.push(['サーバー', `${sp.tick_rate >= 1000 ? 'できるかぎり' : `${sp.tick_rate} Hz で`}計算 · ${Math.round(sp.snap_rate)} Hz で送信${sn && sn.rate < sp.snap_rate * 0.8 ? ' (間に合っていません)' : ''} · 補間の遅れ ${settings.get('interp') ? `${Math.round(game.lag)} ms` : 'なし'}`]);
  return rows;
}

function updateNetStats(now) {
  const c = game.conn;
  const el = $('netstat');
  const on = settings.get('netstat') && !!c;
  el.classList.toggle('hidden', !on);
  if (!c || !c.stats) return;
  const frames = netStats.frames;
  frames.push(now);
  while (now - frames[0] > 1000) frames.shift();
  // Per-second rates.
  if (!netStats.last || now - netStats.at >= 1000) {
    if (netStats.last) {
      const secs = (now - netStats.at) / 1000;
      netStats.rateIn = (c.stats.bytesIn - netStats.last.bytesIn) / secs;
      netStats.rateOut = (c.stats.bytesOut - netStats.last.bytesOut) / secs;
      netStats.msgRate = (c.stats.msgsIn - netStats.last.msgsIn) / secs;
    }
    netStats.last = { ...c.stats };
    netStats.at = now;
    if (on) el.textContent = netLines(now, window.innerWidth <= 640).slice(1, 5).map((row) => row.join('  ')).join('\n');
  }
}

// ---------------------------------------------------------------- benchmark

const bench = new BenchWindow({
  open(on) {
    // (Whatever comes in between, such as a message, has its own way back.)
    if (on) {
      showBase('bench');
      vim.setMode('bench');
    } else if (vim.mode === 'bench') {
      showBase('menu');
      vim.setMode('menu');
    }
  },
  say: (...words) => balloon(...words),
  rows: textTable,
});

function openBench() {
  if (game.conn || dialing) balloon('E: 試合中はできません: bench', ':q でタイトルに戻ってから :bench', 'err');
  else bench.start();
}

function closeBench() {
  bench.close();
  bench.open(false);
}

// ---------------------------------------------------------------- custom match

const SKILL_NAMES = ['とても弱い', '弱い', '普通', '強い (偏差撃ち)', 'とても強い (偏差撃ち)'];
const CUSTOM_ROWS = [
  { key: 'bots', label: 'bot の数', values: [...Array(MAX_BOTS_BROWSER + 1).keys()], fmt: (v) => `${v} 体${v > 300 ? ' (重くなります)' : ''}` },
  { key: 'skill', label: 'bot の強さ', values: [1, 2, 3, 4, 5], fmt: (v) => `${v} · ${SKILL_NAMES[v - 1]}` },
  { key: 'rule', label: 'ルール', values: ['ffa', 'last'], fmt: (v) => (v === 'ffa' ? '個人戦 (復活あり)' : '復活なし (最後の 1 人が勝ち)') },
  { key: 'time', label: '時間', values: [3, 5, 10, 15, 20, 30, 60], fmt: (v) => `${v} 分` },
  { key: 'frags', label: '終了キル数', values: [0, 5, 10, 15, 25, 50], fmt: (v) => (v ? `${v} キル` : 'なし (時間まで)') },
  { key: 'ring', label: 'リング', values: ['on', 'off'], fmt: (v) => (v === 'on' ? 'あり (縮む円の外はダメージ)' : 'なし') },
  { key: 'tanks', label: '戦車', values: ['on', 'off'], fmt: (v) => (v === 'on' ? 'あり (3 両)' : 'なし') },
  { key: 'seed', label: 'マップ', values: null, fmt: (v) => (v ? `シード ${v}` : 'ランダム') },
  { key: 'start', label: '▶ 開始', values: null, fmt: () => 'Enter' },
];
const custom = { ...CUSTOM_DEFAULTS, row: 0 };
{
  // Saved values that are still valid (the form only offers valid ones).
  const saved = profile.get('custom') || {};
  for (const k of Object.keys(CUSTOM_DEFAULTS)) if (saved[k] !== undefined) customCommand([`${k}=${saved[k]}`], custom);
  if (Number.isInteger(saved.row)) custom.row = saved.row;
}

function saveCustom() {
  profile.put('custom', { ...custom });
}

// The mode the form was opened over.
let customBack = 'menu';

function openCustom() {
  if (vim.mode !== 'form') customBack = modeBehind();
  showBase('form');
  vim.setMode('form');
  renderCustom();
}

/// `typed`: the number being typed for the row the cursor is on.
function renderCustom(typed = '') {
  const ol = $('custom-list');
  ol.innerHTML = '';
  CUSTOM_ROWS.forEach((r, i) => {
    const li = document.createElement('li');
    if (i === custom.row) li.className = 'sel';
    const off = r.key === 'frags' && custom.rule === 'last';
    if (off) li.classList.add('disabled');
    const v = r.key === 'start' ? '' : typed && i === custom.row ? `${typed} ⏎` : `◀ ${r.fmt(custom[r.key])} ▶`;
    li.innerHTML = `${esc(r.label)}<span class="sub">${esc(off ? '(復活なしでは使わない)' : v)}</span>`;
    ol.appendChild(li);
  });
}

/// `n` rows on, or to row `n` (absolute; -1: the last).
function customMove(n, absolute = false) {
  const end = CUSTOM_ROWS.length - 1;
  custom.row = absolute && n < 0 ? end : Math.max(0, Math.min(end, absolute ? n : custom.row + n));
  renderCustom();
}

function customChange(n) {
  const r = CUSTOM_ROWS[custom.row];
  if (r.key === 'start') return;
  if (r.key === 'seed') custom.seed = Math.max(0, Math.min(99999, custom.seed + n));
  else custom[r.key] = stepChoice(r.values, custom[r.key], n);
  saveCustom();
  sound.click();
  renderCustom();
}

/// {n}<Enter>: a number typed for the row the cursor is on. (On the last
/// one it starts the match, as without.)
function customSet(n) {
  const { key } = CUSTOM_ROWS[custom.row];
  if (key === 'start') return customSubmit();
  const error = customNumber(key, n, custom);
  if (error) balloon(error, '', 'err');
  else {
    saveCustom();
    sound.click();
  }
  return renderCustom();
}

/// The form stays until the match is there (onWelcome).
function customSubmit() {
  const seed = custom.seed || Math.floor(Math.random() * 100000);
  startPractice(custom.bots, {
    custom: true,
    noRespawn: custom.rule === 'last',
    skill: custom.skill,
    time: custom.time * 60,
    frags: custom.rule === 'last' ? 0 : custom.frags,
    noRing: custom.ring === 'off',
    noTanks: custom.tanks === 'off',
    seed,
  });
}

function customCancel() {
  showBase(customBack);
  vim.setMode(customBack);
  syncMode();
}

// ---------------------------------------------------------------- watching

function alivePlayers() {
  const snap = game.snaps[game.snaps.length - 1];
  if (!snap) return [];
  return [...snap.players.values()].filter((p) => p.alive && p.id !== game.myId).sort((a, b) => a.id - b.id);
}

/// Start watching: follow `who` (a player id), 'free' for a free camera,
/// or null for whoever is around.
function startWatching(who) {
  // Watching always ends the stop screen, whichever path started it.
  game.bsodPending = false;
  hideDeath();
  game.watching = true;
  game.ads = false;
  game.zoom = 0;
  game.fire = false;
  game.held = { fwd: false, back: false, left: false, right: false, up: false, down: false, tiltUp: false, tiltDown: false };
  // Watching by choice starts with the automatic camera; out of a round,
  // with the killer's eyes (a turns the automatic camera on).
  game.auto = who == null && settings.get('autocam');
  if (game.director) game.director.reset();
  game.keep = null;
  if (who === 'free') {
    game.follow = null;
    startFree();
  } else {
    game.free = null;
    game.follow = who;
    if (who == null) followNext(1);
  }
  if (['normal', 'view', 'inventory', 'map'].includes(vim.mode)) vim.setMode('spectate');
}

function director() {
  if (!game.director || game.director.world !== game.world) game.director = new Director(game.world);
  return game.director;
}

/// The automatic camera on or off. On: it pulls back from the view on
/// screen. Off: the eyes of whoever it was showing.
function setAuto(on) {
  game.auto = on;
  if (!on) return;
  const d = director();
  d.reset();
  d.start({ x: game.pos.x, y: game.pos.y + 1.6, z: game.pos.z, yaw: game.yaw, pitch: game.pitch, fov: game.fov });
  if (game.follow != null && !game.free && !game.sky) d.force(game.follow);
  game.free = null;
  game.sky = null;
  game.autoFree = false;
}

/// The small views (callout.js): what players shown from above see themselves,
/// in windows beside them, with a line between: whose there are and where, and
/// what is on the page of each, id → { el, wire, marks, key }.
const callouts = new Callouts();
const pips = new Map();

/// Seen from the sky: those nearest to the middle of the screen first, not
/// behind a box.
function underMiddle(players, cam) {
  const area = viewArea();
  const W = area.right - area.left;
  const H = area.bottom - area.top;
  const covered = hudBoxes();
  return players
    .map((p) => {
      const at = project(cam, { x: p.x, y: p.y + 1, z: p.z }, W, H);
      if (!at) return null;
      const [x, y] = [at.x + area.left, at.y + area.top];
      if (covered.some((b) => x > b.left - 9 && x < b.right + 9 && y > b.top - 9 && y < b.bottom + 9)) return null;
      return { p, d: Math.hypot(at.x - W / 2, at.y - H / 2) - (callouts.has(p.id) ? 50 : 0) };
    })
    .filter((q) => q && q.d < Math.max(W, H) * 0.45)
    .sort((a, b) => a.d - b.d);
}

/// How many small views at once: as many as the screen has room for, and no
/// more than the page can keep up with (each is another picture to draw): one
/// more while the frames are quick, one less when they are not, and that many
/// not again for a moment (each time it is too many again, for longer).
/// (`always`: whatever it costs, for ?debug.)
const pipBudget = { ms: 16, most: 2, at: 0, too: { many: 0, until: 0, wait: 0 }, always: false };
function pipCount(dt) {
  const W = window.innerWidth;
  const H = pageHeight();
  const short = Math.min(W, H);
  const room = Math.min(settings.get('pips'), short < 500 ? 3 : short < 700 ? 4 : short < 950 ? 6 : 8);
  if (pipBudget.always) return room;
  const b = pipBudget;
  const now = performance.now();
  b.ms += (Math.min(0.2, dt) * 1000 - b.ms) * 0.03;
  if (now - b.at > 1500) {
    if (b.ms > 34 && b.most > 1) {
      const wait = b.most === b.too.many ? Math.min(60000, b.too.wait * 2) : 5000;
      b.too = { many: b.most, until: now + wait, wait };
      b.most--;
      b.at = now;
    } else if (b.ms < 24 && b.most < room && (b.most + 1 !== b.too.many || now > b.too.until)) {
      b.most++;
      b.at = now;
    }
  }
  return Math.min(room, b.most);
}

/// Who is in it besides `p`, whom the automatic camera shows, and their
/// opponent: those who trade fire with either of them (`hot`) first, then
/// those who shoot near them, then who else is close by: [{ p, hot }]. (Who
/// has a window may go somewhat farther before losing it.)
const NEAR_BY = 70;
const IN_IT = 130;
function othersInIt(p, rival, view, now) {
  const pair = [p.id, rival].filter((id) => id != null);
  const fights = (a, b) => {
    const f = foes.get(a);
    return !!f && f.id === b && now - f.t < 8000;
  };
  const out = [];
  for (const q of view.values()) {
    if (!q.alive || q.id === game.myId || pair.includes(q.id)) continue;
    const d = Math.hypot(q.x - p.x, q.z - p.z);
    const hot = pair.some((id) => fights(q.id, id) || fights(id, q.id));
    const shoots = now - (muzzleAt.get(q.id) ?? -Infinity) < 4000;
    if (!hot && d > (shoots ? IN_IT : NEAR_BY) * (callouts.has(q.id) ? 1.5 : 1)) continue;
    out.push({ p: q, hot, v: d - (hot ? 1000 : 0) - (shoots ? 60 : 0) });
  }
  return out.sort((a, b) => a.v - b.v);
}

/// Where in the view there is nothing over a player, from −1 to 1 across and
/// down: for the one the automatic camera shows (less what the small view
/// takes over them), and for whom they are up against, who is farther off and
/// so higher up: over the notices and the keys.
function freeView() {
  const area = viewArea();
  const wide = area.right - area.left;
  const tall = area.bottom - area.top;
  const near = freeArea(area, hudBoxes());
  const middle = area.top + tall / 2;
  const far = freeArea(area, hudBoxes().filter((b) => b.top < middle - tall * 0.05));
  far.bottom = Math.min(far.bottom, noticesAt ? Math.max(noticesAt.top, middle) : far.bottom);
  // (On an upright screen it has no room beside them.)
  const over = wide < tall ? windowSize(wide, tall).h + 16 : 0;
  if (settings.get('autopip') && near.bottom - near.top - over > tall * 0.32) near.top += over;
  return [near, far].map((r) => ({
    left: ((r.left - area.left) / wide) * 2 - 1,
    right: ((r.right - area.left) / wide) * 2 - 1,
    top: ((r.top - area.top) / tall) * 2 - 1,
    bottom: ((r.bottom - area.top) / tall) * 2 - 1,
  }));
}

/// The view on the page (px).
function viewArea() {
  const f = frameInsets();
  return { left: f.left, right: window.innerWidth, top: f.top, bottom: pageHeight() - f.bottom };
}

/// The windows for `players` ([{ p, hot }], the most important first; see
/// Callouts.update) this frame. Returns those shown: [{ p, rect }].
function placePips(players, cam, dt, how) {
  if (!settings.get('autopip') || vim.mode === 'map') return clearPips();
  const area = viewArea();
  const people = players.map(({ p, hot }) => {
    const on = project(cam, { x: p.x, y: p.y + 1.1, z: p.z }, area.right - area.left, area.bottom - area.top);
    const at = on && { x: on.x + area.left, y: on.y + area.top, scale: on.scale };
    return { id: p.id, hot, at: at && at.x > area.left && at.x < area.right && at.y > area.top && at.y < area.bottom ? at : null };
  });
  const shown = callouts.update(dt, { people, area, boxes: hudBoxes(), ...how });
  for (const r of shown) {
    if (!pips.has(r.id)) pips.set(r.id, makePip());
    drawPip(pips.get(r.id), nameOf(r.id), r);
  }
  dropPips(shown);
  return shown.map((r) => ({ p: players.find((q) => q.p.id === r.id).p, rect: r }));
}

function clearPips() {
  callouts.clear();
  dropPips([]);
  return [];
}

function dropPips(shown) {
  for (const [id, pip] of pips) {
    if (shown.some((r) => r.id === id)) continue;
    pip.el.remove();
    pip.wire.remove();
    pips.delete(id);
  }
}

function makePip() {
  const el = document.createElement('div');
  el.className = 'pip';
  el.innerHTML = '<span class="pip-name"></span><b class="pip-mark mark"></b>';
  $('hud').insertBefore(el, $('netstat'));
  const wire = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  wire.innerHTML = '<path class="edge"/><circle class="edge"/><path/><circle/>';
  $('wire').append(wire);
  return { el, wire, marks: new Map(), key: '' };
}

/// The frame of a small view `r` (of Callouts.update), and its line: with a
/// ring around someone small, else from their shoulder.
function drawPip(pip, name, r) {
  const { el, wire: g } = pip;
  const { x, y, w, h, at, line } = r;
  setText(el.firstChild, name);
  const ring = line && at.scale < 14 ? RING : 0;
  const key = JSON.stringify([x, y, w, h, line, ring]);
  if (key === pip.key) return;
  pip.key = key;
  for (const [k, v] of Object.entries({ left: x, top: y, width: w, height: h })) el.style[k] = `${v}px`;
  g.style.display = line ? '' : 'none';
  if (!line) return;
  const d = `M${line.map((q) => q.map((v) => v.toFixed(1)).join(' ')).join('L')}`;
  for (const l of g.querySelectorAll('path')) l.setAttribute('d', d);
  const [cx, cy] = ring ? [at.x, at.y] : line[0];
  for (const c of g.querySelectorAll('circle')) {
    c.setAttribute('cx', cx.toFixed(1));
    c.setAttribute('cy', cy.toFixed(1));
    c.setAttribute('r', ring || 3);
    c.classList.toggle('ring', !!ring);
  }
}

/// A mark in the small view of player `id`, if there is one: 'hit', 'head',
/// 'kill' or 'hurt'.
function pipMark(id, kind) {
  const pip = pips.get(id);
  if (!pip) return;
  const { el, marks } = pip;
  const group = kind === 'hurt' ? 'hurt' : 'hit';
  // (The mark of a kill stays its time, as in hitMark.)
  if (group === 'hit' && kind !== 'kill' && el.dataset.mark === 'kill' && el.classList.contains('hit')) return;
  clearTimeout(marks.get(group));
  if (group === 'hit') el.dataset.mark = kind;
  el.classList.add(group);
  marks.set(group, setTimeout(() => el.classList.remove(group), MARK_MS[kind]));
}

function stopWatching() {
  show('followcard', false);
  clearPips();
  game.auto = false;
  game.watching = false;
  game.follow = null;
  game.keep = null;
  game.free = null;
  game.sky = null;
  if (renderer) renderer.labelScale = 1;
  show('watchbar', false);
  if (vim.mode === 'spectate' || vim.mode === 'map') vim.setMode('normal');
}

/// :follow: stay with the player of this name.
function followName(name) {
  const all = [...game.roster.values()].filter((r) => !r.spectator);
  const r = all.find((x) => x.name === name) || all.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!r) {
    balloon(`E: 見つかりません: ${name}`, 'Tab で名前を補えます', 'err');
    return;
  }
  game.free = null;
  game.sky = null;
  game.keep = r.id;
  if (!game.auto) game.follow = r.id;
  if (game.map && !alivePlayers().some((p) => p.id === r.id)) balloon(`${r.name} は倒れています`, game.respawnMode ? '復活したら追います' : '次のラウンドから追います');
}

/// The player asked for (:follow) has fallen and is back in a moment.
function awaited(view) {
  return game.keep != null && game.respawnMode && game.intermission == null && !view.get(game.keep)?.alive;
}

function followNext(n) {
  const list = alivePlayers();
  game.free = null;
  game.sky = null;
  if (!list.length) {
    game.follow = null;
    return;
  }
  const i = list.findIndex((p) => p.id === game.follow);
  const k = i < 0 ? (n > 0 ? 0 : list.length - 1) : (((i + n) % list.length) + list.length) % list.length;
  game.follow = list[k].id;
}

/// Looking straight down (the sky view's start), and how far up u/d tilt
/// the sky view and the free camera (radians).
const SKY_DOWN = -Math.PI / 2 + 0.001;
const SKY_TILT_MAX = -0.25;
const FREE_PITCH = [-Math.PI / 2 + 0.01, 0.6];
/// How high the free camera begins, coming from the sky (m).
const FREE_UP = 14;
/// How long a tap on a key counts as holding it, flying a camera (ms), and
/// when each was pressed: direction → { at, timer }.
const TAP = 180;
const taps = new Map();

/// u/d held: how far to tilt this frame.
function tiltStep(dt) {
  const h = game.held;
  return ((h.tiltUp ? 1 : 0) - (h.tiltDown ? 1 : 0)) * 0.9 * (game.shiftDown ? 2.5 : 1) * dt;
}

/// The view from the sky: straight down over the field (u/d tilt it).
function startSky() {
  const c = game.free || game.pos;
  game.follow = null;
  game.free = null;
  game.autoFree = false;
  game.sky = { x: c.x, z: c.z, h: 120, yaw: 0, pitch: SKY_DOWN };
}

function startFree() {
  const from = game.sky;
  game.sky = null;
  game.follow = null;
  game.autoFree = false;
  const free = { x: game.pos.x, y: game.pos.y + 8, z: game.pos.z, yaw: game.yaw, pitch: -0.35 };
  if (from) {
    // From the sky down to the place in the middle of the picture: before it,
    // looking there.
    const back = FREE_UP / Math.tan(-free.pitch);
    free.x = from.x + Math.sin(from.yaw) * back;
    free.z = from.z + Math.cos(from.yaw) * back;
    free.y = Infinity;
  }
  // From where the camera is now, a little higher, but not up in the clouds.
  const half = game.map.half;
  const over = (x, z) => game.world.height(Math.max(-half, Math.min(half, x)), Math.max(-half, Math.min(half, z)));
  const ground = from ? Math.max(over(from.x, from.z), over(free.x, free.z)) : over(free.x, free.z);
  free.y = Math.min(free.y, ground + (from ? FREE_UP : 25));
  game.free = free;
}

/// One frame while watching: the automatic camera, the followed player's
/// eyes, or the free camera.
/// now: the time in the match (ms). gone: how much of it went by since the
/// last frame (s); the camera goes by dt, whatever a replay does.
/// passed: how long the last frame really was (s), where that is longer: the
/// automatic camera is not to be late with it.
function watchFrame(now, dt, gone = dt, passed = dt) {
  const view = interpolated(now);
  let auto = null;
  if (game.auto) {
    const alive = [...view.values()].filter((p) => p.alive && p.id !== game.myId);
    director().keep(game.keep, game.respawnMode && game.intermission == null);
    const { replay } = game;
    director().still = !!replay && !replay.playing;
    const on = (step) => director().update(replay ? replay.watched : now / 1000, step, alive, renderer.camera.aspect, ...freeView());
    auto = on(Math.min(0.1, Math.max(dt, gone)));
    for (let left = Math.min(0.5, passed) - dt; auto && left > 0.01; left -= 0.1) auto = on(Math.min(0.1, left));
    if (auto) {
      game.free = null;
      game.sky = null;
      game.autoFree = false;
      if (auto.subject != null) game.follow = auto.subject;
    }
  }
  // (Back again, whom one asked for.)
  if (!auto && !game.free && !game.sky && game.keep != null && view.get(game.keep)?.alive) game.follow = game.keep;
  let target = game.follow != null ? view.get(game.follow) : null;
  // Fallen: a moment there, and all the while until they are back if one
  // asked for them; then with whoever got them.
  const fell = game.fell && game.fell.id === game.follow ? game.fell : null;
  const stay = target && !target.alive && ((game.follow === game.keep && awaited(view)) || (fell && now - fell.at < 1200));
  if (auto) {
    // The director decides whom to show.
  } else if (game.autoFree && alivePlayers().length) {
    // Somebody to watch appeared: leave the stand-in overview.
    game.autoFree = false;
    game.free = null;
  }
  if (!auto && !game.free && !game.sky && !stay && (!target || !target.alive)) {
    if (fell && view.get(fell.by)?.alive) game.follow = fell.by;
    else followNext(1);
    target = game.follow != null ? view.get(game.follow) : null;
    if (!target) {
      // Nobody to follow yet: an overview until someone appears.
      startFree();
      game.autoFree = true;
    }
  }
  // From the sky every player is marked and named in large letters.
  renderer.labelScale = game.sky ? Math.max(1, game.sky.h / 22) : 1;
  for (const [id, p] of view) {
    if (id === game.myId) continue;
    // The automatic camera marks the one it follows (yellow ▼) and whom they
    // are up against (red), the others in sight smaller. From above with the
    // free camera or from the sky: everyone, whatever is in between.
    const pair = auto && p.alive && (id === auto.subject ? 'spotted' : id === auto.rival ? 'seen' : null);
    const mark = pair || (game.sky || (game.free && !auto) ? (p.alive && settings.get('markers') ? 'seen' : null) : markOf(id, p, now));
    // (Near the automatic camera a name is no larger than from 12 m: whom
    // they are up against is behind it.)
    const near = auto ? Math.max(0.3, Math.min(1, Math.hypot(p.x - auto.cam.x, p.y + 2 - auto.cam.y, p.z - auto.cam.z) / 12)) : 1;
    renderer.setPlayer(id, p, nameOf(id), mark, auto && !pair ? 0.5 : 1, near);
  }
  renderer.setTanks(interpolatedTanks(now), game.specs && game.specs.tank_hp, null, tankLabel);
  renderer.setRing(game.ring);
  // A player's eyes: on foot, or from the top of the tank they drive.
  const eyesOf = (t) => {
    const gun = t.gun && GUNS[t.gun];
    const inTank = t.tank != null;
    return {
      x: t.x,
      y: t.y + (inTank ? TANK.eye : eyeHeight(t.sneak)),
      z: t.z,
      yaw: t.yaw,
      pitch: t.pitch,
      fov: !t.ads ? settings.get('fov') : sightFov(inTank ? (t.scope ? TANK.scope : TANK.ads) : gun ? (t.scope ? gun.scope : gun.ads) : 360),
    };
  };
  let cam;
  let vm = { ads: 0, hide: true, bob: 0, kick: 0 };
  let scoped = false;
  let small = [];
  // The small views: what those shown from above see, gun and all.
  const insets = (players, how) =>
    placePips(players, cam, dt, how).map(({ p, rect }) => {
      const flash = matchNow() - (muzzleAt.get(p.id) ?? -1e9) < 50;
      const inTank = p.tank != null;
      const scope = p.ads && inHands(p) === 'sr';
      // (The frame is placed on the page, the view in the canvas.)
      const at = frameInsets();
      return { cam: eyesOf(p), rect: { ...rect, x: rect.x - at.left, y: rect.y - at.top }, hide: p.id, vm: { held: inHands(p), ads: p.ads ? 1 : 0, kick: flash ? 0.04 : 0, flash, hide: inTank || scope } };
    });
  if (auto) {
    cam = auto.cam;
    renderer.setHeld(null);
    // The one it shows; once the camera is there, whom they are up against
    // and who else is in it.
    const p = target && target.alive ? target : null;
    const rival = p && !auto.flying && auto.rival != null ? view.get(auto.rival) : null;
    const rest = p && !auto.flying ? othersInIt(p, auto.rival, view, matchNow()) : [];
    const pair = [p, rival].filter((q) => q && q.alive).map((q) => ({ p: q }));
    small = insets([...pair, ...rest], { n: pipCount(dt), sure: pair.length, away: auto.flying });
  } else if (game.sky) {
    const k = game.sky;
    if (game.turnLeft) {
      k.yaw = wrapAngle(k.yaw + game.turnLeft);
      game.turnLeft = 0;
    }
    const h = game.held;
    const speed = k.h * 0.9 * (game.shiftDown ? 3 : 1) * dt;
    const up = (h.fwd ? 1 : 0) - (h.back ? 1 : 0);
    const right = (h.right ? 1 : 0) - (h.left ? 1 : 0);
    // Screen up is the camera's yaw direction.
    k.x += (-Math.sin(k.yaw) * up + Math.cos(k.yaw) * right) * speed;
    k.z += (-Math.cos(k.yaw) * up - Math.sin(k.yaw) * right) * speed;
    k.h = Math.max(20, Math.min(400, k.h * (1 + ((h.up ? 1 : 0) - (h.down ? 1 : 0)) * 1.2 * dt)));
    k.pitch = Math.max(SKY_DOWN, Math.min(SKY_TILT_MAX, k.pitch + tiltStep(dt)));
    const half = game.map.half;
    k.x = Math.max(-half, Math.min(half, k.x));
    k.z = Math.max(-half, Math.min(half, k.z));
    // The camera looks at (k.x, k.z) from k.h away: tilting (u/d) swings it
    // back along the view, so the spot stays in the middle of the screen.
    const ground = game.world.height(k.x, k.z);
    const back = k.h * Math.cos(k.pitch);
    const cx = k.x + Math.sin(k.yaw) * back;
    const cz = k.z + Math.cos(k.yaw) * back;
    const cy = Math.max(ground - k.h * Math.sin(k.pitch), game.world.height(cx, cz) + 2);
    cam = { x: cx, y: cy, z: cz, yaw: k.yaw, pitch: k.pitch, fov: settings.get('fov'), lift: cy - ground };
    renderer.setHeld(null);
    small = insets(underMiddle([...view.values()].filter((p) => p.alive && p.id !== game.myId), cam), { n: pipCount(dt), sure: 0 });
  } else if (game.free || !target) {
    const f = game.free;
    if (game.turnLeft) {
      const step = settings.get('turnanim') ? Math.min(Math.abs(game.turnLeft), 12 * dt) * Math.sign(game.turnLeft) : game.turnLeft;
      f.yaw = wrapAngle(f.yaw + step);
      game.turnLeft -= step;
      if (Math.abs(game.turnLeft) < 1e-4) game.turnLeft = 0;
    }
    const h = game.held;
    const speed = (game.shiftDown ? 45 : 15) * dt;
    const fz = (h.fwd ? 1 : 0) - (h.back ? 1 : 0);
    const fx = (h.right ? 1 : 0) - (h.left ? 1 : 0);
    // While free, h/l turn (no sideways walk) so you can look around.
    f.yaw = wrapAngle(f.yaw - fx * 1.6 * dt * (game.shiftDown ? 2 : 1));
    f.x += -Math.sin(f.yaw) * fz * speed;
    f.z += -Math.cos(f.yaw) * fz * speed;
    f.y = Math.max(game.world.height(f.x, f.z) + 1.5, f.y + ((h.up ? 1 : 0) - (h.down ? 1 : 0)) * speed);
    f.pitch = Math.max(FREE_PITCH[0], Math.min(FREE_PITCH[1], f.pitch + tiltStep(dt)));
    const half = game.map.half;
    f.x = Math.max(-half, Math.min(half, f.x));
    f.z = Math.max(-half, Math.min(half, f.z));
    cam = { x: f.x, y: f.y, z: f.z, yaw: f.yaw, pitch: f.pitch, fov: settings.get('fov') };
    renderer.setHeld(null);
  } else {
    renderer.hidePlayer(target.id);
    const inTank = target.tank != null;
    scoped = target.ads && inHands(target) === 'sr';
    cam = eyesOf(target);
    renderer.setHeld(inHands(target));
    // Their shots kick the gun as your own do (see 'shot').
    vm = { ads: target.ads ? 1 : 0, hide: scoped || inTank, bob: 0, kick: game.kick };
  }
  if (!auto && !game.sky) clearPips();
  show('scope', scoped);
  // In their hands as in yours: the gun's own sight while they aim.
  const aiming = !!target && target.ads;
  const sight = aiming && !scoped && target.tank == null ? renderer.adsStyle() : null;
  $('crosshair').dataset.mode = auto ? 'none' : game.free || game.sky || !target ? 'other' : sight ? `ads-${sight}` : aiming ? 'view' : 'normal';
  // The compass, markers and sound follow the camera. (Where the camera
  // is and looks is also what the map shows as your own view.)
  game.camPitch = cam.pitch;
  game.pos = { x: cam.x, y: cam.y - 1.6, z: cam.z };
  game.yaw = cam.yaw;
  game.pitch = cam.pitch;
  game.fov = cam.fov;
  game.kick = settings.get('bob') ? Math.max(0, game.kick - gone * 0.6) : 0;
  renderer.updateEffects(gone);
  renderer.render(cam, vm, small);
  sound.listener(cam.x, cam.y, cam.z, cam.yaw, cam.pitch || 0);
  if (vim.mode === 'map') drawMap();
}

function updateWatchHud() {
  const view = game.snaps.length ? game.snaps[game.snaps.length - 1].players : new Map();
  const t = game.follow != null ? view.get(game.follow) : null;
  const r = game.roster.get(game.myId);
  const voluntary = r && r.spectator;
  let line;
  const foe = t && t.alive ? opponentOf(t.id, view) : null;
  const kept = t && t.id === game.keep;
  const keys = kept ? 'n / N 別の選手 · :follow おまかせへ' : 'n / N 選手を切り替え';
  if (kept && awaited(view) && !game.free && !game.sky) line = `${nameOf(t.id)} の復活を待っています — a ${game.auto ? '選手の視点' : '自動カメラ'} · ${keys} · m マップ`;
  else if (game.auto && t && !game.free) {
    const rival = foe != null ? ` vs ${nameOf(foe)}` : '';
    line = `${kept ? '追い続ける' : '自動'}カメラ: ${nameOf(t.id)}${rival} — a 選手の視点 · ${keys} · o 自由視点 · O 空から · m マップ`;
  } else if (game.sky) line = '空からの視点 — hjkl 移動 · K/J 高さ · u/d 角度 · Shift で速く · , . 回転 · m マップ · n で選手を追う';
  else if (game.free || !t) line = '自由視点 — k/j 前後 · h/l 旋回 · K/J 上下 · u/d 見上げる・見下ろす · Shift で速く · O 空から · n で選手を追う · a 自動カメラ';
  else line = `${nameOf(t.id)} を${kept ? '追い続けて' : ''}観戦中 — a 自動カメラ · ${kept ? keys : 'n / N 切り替え'} · o 自由視点 · O 空から · m マップ`;
  const tail = game.replay ? '' : voluntary ? ' · :play で参加' : !game.respawnMode ? ' · 次のラウンドまで観戦' : '';
  setText($('watchbar'), line + tail);
  // The followed player's card.
  const card = $('followcard');
  show('followcard', !!t && !game.free && !game.sky);
  if (t && !game.free && !game.sky) {
    const rr = game.roster.get(t.id);
    const hpv = t.hp != null ? Math.max(0, Math.round(t.hp)) : null;
    // A fight: the other side's health too.
    const oid = foe;
    const o = oid != null ? view.get(oid) : null;
    const ohp = o && o.hp != null ? Math.max(0, Math.round(o.hp)) : null;
    const at = t.alive ? doing(t) : { what: game.respawnMode ? '復活待ち' : '脱落', how: '' };
    const key = `${t.id}|${hpv}|${at.what}|${at.how}|${rr ? `${rr.kills}/${rr.deaths}` : ''}|${oid}|${ohp}`;
    if (card.dataset.key !== key) {
      card.dataset.key = key;
      card.innerHTML =
        `<div class="titlebar"><span>${esc(nameOf(t.id))}${o ? ` vs ${esc(nameOf(oid))}` : ''}</span></div><div class="body">` +
        `<div class="hpbar big"><div style="width:${hpv ?? 0}%" class="${hpv != null && hpv <= 30 ? 'low' : ''}"></div></div>` +
        `<div class="row"><span>HP ${hpv ?? '?'}</span><span>${esc(at.what)}${at.how ? ` · ${at.how}` : ''}</span>` +
        `<span>${rr ? `${rr.kills} キル / ${rr.deaths} デス` : ''}</span></div>` +
        (o
          ? `<div class="foe"><span class="vsx">vs</span><b>${esc(nameOf(oid))}</b><span>HP ${ohp ?? '?'}</span>` +
            `<div class="hpbar big"><div style="width:${ohp ?? 0}%"></div></div></div>`
          : '') +
        `</div>`;
    }
  }
  // (A replay has what they carry, too: as in one's own bar.)
  const inv = t && t.alive && t.tank == null && t.inv;
  const gun = inv && t.gun && inHands(t) === t.gun && inv.guns.find((g) => g.gun === t.gun);
  setText($('tb-weapon'), t && (t.tank != null || t.gun) ? `${doing(t).what}${gun ? `  ${gun.ammo} / ${gun.reserve}` : ''}` : '観戦中');
  setText($('tb-items'), t ? `${nameOf(t.id)}${inv ? `  +${inv.medkits}  G${inv.grenades}` : ''}` : '—');
  reel.update(game.follow);
  const hp = t && t.hp != null ? Math.max(0, t.hp) : 0;
  $('hp-fill').style.width = `${hp}%`;
  $('hp-fill').classList.toggle('low', hp <= 30);
  setText($('hp-text'), t ? String(hp) : '—');
  setText($('tb-kd'), r ? `${r.kills} / ${r.deaths}` : '');
  setText($('tb-ping'), pingLabel());
  setText($('clock'), clockText());
  if (game.intermission != null) setText($('result-next'), resultNext());
  // (Through their eyes: as when one does it oneself.)
  const eyes = t && t.alive && eyesId() === t.id;
  const tank = eyes && t.tank != null ? game.tanks.find((q) => q.id === t.tank) : null;
  showProgress(!eyes ? null : tank ? { shell: tank.reload } : t);
  const rows = [...game.roster.values()].filter((x) => !x.spectator);
  const alive = rows.filter((x) => !x.out).length;
  const all = game.intermission != null && game.ranked ? game.ranked : rows.length;
  setText($('rank'), game.lobby ? `待機中 · ${rows.length} 人` : (game.respawnMode ? `${game.replay ? 'リプレイ' : '観戦中'} · ${all} 人` : `残り ${alive} 人 / ${all} 人`) + ringLine());
  for (const id of ['ringwarn', 'prompt', 'hull']) show(id, false);
}

/// The ring's state, as a second line under the rank.
function ringLine() {
  const r = game.ring;
  if (!r) return '';
  const n = (game.specs && game.specs.ring_radii && game.specs.ring_radii.length) || 5;
  if (r.t < 0) return `\nリング: 最終 (半径 ${Math.round(r.r)} m)`;
  return r.shrinking ? `\nリング縮小中 ${r.stage + 1}/${n} · あと ${fmtTime(r.t)}` : `\nリング ${r.stage + 1}/${n} · 縮小まで ${fmtTime(r.t)}`;
}

/// Which on-screen keys fit what is going on (touch.js: SCENES).
function touchScene() {
  const m = vim.mode;
  if (m === 'insert' || m === 'command') return 'typing';
  if (['menu', 'msg', 'form', 'inventory', 'map', 'theme', 'bench'].includes(m)) return m;
  if (!game.conn || !game.map) return 'menu';
  if (m === 'spectate' && !resultScrolls()) return game.free || game.sky ? 'fly' : 'watch';
  if (resultScrolls()) return 'results';
  if (document.body.classList.contains('dead')) return 'down';
  if (game.intermission != null || !game.alive) return 'wait';
  if (game.myTank != null) return 'tank';
  return tankInReach() ? 'boarding' : 'combat';
}

/// Bullet-drop marks on the SR reticle: where to put a target 100–400 m away
/// (the bullet falls ½·g·t² below the line of sight, t = distance / speed).
let holdoverKey = '';
function updateHoldover() {
  const el = $('holdover');
  const canvasH = $('view').clientHeight;
  const sr = game.specs && game.specs.guns.find((g) => g.id === 'sr');
  const speed = sr ? sr.muzzle_velocity : 850;
  const g = (game.specs && game.specs.gravity) || 9.81;
  const key = `${Math.round(game.fov * 10)}:${canvasH}:${speed}`;
  if (key === holdoverKey) return;
  holdoverKey = key;
  const half = Math.tan((game.fov * DEG) / 2);
  let html = '';
  let last = 0;
  for (const d of [100, 200, 300, 400]) {
    const t = d / speed;
    const drop = 0.5 * g * t * t;
    const px = (drop / d / half) * (canvasH / 2);
    // Only marks that can be told apart from the centre and each other
    // (at low power the drop is a few pixels: aim at the centre).
    if (px > canvasH * 0.33 || px < 6 || px - last < 10) continue;
    last = px;
    html += `<i style="top:${px.toFixed(1)}px"><b>${d / 100}</b></i>`;
  }
  el.innerHTML = html;
}

/// Marker over an enemy: 'spotted' (marked with *), 'seen' (in view), or null.
function markOf(id, p, now) {
  if (!p.alive) return null;
  const until = game.spotted.get(id);
  if (until && until > now) return 'spotted';
  if (until) game.spotted.delete(id);
  if (!settings.get('markers') || !game.world) return null;
  const dx = p.x - game.pos.x;
  const dz = p.z - game.pos.z;
  // (Those watching see them however far off, and looking down too, where
  // someone behind the camera may be in the picture.)
  if (!game.watching && (Math.hypot(dx, dz) > 150 || Math.abs(bearing(dx, dz, game.yaw)) > (game.fov * DEG) * 0.75)) return null;
  // Line of sight, checked a few times a second per enemy.
  const c = game.seen.get(id);
  if (c && now - c.t < 150) return c.v ? 'seen' : null;
  const eye = { x: game.pos.x, y: game.pos.y + eyeHeight(game.sneak), z: game.pos.z };
  const v = game.world.lineOfSight(eye, { x: p.x, y: p.y + (p.sneak ? 1.2 : 1.6), z: p.z });
  game.seen.set(id, { t: now, v });
  return v ? 'seen' : null;
}

let compassAt = 0;
/// The compass strip: headings, gunfire (red), footsteps (orange), marked (yellow).
function updateCompass(now) {
  const el = $('compass');
  const on = settings.get('compass') && !!game.map;
  el.classList.toggle('hidden', !on);
  if (!on || now - compassAt < 33) return;
  compassAt = now;
  const span = 100 * DEG; // half width in radians
  const pct = (a) => 50 - (a / span) * 50;
  let html = '';
  const heading = ((((-game.yaw / DEG) % 360) + 360) % 360);
  for (let d = 0; d < 360; d += 15) {
    const a = wrapAngle(-(d - heading) * DEG);
    if (Math.abs(a) > span) continue;
    const name = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[d];
    html += `<i class="tick${name ? ' big' : ''}" style="left:${pct(a)}%">${name || (d % 45 === 0 ? d : '')}</i>`;
  }
  game.shots = game.shots.filter((s) => matchNow() - s.t < 3500);
  const dot = (dx, dz, cls, label = '') => {
    const a = bearing(dx, dz, game.yaw);
    const edge = Math.abs(a) > span;
    const left = edge ? (a > 0 ? 0 : 100) : pct(a);
    html += `<b class="${cls}${edge ? ' edge' : ''}" style="left:${left}%">${label}</b>`;
  };
  for (const sh of game.shots) dot(sh.x - game.pos.x, sh.z - game.pos.z, 'shot');
  // Outside the ring: which way its middle is.
  if (game.ring && !game.watching && ringOutside() > 0) dot(game.ring.x - game.pos.x, game.ring.z - game.pos.z, 'ring', '◆');
  const snap = game.snaps[game.snaps.length - 1];
  if (snap) {
    for (const [id, p] of snap.players) {
      if (id === game.myId || !p.alive) continue;
      const dx = p.x - game.pos.x;
      const dz = p.z - game.pos.z;
      if (game.spotted.has(id)) dot(dx, dz, 'spot', '▼');
      else if (p.mv && !p.sneak && Math.hypot(dx, dz) < 35) dot(dx, dz, 'step');
    }
  }
  el.innerHTML = `<div class="strip">${html}</div><span class="hdg">${Math.round(heading)}°</span>`;
}

const PROGRESS = { shell: '砲弾を装填中', reload: 'リロード', heal: '回復中' };
/// How far a reload or a medkit has got ({ shell, reload, heal }: 0 to 1
/// each, less or left out when not at it; null: nothing).
function showProgress(at) {
  const kind = at && Object.keys(PROGRESS).find((k) => at[k] != null && at[k] >= 0);
  show('progress', !!kind);
  if (!kind) return;
  setText($('progress-title'), (word('progress') || {})[kind] || PROGRESS[kind]);
  $('progress-fill').style.width = `${Math.round(at[kind] * 100)}%`;
}

function updateHud() {
  const me = game.me;
  updateThemeHud(performance.now());
  show('watchbar', game.watching);
  if (game.watching || !me) {
    updateWatchHud();
    return;
  }
  const gun = heldGun();
  const sel = me.inv.sel;
  const tank = myTank();
  let weapon = '素手';
  if (tank) weapon = tank.reload >= 0 ? `戦車砲  装填中 ${Math.round(tank.reload * 100)}%` : '戦車砲  装填済み';
  else if (sel === 'medkit') weapon = `${ITEMS.medkit} × ${me.inv.medkits}`;
  else if (sel === 'grenade') weapon = `${ITEMS.grenade} × ${me.inv.grenades}`;
  else if (gun) weapon = `${gunName(gun.gun)}  ${gun.ammo} / ${gun.reserve}`;
  setText($('tb-weapon'), weapon);
  setText($('tb-items'), tank ? `戦車 HP ${Math.max(0, tank.hp)}` : `+${me.inv.medkits}  G${me.inv.grenades}${game.sneak ? '  スニーク' : ''}`);
  const hp = Math.max(0, me.hp);
  $('hp-fill').style.width = `${hp}%`;
  $('hp-fill').classList.toggle('low', hp <= 30);
  setText($('hp-text'), String(hp));
  const r = game.roster.get(game.myId);
  setText($('tb-kd'), r ? `${r.kills} / ${r.deaths}` : '');
  setText($('tb-ping'), pingLabel());
  setText($('clock'), game.range ? '∞' : clockText());
  if (game.intermission != null) setText($('result-next'), resultNext());

  showProgress(!game.alive ? null : tank ? { shell: tank.reload } : me);
  if (!game.alive && game.respawnMode) updateDeath(me.respawn);

  // Outside the ring: a warning that cannot be missed.
  const out = game.alive ? ringOutside() : -1;
  show('ringwarn', out > 0);
  if (out > 0) setText($('ringwarn-text'), word('ringwarn', Math.ceil(out), game.ring.dps) || `リングの外にいます — 円の中へ ${Math.ceil(out)} m (毎秒 −${game.ring.dps} HP)`);
  // What e would do here.
  const reach = tankInReach();
  const hint = tank ? (vim.mode === 'view' ? '' : 'e: 戦車を降りる · v: 砲を構える') : reach ? 'e: 戦車に乗る' : '';
  show('prompt', !!hint && game.alive && game.intermission == null && (vim.mode === 'normal' || vim.mode === 'view'));
  setText($('prompt'), hint);
  updateHull();

  // Rank (top right).
  if (game.range) {
    setText($('rank'), '射撃訓練場 · :q で終了');
    return;
  }
  setText($('rank'), rankLine() + ringLine());
}

/// Your place among those in the match, and who is first (unless that is
/// you and others, level).
function rankLine() {
  const rows = [...game.roster.values()].filter((r) => !r.spectator);
  const i = rows.findIndex((x) => x.id === game.myId);
  if (i < 0) return '';
  const at = places(rows, game.respawnMode);
  const mine = `${placeText(at[i])} / ${rows.length} 人`;
  const first = at.filter((p) => p.place === 1).length;
  if (first > 1 && at[i].place === 1) return mine;
  return `${mine} · 1 位 ${first > 1 ? `${first} 人` : rows[0].name} ${rows[0].kills}`;
}

/// Driving a tank: which way its hull points, from above, with the way you
/// look (and the gun points) up.
function updateHull() {
  const tank = game.tankView;
  const on = !!tank && game.alive && game.intermission == null;
  show('hull', on);
  if (on) $('hull-body').setAttribute('transform', `rotate(${(wrapAngle(game.yaw - tank.yaw) / DEG).toFixed(1)})`);
}

// ---------------------------------------------------------------- boot

const touch = new TouchPad($('touchpad'), settings, (ev) => {
  sound.wake();
  // While typing, the pad's Esc still cancels (phone keyboards have none).
  if (vim.mode === 'insert' || vim.mode === 'command') {
    if (ev.type === 'down' && ev.key === 'Escape') {
      if (vim.mode === 'insert') closeChat();
      else closeCommand();
    }
    return;
  }
  if (resultScroll(ev)) return;
  vim.key(ev);
});

// Buttons in the chat and command windows (touch screens: no Esc/Enter keys).
for (const [btn, fn] of [
  ['chat-send', () => submitChat()],
  ['chat-cancel', () => closeChat()],
  ['cmd-run', () => submitCommand()],
  ['cmd-cancel', () => closeCommand()],
]) {
  const el = $(btn);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    fn();
  });
  el.addEventListener('click', (e) => e.preventDefault());
}

// Phone keyboards send "Go"/"Send" as a form submission, not always as an
// Enter keydown.
$('cmdform').addEventListener('submit', (e) => {
  e.preventDefault();
  if (vim.mode === 'command') submitCommand();
});
$('chatform').addEventListener('submit', (e) => {
  e.preventDefault();
  if (vim.mode === 'insert') submitChat();
});

// The × of each window works as Esc there (on a touch screen).
const CLOSERS = {
  customwin: () => customCancel(),
  themewin: () => closeThemes(false),
  benchwin: () => closeBench(),
  cmdwin: () => closeCommand(),
  chatwin: () => closeChat(),
  msgwin: () => closeMsg(),
  inventory: () => vim.setMode('normal'),
  mapwin: () => vim.setMode('normal'),
};
for (const [id, fn] of Object.entries(CLOSERS)) {
  const x = document.querySelector(`#${id} .titlebar .x`);
  if (!x) continue;
  x.addEventListener('pointerdown', (e) => {
    // For fingers. A mouse is no use here either (it gets told so).
    if (e.pointerType === 'mouse' && !touch.active) return;
    e.preventDefault();
    e.stopPropagation();
    fn();
  });
}

// ?debug: expose the state for automated browser tests (nothing else changes).
if (new URLSearchParams(location.search).has('debug')) window.vimfps = { game, settings, profile, sourceText, importBundle, skins, bench, onMessage: (m) => onMessage(m), startPractice, addTextures, touch: () => touch.scene, sound, pipBudget };

/// Asks the host whose page this is what it is, and what it has set for
/// everyone. On any other page (GitHub Pages, file://) there is none: only
/// practice and :connect.
async function askHost() {
  if (location.protocol === 'file:' || location.hostname.endsWith('github.io')) return;
  const get = async (name) => {
    const res = await fetch(name, { cache: 'no-store' });
    return res.ok ? res.json() : null;
  };
  try {
    const [info, match] = await Promise.all([get('server-info.json'), get('match.json').catch(() => null)]);
    if (!info || !info.protocol) return;
    serverInfo = info;
    homeShared = (match && match.shared) || [];
  } catch {
    // None here.
  }
}

async function boot() {
  // The first picture is the host's if it sets one (it is not waited for
  // long: the menu comes first).
  const host = askHost();
  await Promise.race([host, new Promise((r) => setTimeout(r, 500))]);
  takeShared();
  applyTheme();
  showTitle();
  await host;
  takeShared();
  sayShared(false);
  // After server-info.json: it says whether the host serves a skin.
  loadLook();
  buildMenu();
  frames(frame);
}

boot();
