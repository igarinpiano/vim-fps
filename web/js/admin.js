// The admin page: what a host does through an evening of matches, in two
// screens. 準備 (rules, bots, everyone's screen, how to join) is there while
// people gather, モニター once the match is on; the match itself, who is in
// it and what happened stay on the right.
//
// Vim's keys and the mouse work the same things: the cursor is the
// browser's focus (Tab moves it too), every button says its key, and the
// line at the bottom holds the keys that mean something where the cursor
// is, as buttons. What is changed counts at once, and `u` takes it back.
//
// The connection opens with the admin key; the host refuses anything else.
// The key comes from the URL (#key=...), is kept for this tab only, and is
// taken out of the address bar at once (the page may be on a stream).

import { OPTIONS } from './settings.js';
import { THEMES, DEFAULT_THEME, findTheme } from './themes.js';
import { VERSION } from './version.js';
import { SHARED, candidates, fullName, inviteAi, optionOf } from './admincmd.js';
import { Row, rows, paintChips } from './adminform.js';
import { letter, meantKey } from './adminkeys.js';
import { $, S, SKILLS, own, keep, bots, byName, clamp, emit, esc, fmtTime, gunName, hpClass, label, nameOf, on, person, phase, pingClass, players, setText, urlPieces, waiting, watchers } from './adminstate.js';
import { Reader, WIRE } from './wire.js';
import { CAM, MAP, birdsEye, layoutTiles, setCam, startWatch, takeMap, toggleSolo, updateTiles, watchKey, watchMessage, watchState, watchTitle, wearTheme } from './adminwatch.js';

// ---------------------------------------------------------------- log on

const KEY_STORE = 'vimfps-admin-key';
let ws = null;
let key = null;
let refused = false;
let retry = null;

function keptKey(v) {
  try {
    if (v === undefined) return sessionStorage.getItem(KEY_STORE);
    if (v) sessionStorage.setItem(KEY_STORE, v);
    else sessionStorage.removeItem(KEY_STORE);
  } catch {
    // Private window: the key is only in memory.
  }
  return null;
}

function signIn(k) {
  key = k;
  refused = false;
  connect();
}

function showSignin(error) {
  $('desk').hidden = true;
  $('signin').hidden = false;
  $('signin-error').textContent = error || '';
  $('signin-key').focus();
}

function signOut() {
  keptKey(null);
  refused = true;
  key = null;
  if (ws) ws.close();
  ws = null;
  S.map = null;
  $('signin-key').value = '';
  showSignin('ログオフしました');
}

// ---------------------------------------------------------------- connection

function connect() {
  clearTimeout(retry);
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let sock;
  try {
    sock = new WebSocket(`${proto}//${location.host}/admin/ws`);
  } catch (e) {
    showSignin(`接続できません: ${e.message || e}`);
    return;
  }
  ws = sock;
  asked.length = 0;
  sent.clear();
  setLink('接続中…', false);
  sock.binaryType = 'arraybuffer';
  const reader = new Reader();
  sock.onopen = () => sock.send(JSON.stringify({ t: 'hello', key, wire: WIRE }));
  sock.onmessage = (ev) => {
    if (ws !== sock) return;
    let all;
    try {
      all = reader.read(ev.data);
    } catch {
      // (What comes after a piece that could not be read cannot be, either.)
      if (typeof ev.data !== 'string') sock.close();
      return;
    }
    for (const m of all) onMessage(m);
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    if (refused) return;
    if (!S.map) {
      showSignin('ホストに接続できません。ホストが動いているか、このページのアドレスを確かめてください');
      return;
    }
    setLink('切断。再接続中…', true);
    retry = setTimeout(connect, 2500);
  };
}

/// What was asked of the host and not answered yet, in order: it answers
/// each message once. `quiet`: the page has said it itself; `of`: the
/// changes it carries (see `expect`); `line`, the command as typed, and
/// `before`, what it may change.
const asked = [];

function send(msg, how = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    note('ホストにつながっていません', true);
    return false;
  }
  ws.send(JSON.stringify(msg));
  asked.push({ ...how, changes: (how.of || []).map((name) => sent.get(name)).filter(Boolean) });
  return true;
}

const command = (line, how = {}) => send({ t: 'command', line }, how);

function setLink(text, down) {
  setText($('link'), text);
  $('link').hidden = !text;
  $('link').classList.toggle('down', !!down);
}

function onMessage(m) {
  switch (m.t) {
    case 'admin_welcome':
      onWelcome(m);
      break;
    case 'admin_join':
      // (An address on the internet has come, or gone.)
      S.join = joinUrls(m);
      renderJoin();
      break;
    case 'admin_state':
      onState(m);
      break;
    case 'admin_reply':
      onReply(m);
      break;
    case 'roster':
      S.roster = new Map(m.players.map((p) => [p.id, p]));
      break;
    case 'kill': {
      watchMessage(m);
      const how = m.cause === 'grenade' ? 'グレネード' : m.cause === 'tank' ? '戦車' : m.cause === 'ring' ? 'リングの外' : esc(gunName(m.cause && m.cause.gun));
      const far = m.killer !== m.victim && m.dist ? ` ${Math.round(m.dist)} m` : '';
      log(m.killer === m.victim ? `<b>${esc(nameOf(m.victim))}</b> が倒れました <i>${how}</i>` : `<b>${esc(nameOf(m.killer))}</b> が ${esc(nameOf(m.victim))} を倒しました <i>${how}${m.head ? ' 頭' : ''}${far}</i>`, 'kill');
      break;
    }
    case 'chat':
      log(`<b>${esc(m.name)}</b> ${esc(m.text)}`, m.from === 0 ? 'mine' : 'chat');
      break;
    case 'sys':
      log(esc(m.text), 'sys');
      break;
    case 'match_end':
      log(m.ranking[0] ? `試合が終わりました。1 位は <b>${esc(m.ranking[0].name)}</b> (${m.ranking[0].kills} キル)` : '試合が終わりました', 'mine');
      break;
    default:
      watchMessage(m);
      break;
  }
}

function onReply(m) {
  if (!m.ok && !S.map) {
    // The key was refused.
    refused = true;
    keptKey(null);
    showSignin(m.text);
    return;
  }
  const how = asked.shift() || {};
  for (const c of how.changes || []) c.answered = true;
  if (m.ok && how.before) typed = { before: how.before, text: m.text };
  if (!m.text) return;
  if (m.text.includes('\n')) tell(`:${how.line || 'status'}`, m.text);
  else {
    if (!m.ok || !how.quiet) note(m.text, !m.ok);
    // The log is of the match (which the host tells everyone of), and of
    // what was typed.
    if (!m.ok || how.line) log(esc(m.text), m.ok ? 'mine' : 'err');
  }
}

function onWelcome(m) {
  keptKey(key);
  S.name = m.name;
  S.server = m.server;
  S.specs = m.specs;
  S.maxBots = m.max_bots || 500;
  S.join = joinUrls(m);
  setText($('stage-title'), `${m.server}${/[\x21-\x7e]$/.test(m.server) ? ' ' : ''}の管理`);
  setLink(m.version === VERSION ? '' : `ホストは v${m.version}、このページは v${VERSION}`, false);
  if (!S.map || S.map.seed !== m.map.seed) takeMap(m.map);
  renderJoin();
}

/// The addresses to join at: those the host knows, and the one this page
/// itself came by when it is another (a forwarded port).
function joinUrls(m) {
  const known = m.join || [];
  const here = /^(localhost|127\.|\[::1\])/.test(location.hostname) ? null : m.join_here !== undefined ? m.join_here && location.origin + m.join_here : `${location.origin}/`;
  const urls = known.filter((j) => j.reach !== 'local');
  if (here && !known.some((j) => j.url === here)) urls.push({ reach: 'page', url: here, qr: [] });
  return urls.length ? urls : known;
}

function onState(st) {
  const prev = S.state;
  S.state = st;
  // The state after an answer has the change in it.
  for (const [name, c] of sent) if (c.answered || performance.now() - c.at > 5000) sent.delete(name);
  if ($('desk').hidden) {
    // Now there is something to work with.
    $('signin').hidden = true;
    $('desk').hidden = false;
    goTab(st.phase === 'lobby' || st.phase === 'countdown' ? 'setup' : 'watch', true);
  }
  document.body.dataset.phase = st.phase;
  if (!prev || prev.phase !== st.phase) onPhase(st.phase, prev && prev.phase);
  if (S.sel != null && S.sel !== CAM && S.sel !== MAP && S.sel !== 'bots' && !person(S.sel)) S.sel = null;
  if (typed) rememberTyped();
  watchState(st, prev);
  renderAll();
}

/// The page goes with the match: setting up while people gather, watching
/// once it is on. Not away from what is being typed, nor from a monitor
/// that fills the screen (a room may be looking at it).
function onPhase(now, was) {
  if (!was) return;
  if (now === 'live') log('試合が始まりました', 'mine');
  if (now === 'lobby' && was !== 'countdown') log('待機に戻りました', 'mine');
  if (S.max || (typing() && $('setup').contains(document.activeElement))) return;
  else if (now === 'live' && was !== 'results') goTab('watch');
  else if (now === 'lobby') goTab('setup');
}

function renderAll() {
  if (!S.state) return;
  renderMatch();
  for (const r of made) r.render();
  // (An older host takes no AI players, or knows no terms for them.)
  for (const el of document.querySelectorAll('[data-row="ai"], #join-ai')) el.hidden = el.id ? !aiSkill() : aiSkill() == null;
  for (const el of document.querySelectorAll('[data-row="aimore"]')) el.hidden = aiRange() == null;
  for (const el of document.querySelectorAll('[data-row="replay"]')) el.hidden = replay() == null;
  renderCaptions();
  renderPeople();
  renderHints();
}

// ---------------------------------------------------------------- changes

/// What was changed here and has not come back in a state yet: name ->
/// { value, at, answered }. The page shows it at once.
const sent = new Map();

const current = (name, host) => (sent.has(name) ? sent.get(name).value : host);
const expect = (name, value) => sent.set(name, { value, at: performance.now(), answered: false });

/// Runs `act` once things have been quiet for a moment: a held button is
/// one change, not twenty.
const waitingFor = new Map();
function soon(name, act, ms = 300) {
  clearTimeout(waitingFor.get(name));
  waitingFor.set(
    name,
    setTimeout(() => {
      waitingFor.delete(name);
      act();
    }, ms),
  );
}

const undone = [];
const done = [];

/// A change that can be taken back. More of the same within a moment is one
/// change.
function remember(name, text, redo, undo) {
  const now = performance.now();
  const top = done[done.length - 1];
  if (top && top.name === name && now - top.at < 1500) Object.assign(top, { redo, at: now });
  else done.push({ name, redo, undo, at: now });
  if (done.length > 100) done.shift();
  undone.length = 0;
  note(text, false, true);
}

function takeBack(from, to, way, none) {
  const c = from.pop();
  if (!c) return note(none);
  c.at = 0;
  c[way]();
  to.push(c);
  for (const r of made) r.render();
  return note(way === 'undo' ? '元に戻しました。Ctrl-r でやり直せます' : 'やり直しました');
}
const undo = () => takeBack(done, undone, 'undo', '元に戻すものはありません');
const redo = () => takeBack(undone, done, 'redo', 'やり直すものはありません');

/// All that is set up, by name, and the way to put some of it back.
const setup = () => ({
  ...Object.fromEntries(RULE_KEYS.map((k) => [`rule.${k}`, rule(k)])),
  ...Object.fromEntries(SHARED.map((k) => [`shared.${k}`, sharedWord(k)])),
  mix: JSON.stringify(mix()),
  auto: auto(),
  order: order(),
  ai: aiSkill(),
  airange: aiRange(),
  aisee: aiSee(),
  replay: replay(),
});

function putBack(names, all) {
  const rules = {};
  for (const name of names) {
    const [kind, k] = name.split('.');
    if (kind === 'rule') rules[k] = all[name];
    else if (kind === 'shared') putShared(k, all[name]);
    else if (kind === 'mix') putMix(JSON.parse(all[name]));
    else if (kind === 'auto') putAuto(all[name]);
    else if (kind === 'ai') putAi(all[name]);
    else if (kind === 'airange') putAiRange(all[name]);
    else if (kind === 'aisee') putAiSee(all[name]);
    else if (kind === 'replay') putReplay(all[name]);
    else putOrder(all[name]);
  }
  if (Object.keys(rules).length) putRules(rules);
}

/// A line typed at `:` may change any of it. What it has changed is seen in
/// the state that follows the answer: { before, text }.
let typed = null;

function rememberTyped() {
  const { before, text } = typed;
  typed = null;
  const after = setup();
  const names = Object.keys(after).filter((k) => after[k] !== before[k]);
  if (names.length) remember(`typed ${performance.now()}`, text, () => putBack(names, after), () => putBack(names, before));
}

// The rules: of the match about to start, or (during one) of the next.

const RULE_KEYS = ['time_limit', 'frag_limit', 'respawn', 'ring', 'tanks'];
const rule = (k) => current(`rule.${k}`, S.state ? S.state.next[k] : null);

function putRules(patch) {
  for (const [k, v] of Object.entries(patch)) expect(`rule.${k}`, v);
  soon('rules', () => {
    const settings = { ...S.state.next, bots: mix().reduce((a, n) => a + n, 0) };
    for (const k of RULE_KEYS) settings[k] = rule(k);
    send({ t: 'settings', settings, relevel: false }, { quiet: true, of: RULE_KEYS.map((k) => `rule.${k}`) });
  });
}

function setRule(k, v, text) {
  const was = rule(k);
  putRules({ [k]: v });
  remember(`rule.${k}`, text, () => putRules({ [k]: v }), () => putRules({ [k]: was }));
}

// The bots: how many of each skill.

function mix() {
  const st = S.state;
  let host = st && st.bot_mix;
  if (!host || host.length !== 5) {
    host = [0, 0, 0, 0, 0];
    for (const b of bots()) host[(b.level || 3) - 1] += 1;
  }
  return JSON.parse(current('mix', JSON.stringify(host)));
}

function putMix(counts) {
  expect('mix', JSON.stringify(counts));
  soon('mix', () => send({ t: 'bot_mix', counts: mix() }, { quiet: true, of: ['mix'] }));
}

function setMix(counts, text, name = 'mix') {
  const was = mix();
  putMix(counts);
  remember(name, text, () => putMix(counts), () => putMix(was));
}

function setSkill(level, n) {
  const counts = mix();
  const others = counts.reduce((a, c, i) => a + (i === level - 1 ? 0 : c), 0);
  counts[level - 1] = clamp(n, 0, S.maxBots - others);
  setMix(counts, `「${SKILLS[level - 1]}」の bot を ${counts[level - 1]} 体にしました`, `mix.${level}`);
}

const order = () => current('order', (S.state && S.state.bot_order) || 'strong');

function putOrder(v) {
  expect('order', v);
  send({ t: 'bot_order', order: v }, { quiet: true, of: ['order'] });
}

const auto = () => current('auto', !!(S.state && S.state.auto));

function putAuto(v) {
  expect('auto', v);
  send({ t: 'auto', on: v }, { quiet: true, of: ['auto'] });
}

/// Whether each match goes into a file on the host. Null: this host does not
/// know how.
const replay = () => current('replay', S.state && S.state.replay != null ? S.state.replay : null);

function putReplay(v) {
  if (v == null) return;
  expect('replay', v);
  command(`replay ${v ? 'on' : 'off'}`, { quiet: true, of: ['replay'] });
}

// AI players (over MCP): how good their hands are, 0: none are let in, null:
// this host does not know them.

const aiSkill = () => current('ai', S.state && S.state.ai_skill != null ? S.state.ai_skill : null);

function putAi(v) {
  if (v == null) return;
  expect('ai', v);
  soon('ai', () => command(`ai ${aiSkill() || 'off'}`, { quiet: true, of: ['ai'] }));
}

/// How far off there are hints of enemies for them (m), and what they are
/// given: both, picture or text. Null: likewise.
const aiRange = () => current('airange', S.state && S.state.ai_range != null ? S.state.ai_range : null);
const aiSee = () => current('aisee', (S.state && S.state.ai_see) || null);

function putAiRange(v) {
  if (v == null) return;
  expect('airange', v);
  soon('airange', () => command(`ai range ${aiRange()}`, { quiet: true, of: ['airange'] }));
}

function putAiSee(v) {
  if (v == null) return;
  expect('aisee', v);
  soon('aisee', () => command(`ai see ${aiSee()}`, { quiet: true, of: ['aisee'] }));
}

// What everyone's screen has from the host: words of :set (settings.js).

const sharedWord = (k) => current(`shared.${k}`, ((S.state && S.state.shared) || []).find((w) => optionOf(w) === k) || null);
const shared = () => SHARED.map(sharedWord).filter(Boolean);

function putShared(k, word, ms = 0) {
  expect(`shared.${k}`, word);
  soon(`shared.${k}`, () => command(`set ${sharedWord(k) || `${k}&`}`, { quiet: true, of: [`shared.${k}`] }), ms);
}

function setShared(k, word, text, ms) {
  const was = sharedWord(k);
  if (word === was) return;
  putShared(k, word, ms);
  remember(`shared.${k}`, text, () => putShared(k, word), () => putShared(k, was));
}

// ---------------------------------------------------------------- the rows

const YES_NO = [[true, 'あり'], [false, 'なし']];

const rulesDefs = [
  { id: 'time', label: '時間', kind: 'number', unit: '分', min: 1, max: 120, get: () => rule('time_limit'), set: (v) => setRule('time_limit', v, `時間を ${v} 分にしました`) },
  {
    id: 'frags',
    label: '終了キル数',
    kind: 'number',
    unit: 'キル',
    min: 1,
    max: 999,
    get: () => rule('frag_limit'),
    set: (v) => setRule('frag_limit', v, `${v} キルで終わるようにしました`),
    off: () => (rule('respawn') === false ? '復活なしでは、最後の 1 人になるまで続きます' : ''),
  },
  { id: 'respawn', label: '復活', kind: 'choice', options: YES_NO, get: () => rule('respawn'), set: (v) => setRule('respawn', v, v ? '倒されても復活するようにしました' : '復活なしにしました。最後の 1 人が勝ちです') },
  { id: 'ring', label: 'リング', kind: 'choice', options: YES_NO, get: () => rule('ring'), set: (v) => setRule('ring', v, `リングを${v ? 'あり' : 'なし'}にしました`) },
  { id: 'tanks', label: '戦車', kind: 'choice', options: YES_NO, get: () => rule('tanks'), set: (v) => setRule('tanks', v, `戦車を${v ? 'あり' : 'なし'}にしました`) },
];

const ORDERS = [['strong', '強い順'], ['weak', '弱い順'], ['random', 'ばらばら']];
const botDefs = [
  // Strongest first, as the numbers are usually thought of.
  ...[5, 4, 3, 2, 1].map((level) => ({ id: `bot${level}`, label: SKILLS[level - 1], kind: 'number', unit: '体', min: 0, max: 500, get: () => mix()[level - 1], set: (n) => setSkill(level, n) })),
  {
    id: 'order',
    label: '番号',
    title: 'bot-1、bot-2 … の振り方。試合中に変えた分は、次の試合から',
    kind: 'choice',
    options: ORDERS,
    get: order,
    set: (v) => {
      const was = order();
      putOrder(v);
      remember('order', `bot の番号を${ORDERS.find(([o]) => o === v)[1]}に振ります`, () => putOrder(v), () => putOrder(was));
    },
  },
  {
    id: 'ai',
    label: 'AI の腕前',
    title: 'MCP でつなぐ AI の参加者 (Claude Code や Muse など) の、反応と狙いの速さ・正確さ。1 とても弱い 〜 5 とても強い (作戦は AI が考えます)。なし: 参加させない',
    kind: 'choice',
    options: [[0, 'なし'], ...[1, 2, 3, 4, 5].map((l) => [l, String(l)])],
    get: () => aiSkill() ?? 0,
    set: (v) => {
      const was = aiSkill();
      putAi(v);
      remember('ai', v ? `AI の腕前を ${v} (${SKILLS[v - 1]}) にしました` : 'AI は新しく参加できないようにしました', () => putAi(v), () => putAi(was));
    },
  },
  {
    id: 'aimore',
    label: 'AI の詳細設定',
    title: 'AI の参加者に、敵の手がかりを何メートルまで出すか。画像とテキストのどちらを渡すか',
    kind: 'button',
    text: () => '開く…',
    run: () => openAiTerms(),
  },
];

/// As far as anybody is seen: there are hints of everyone (ai::ALL_IN_SIGHT).
/// And what goes unless the host says otherwise (ai::DEFAULT_RANGE).
const AI_FAR = 250;
const AI_USUAL = 10;
const AI_SEE = [['both', '両方'], ['picture', '画像のみ'], ['text', 'テキストのみ']];

/// What is not for every day: in a window of its own (openAiTerms). `about`:
/// what it does, written under it.
const aiDefs = [
  {
    id: 'airange',
    label: '手がかりの距離',
    kind: 'number',
    unit: 'm',
    min: 0,
    max: AI_FAR,
    get: () => aiRange() ?? AI_FAR,
    set: (v) => {
      const was = aiRange();
      const text = v >= AI_FAR ? 'AI に、見える敵すべての手がかりを出します' : v ? `AI には、${v} m までの敵の手がかりを出します` : 'AI に、敵の手がかりを出しません';
      putAiRange(v);
      remember('airange', text, () => putAiRange(v), () => putAiRange(was));
    },
    about: () => `この距離の中の敵だけ、AI に教えます (文字・赤い ▼・地図・銃声の方角)。体も自動で戦います。もっと遠い敵は、AI が画像の中から自分で見つけます。\n短いほど、AI の実力が順位に出ます。初期値は ${AI_USUAL} m。${AI_FAR} m で、見える敵すべてを教えます。`,
  },
  {
    id: 'aisee',
    label: 'AI に渡すもの',
    kind: 'choice',
    options: AI_SEE,
    get: () => aiSee() || 'both',
    set: (v) => {
      const was = aiSee();
      putAiSee(v);
      remember('aisee', `AI に渡すもの: ${AI_SEE.find(([o]) => o === v)[1]}`, () => putAiSee(v), () => putAiSee(was));
    },
    about: () => '試合のようすを、画像で渡すか、テキストで渡すか。禁止したほうを AI が頼むと、そのことを答えます。\n見る力を比べるなら、画像のみ。',
  },
];

const EACH = '各自';
/// Each their own, on for everyone, or off for everyone.
const threeWay = (id, label, title) => ({
  id,
  label,
  title: title || OPTIONS[id].desc,
  kind: 'choice',
  options: [[null, EACH], [true, 'あり'], [false, 'なし']],
  get: () => {
    const w = sharedWord(id);
    return w == null ? null : !/^no|=off$/.test(w);
  },
  set: (v) => setShared(id, v == null ? null : OPTIONS[id].type === 'bool' ? `${v ? '' : 'no'}${id}` : `${id}=${v ? 'on' : 'off'}`, v == null ? `${label}は、それぞれの設定に戻しました` : `全員の${label}を${v ? 'あり' : 'なし'}にしました`),
});
const themeNow = () => findTheme((sharedWord('theme') || '').slice(6));

const lookDefs = [
  {
    id: 'theme',
    label: 'テーマ',
    kind: 'list',
    text: () => (themeNow() ? themeNow().title : EACH),
    chips: () => themeNow() && themeNow().chips,
    get: () => sharedWord('theme'),
    step: (n) => {
      const list = [null, ...THEMES];
      const at = list.indexOf(themeNow());
      // (Going past one after the other is not for everybody to see.)
      setTheme(list[(((at + n) % list.length) + list.length) % list.length], 700);
    },
    open: () =>
      pick({
        title: '全員のテーマ',
        lead: '参加者全員の画面と効果音が、すぐに変わります。',
        items: [{ value: null, label: EACH, sub: 'それぞれが選んだテーマのまま' }, ...THEMES.map(themeItem)],
        value: themeNow() ? themeNow().name : null,
        done: (v) => setTheme(findTheme(v)),
      }),
  },
  {
    id: 'userskin',
    label: '各自のスキン',
    title: '参加者が自分で入れたスキンと :texture の画像。使わせないと、見た目も効果音もそろいます',
    kind: 'choice',
    options: [[true, '使える'], [false, '使わない']],
    get: () => sharedWord('userskin') !== 'nouserskin' && !themeNow(),
    set: (v) => setShared('userskin', v ? null : 'nouserskin', v ? '各自のスキンを使えるようにしました' : '各自のスキンを使わないようにしました'),
    off: () => (themeNow() ? 'テーマをそろえている間は使いません' : ''),
  },
  {
    id: 'fov',
    label: '視野角',
    title: OPTIONS.fov.desc,
    kind: 'number',
    unit: '度',
    min: OPTIONS.fov.min,
    max: OPTIONS.fov.max,
    none: EACH,
    from: OPTIONS.fov.def,
    get: () => (sharedWord('fov') ? Number(sharedWord('fov').slice(4)) : null),
    set: (v) => setShared('fov', v == null ? null : `fov=${v}`, v == null ? '視野角は、それぞれの設定に戻しました' : `全員の視野角を ${v} 度にしました`, 300),
  },
  threeWay('minimap', 'ミニマップ', 'テーマに関係なく、いつも出すか、出さないか'),
  threeWay('compass', 'コンパス'),
  threeWay('markers', '敵の印 ▼'),
  threeWay('nameplates', '頭上の名前'),
  threeWay('hpbars', '体力ゲージ'),
  {
    id: 'more',
    label: 'ほかの設定',
    title: '照準の速さなど。:set で、ゲームと同じ書き方',
    kind: 'button',
    text: () => {
      const more = shared().filter((w) => !lookDefs.some((d) => d.id === optionOf(w)));
      return more.length ? more.join('  ') : '追加…';
    },
    run: () => openCommand('set '),
  },
];

function setTheme(t, ms) {
  setShared('theme', t ? `theme=${t.name}` : null, t ? `全員のテーマを「${t.title}」にしました` : 'テーマは、それぞれの設定に戻しました', ms);
}

const matchDefs = [
  {
    id: 'countdown',
    label: '秒読み',
    kind: 'number',
    unit: '秒',
    min: 0,
    max: 60,
    get: () => own.countdown,
    set: (v) => {
      const was = own.countdown;
      keep('countdown', v);
      remember('countdown', v ? `秒読みを ${v} 秒にしました` : '秒読みなしで始めるようにしました', () => keep('countdown', v), () => keep('countdown', was));
    },
  },
  {
    id: 'auto',
    label: '結果のあと',
    kind: 'choice',
    options: [[false, '待機に戻る'], [true, '次の試合へ']],
    get: auto,
    set: (v) => {
      const was = auto();
      putAuto(v);
      remember('auto', v ? '結果のあと、自動で次の試合を始めます' : '結果のあと、待機に戻ります', () => putAuto(v), () => putAuto(was));
    },
  },
  {
    id: 'replay',
    label: 'リプレイ',
    title: '試合ごとに、ホストのパソコンへファイルで保存します。ゲームのページに落とすと再生できます。試合中に変えると、そこからです',
    kind: 'choice',
    options: [[false, '保存しない'], [true, '保存する']],
    get: () => !!replay(),
    set: (v) => {
      const was = !!replay();
      putReplay(v);
      remember('replay', v ? '試合ごとに、リプレイをホストに保存します' : 'リプレイは保存しません', () => putReplay(v), () => putReplay(was));
    },
  },
];

/// Every row of the page, and those in the window for the AI players' terms.
let made = [];
let aiRows = [];

function makeRows() {
  made = [
    ...rows($('rules-rows'), rulesDefs),
    ...rows($('bots-rows'), botDefs),
    ...rows($('look-rows'), lookDefs),
    ...rows($('match-rows'), matchDefs),
  ];
  aiRows = aiDefs.map((d) => new Row(d));
  made.push(...aiRows);
}

/// The words over the groups.
function renderCaptions() {
  setText($('rules-cap'), waiting() ? 'この試合のルール' : '次の試合のルール');
  const n = mix().reduce((a, c) => a + c, 0);
  setText($('bots-cap'), n ? `bot ${n} 体` : 'bot');
  $('bots-none').hidden = !n;
  setText($('bots-note'), n > 150 ? '遅いパソコンでは試合がゆっくりになることがあります (vimfps bench で測れます)' : '');
  $('g-look').classList.toggle('old', !S.state.shared);
}

// ---------------------------------------------------------------- how to join

const REACH = { internet: 'インターネットから', lan: '同じネットワークから', local: 'このパソコンから', page: 'このページと同じアドレス' };
let qrOf = 0;

/// `http://192.168.1.5:7777/#pw=abc` without what is after the address: a
/// password is not for the screen.
const plainUrl = (url) => url.replace(/\/(#.*)?$/, '');

/// An address to read, without http://. The style sizes it by how long it
/// is, and its longest piece.
function urlInto(el, url) {
  const text = plainUrl(url).replace(/^https?:\/\//, '');
  const parts = urlPieces(text);
  el.innerHTML = parts.map(esc).join('<wbr>');
  el.style.setProperty('--len', text.length);
  el.style.setProperty('--word', Math.max(...parts.map((p) => p.length)));
}

function renderJoin() {
  const box = $('join-rows');
  box.innerHTML = '';
  $('join-none').hidden = S.join.length > 0;
  $('join-lead').hidden = !S.join.length;
  S.join.forEach((j, i) => {
    const row = document.createElement('div');
    row.className = 'joinrow stop';
    row.tabIndex = 0;
    row._enter = () => copyUrl(i);
    row.innerHTML = `<span class="reach">${REACH[j.reach] || ''}</span><b class="url"></b><button type="button" class="xpbtn" tabindex="-1">コピー(<u>y</u>)</button>`;
    urlInto(row.querySelector('.url'), j.url);
    row.querySelector('button').addEventListener('click', () => copyUrl(i));
    row.addEventListener('focus', () => showQr(i));
    box.append(row);
  });
  setText($('join-pw'), S.join.some(secret) ? '合言葉は、コピーした URL と QR に入っています。' : '');
  if (S.join.length) box.append(aiRow());
  showQr(0);
}

/// For an AI to play: what to tell it, to copy.
function aiRow() {
  const row = document.createElement('div');
  row.id = 'join-ai';
  row.className = 'joinrow stop';
  row.tabIndex = 0;
  row.hidden = true;
  row.title = 'Claude Code や Muse など、MCP につなげる AI に貼り付けると、この試合に参加して遊びます';
  row._enter = copyInvite;
  row.innerHTML = '<span class="reach">AI に遊んでもらう</span><button type="button" class="xpbtn" tabindex="-1">案内をコピー</button>';
  row.querySelector('button').addEventListener('click', copyInvite);
  return row;
}

async function copyInvite() {
  const j = S.join[0];
  if (!j) return note('参加用の URL は、ホストの端末に出ています', true);
  const text = inviteAi(j.url);
  if (!(await copy(text))) return tell('AI への案内', text);
  return note(j.reach === 'internet' ? 'AI への案内をコピーしました。AI との会話に貼り付けてください' : 'AI への案内をコピーしました (同じネットワークかこのパソコンで動く AI 用。Muse などは --tunnel で)');
}

/// Whether the address has the password in it: then its code is shown only
/// when asked for (the page may be on a stream).
const secret = (j) => j.url.includes('#pw=');

function showQr(i) {
  qrOf = i;
  const j = S.join[i];
  const coded = (q) => !!(q && q.qr && q.qr.length);
  const has = coded(j);
  $('qr').hidden = !has;
  $('joinbox').classList.toggle('none', !S.join.some(coded));
  $('joinbox').classList.toggle('veiled', has && secret(j));
  if (has && !secret(j)) paintQr($('qr').querySelector('canvas'), j.qr);
}

/// A QR code, with the margin that readers want around it.
function paintQr(canvas, code) {
  const n = code.length + 8;
  const px = Math.max(1, Math.floor(1024 / n));
  canvas.width = canvas.height = n * px;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  code.forEach((line, y) => {
    for (let x = 0; x < line.length; x++) if (line[x] === '1') ctx.fillRect((x + 4) * px, (y + 4) * px, px, px);
  });
}

async function copyUrl(i = qrOf) {
  const j = S.join[i];
  if (!j) return note('参加用の URL は、ホストの端末に出ています');
  if (await copy(j.url)) return note(`URL をコピーしました: ${plainUrl(j.url)}`);
  return tell('参加用の URL', j.url);
}

/// Into the clipboard; on a page that is not secure (http on the network)
/// the old way, which is still there.
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.cssText = 'position: fixed; opacity: 0';
    const back = document.activeElement;
    document.body.append(el);
    el.select();
    const done = document.execCommand('copy');
    el.remove();
    if (back) back.focus();
    return done;
  }
}

/// The code for a room, and its address under it: as large as the window has
/// room for with both in sight.
function bigQr() {
  const j = S.join[qrOf];
  if (!j || !j.qr || !j.qr.length) {
    note('この URL の QR はありません', true);
    return;
  }
  const c = document.createElement('canvas');
  paintQr(c, j.qr);
  const url = document.createElement('p');
  url.className = 'bigurl';
  urlInto(url, j.url);
  const box = document.createElement('div');
  box.className = 'bigqr';
  box.append(c, url);
  dialog({ title: '参加のしかた', body: box, cls: 'code', buttons: [{ label: '閉じる', key: 'Enter' }] });
}

// ---------------------------------------------------------------- the match

/// Where the time goes while something else covers the match.
const whens = [...document.querySelectorAll('.when')];
const PHASES = { lobby: '待機中', countdown: 'まもなく開始', live: '試合中', results: '結果' };

function renderMatch() {
  const st = S.state;
  const ph = st.phase;
  const now = st.settings;
  const total = now.time_limit * 60;
  const [clock, part] = {
    lobby: [fmtTime(rule('time_limit') * 60), 1],
    countdown: [`${st.countdown ?? 0}`, (st.countdown ?? 0) / Math.max(1, own.countdown)],
    live: [fmtTime(st.left), st.left / Math.max(1, total)],
    results: [`${Math.ceil(st.intermission ?? 0)}`, (st.intermission ?? 0) / 10],
  }[ph] || ['--:--', 0];
  setText($('phase-name'), PHASES[ph] || ph);
  setText($('phase-clock'), clock);
  $('phase-clock').classList.toggle('low', ph === 'live' && st.left <= 60);
  $('phase-bar').firstElementChild.style.width = `${clamp(part, 0, 1) * 100}%`;
  const go = { lobby: '試合を開始', countdown: '開始を取り消す', live: '試合を終える', results: '次の試合を開始' }[ph];
  setText($('go-text'), go || '');
  $('go').dataset.does = { countdown: 'cancel', live: 'end' }[ph] || 'start';
  const people = players().filter((p) => !p.bot).length;
  setText(
    $('phase-note'),
    ph === 'lobby'
      ? people || bots().length
        ? ''
        : 'まだ誰もいません'
      : ph === 'live'
        ? `${now.respawn ? `${now.frag_limit} キルで終わり` : '最後の 1 人が勝ち'}${now.ring ? '、リングあり' : ''}`
        : ph === 'results'
          ? st.auto
            ? 'このあと、次の試合が始まります'
            : 'このあと、待機に戻ります'
          : '',
  );
  $('to-lobby').hidden = ph !== 'results';
  $('match-rows').classList.toggle('on', ph === 'live' || ph === 'countdown');
  for (const el of whens) setText(el, `${PHASES[ph] || ''} ${clock}`);
  const solo = watchTitle();
  document.title = `${PHASES[ph] || ''} ${clock}  ${S.server}`;
  setText($('max-title'), `${PHASES[ph] || ''} ${clock}${solo ? `  ${solo}` : ''}`);
}

/// The one large button (S).
function go() {
  switch (phase()) {
    case 'countdown':
      return send({ t: 'cancel' });
    case 'live':
      return askEnd();
    case 'lobby':
    case 'results':
      return send({ t: 'start', countdown: own.countdown });
    default:
      return false;
  }
}

/// Ways out of a match, as one leaves Windows.
function askEnd() {
  const choice = (cls, label, k, what) => ({ cls, label, key: k, run: () => send({ t: what }) });
  dialog({
    title: '試合を終える',
    cls: 'power',
    text: 'どう終わりますか？',
    buttons: [choice('stop', '結果を出して終える', 'e', 'end'), choice('wait', '結果を出さずに終える', 'x', 'lobby')],
    esc: '試合を続ける',
  });
}

// ---------------------------------------------------------------- the people

/// Letters of the name looked for (`/`).
let find = '';
/// Before a match the bots are one line, unless opened.
let botsOpen = false;

/// Who is in the list now, in its order: ids, and 'bots' for the line that
/// stands for all of them.
function listed() {
  const has = (p) => !find || p.name.toLowerCase().includes(find.toLowerCase());
  if (!waiting()) return [...players().filter(has).map((p) => p.id), ...watchers().filter(has).map((p) => p.id)];
  const people = players().filter((p) => !p.bot && has(p));
  const others = bots().filter(has).sort((a, b) => byName.compare(a.name, b.name) || a.id - b.id);
  return [...people.map((p) => p.id), ...watchers().filter(has).map((p) => p.id), ...(others.length && !find ? ['bots'] : []), ...(botsOpen || find ? others.map((p) => p.id) : [])];
}

const personRows = new Map();

function personRow(id) {
  let tr = personRows.get(id);
  if (!tr) {
    tr = document.createElement('tr');
    tr.dataset.id = id;
    tr.setAttribute('role', 'option');
    tr.innerHTML = '<td class="rank"></td><td class="name"></td><td class="hp"><span class="xpbar"><div></div></span><b></b></td><td class="n k"></td><td class="n d"></td><td class="ping"></td>';
    personRows.set(id, tr);
  }
  return tr;
}

function renderPeople() {
  const ids = listed();
  const body = $('people').tBodies[0];
  const before = waiting();
  $('people').classList.toggle('before', before);
  const ranked = new Map(players().map((p, i) => [p.id, i + 1]));
  ids.forEach((id) => {
    const tr = personRow(id);
    const [rank, name, hp, k, d, ping] = tr.children;
    const picked = id === S.sel;
    tr.classList.toggle('sel', picked);
    tr.setAttribute('aria-selected', picked ? 'true' : 'false');
    if (id === 'bots') {
      tr.className = `fold${picked ? ' sel' : ''}`;
      setText(rank, botsOpen ? '−' : '+');
      setText(name, `bot ${bots().length} 体`);
      return;
    }
    const p = person(id);
    if (!p) return;
    tr.classList.toggle('bot', !!p.bot);
    tr.classList.toggle('away', p.spectator || (!before && !p.alive));
    setText(rank, p.spectator || before ? '' : String(ranked.get(id) ?? 0));
    setText(name, label(p));
    const n = p.alive ? Math.max(0, Math.round(p.hp)) : 0;
    hp.classList.toggle('out', before || p.spectator || !p.alive);
    hp.firstChild.firstChild.style.width = `${n}%`;
    hp.firstChild.className = `xpbar ${hpClass(n)}`;
    setText(hp.lastChild, p.spectator ? '観戦' : before ? '' : p.alive ? String(n) : S.state.settings.respawn ? '復活待ち' : '敗退');
    setText(k, p.spectator ? '' : String(p.kills));
    setText(d, p.spectator ? '' : String(p.deaths));
    setText(ping, p.bot ? SKILLS[current(`level.${p.id}`, p.level || 3) - 1] : p.ping != null && !p.ai ? `${p.ping} ms` : '');
    ping.className = `ping ${pingClass(p.ping)}`;
  });
  // Only what is out of its place moves.
  ids.forEach((id, i) => {
    const tr = personRow(id);
    if (body.children[i] !== tr) body.insertBefore(tr, body.children[i] || null);
  });
  while (body.children.length > ids.length) {
    personRows.delete(numberOr(body.lastChild.dataset.id));
    body.lastChild.remove();
  }
  const people = players().filter((p) => !p.bot).length;
  const n = watchers().length;
  setText($('people-title'), `参加者 ${people} 人`);
  setText($('people-more'), [n && `観戦 ${n} 人`, !before && bots().length && `bot ${bots().length} 体`].filter(Boolean).join('、'));
  $('people-empty').hidden = ids.length > 0;
  setText($('people-empty'), find ? `「${find}」に合う人はいません` : '参加した人が、ここに並びます。「参加のしかた」の URL を開いてもらってください');
  const p = person(S.sel);
  setText($('who'), p ? p.name : '');
  $('acts').hidden = !p;
  if (!p) return;
  $('a-solo').hidden = before || p.spectator;
  $('a-watch').hidden = p.bot || p.spectator;
  $('a-kick').hidden = p.bot;
  $('a-skill').hidden = !p.bot;
  if (p.bot) setText($('a-level'), SKILLS[current(`level.${p.id}`, p.level || 3) - 1]);
}

const numberOr = (v) => (/^\d+$/.test(v) ? Number(v) : v);

function select(id) {
  S.sel = id;
  renderPeople();
  updateTiles();
  const tr = personRows.get(id);
  if (tr && tr.isConnected) tr.scrollIntoView({ block: 'nearest' });
  renderHints();
}

function movePerson(d) {
  const ids = listed();
  if (!ids.length) return false;
  const i = ids.indexOf(S.sel);
  if (i < 0) {
    select(ids[d > 0 ? 0 : ids.length - 1]);
    return true;
  }
  const j = clamp(i + d, 0, ids.length - 1);
  if (j === i) return false;
  select(ids[j]);
  return true;
}

function kick() {
  const p = person(S.sel);
  if (!p) return note('先に、参加者の表で人を選んでください', true);
  if (p.bot) return note('bot は、準備の「bot」で数を減らします', true);
  return dialog({
    title: '退出させる',
    text: `${p.name} を退出させますか？\nもう一度参加することはできます。`,
    buttons: [{ label: '退出させる', key: 'y', run: () => send({ t: 'kick', id: p.id }) }],
    esc: 'やめる',
  });
}

function toWatch() {
  const p = person(S.sel);
  if (!p) return note('先に、参加者の表で人を選んでください', true);
  if (p.bot || p.spectator) return note(p.bot ? 'bot は観戦に回せません' : `${p.name} は、もう観戦しています`, true);
  return send({ t: 'spectate', id: p.id });
}

function stepSkill(d) {
  const p = person(S.sel);
  if (!p || !p.bot) return;
  const { id } = p;
  const was = current(`level.${id}`, p.level || 3);
  const level = clamp(was + d, 1, 5);
  if (level === was) return;
  const put = (v) => {
    expect(`level.${id}`, v);
    send({ t: 'bot_level', id, level: v }, { quiet: true, of: [`level.${id}`] });
  };
  put(level);
  remember(`level.${id}`, `${p.name} を「${SKILLS[level - 1]}」にしました`, () => put(level), () => put(was));
  renderPeople();
}

/// Their view, alone on the monitor.
function seePerson() {
  const p = person(S.sel);
  if (S.sel === 'bots') {
    botsOpen = !botsOpen;
    renderPeople();
    return;
  }
  if (!p || p.spectator) return;
  if (waiting()) {
    note('視点は、試合が始まってから見られます');
    return;
  }
  S.solo = null;
  goTab('watch');
  toggleSolo(p.id);
}

function setFind(text) {
  find = text.trim();
  renderPeople();
  const ids = listed();
  if (find && ids.length && !ids.includes(S.sel)) select(ids[0]);
}

// ---------------------------------------------------------------- log, messages

/// The line at the bottom: what was just done (with the way back), or what
/// is wrong. The keys come back after a while.
let notedUntil = 0;
function note(text, err = false, back = false) {
  const el = $('msg');
  setText($('msg-text'), text);
  $('msg-undo').hidden = !back;
  el.classList.toggle('err', err);
  el.hidden = false;
  $('hints').hidden = true;
  notedUntil = performance.now() + (err ? 7000 : 4500);
}

function clearNote() {
  notedUntil = 0;
  $('msg').hidden = true;
  $('hints').hidden = false;
}

setInterval(() => notedUntil && performance.now() > notedUntil && clearNote(), 250);

/// The log goes on to its end, if that is where it was: once before the next
/// picture, however many lines come at a time.
let toEnd = null;
function log(html, cls) {
  const ol = $('log');
  // (What the host answers here and tells everyone is one thing.)
  if ([...ol.children].slice(-4).some((q) => q._html === html && performance.now() - q._at < 2000)) return;
  const li = document.createElement('li');
  li._html = html;
  li._at = performance.now();
  li.className = cls;
  const t = new Date();
  li.innerHTML = `<time>${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}</time><span>${html}</span>`;
  if (toEnd == null) {
    toEnd = ol.scrollTop + ol.clientHeight >= ol.scrollHeight - 24;
    requestAnimationFrame(() => {
      if (toEnd) ol.scrollTop = ol.scrollHeight;
      toEnd = null;
    });
  }
  ol.append(li);
  while (ol.children.length > 300) ol.firstChild.remove();
}

// ---------------------------------------------------------------- windows over the page

/// What is open: { esc(), keys(key) }, or null.
let over = null;
let backTo = null;

/// Tab stays in the window that is open.
const behind = (yes) => ['stage', 'p-match', 'p-people', 'p-log', 'foot'].forEach((id) => ($(id).inert = yes));

function openOver(el, handlers) {
  if (!over) backTo = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  behind(true);
  $('shade').hidden = false;
  for (const w of [$('dialog'), $('picker')]) w.hidden = w !== el;
  over = handlers;
  showMode();
}

function closeOver() {
  over = null;
  behind(false);
  $('shade').hidden = true;
  $('dialog').hidden = $('picker').hidden = true;
  if (backTo && seen(backTo)) backTo.focus();
  else home();
  showMode();
}

/// A window with something to say, or to ask. buttons: [{ label, key, run,
/// cls }]; `esc`: what it is called to leave it (none: any button closes).
function dialog({ title, text = '', body = null, buttons, esc: leave = '', cls = '', wide = false }) {
  const el = $('dialog');
  el.className = `window over ${cls}${wide ? ' wide' : ''}`;
  setText($('dialog-title'), title);
  const place = $('dialog-body');
  place.innerHTML = '';
  if (body) place.append(body);
  else {
    const p = document.createElement('p');
    p.textContent = text;
    place.append(p);
  }
  const box = $('dialog-btns');
  box.innerHTML = '';
  const all = leave ? [...buttons, { label: leave, key: 'Escape', cls: 'leave' }] : buttons;
  for (const b of all) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `xpbtn ${b.cls || ''}`;
    btn.innerHTML = `<span class="icon" aria-hidden="true"></span><span>${esc(b.label)}(<u>${{ Escape: 'Esc' }[b.key] || b.key}</u>)</span>`;
    btn.addEventListener('click', () => {
      closeOver();
      if (b.run) b.run();
    });
    b.btn = btn;
    box.append(btn);
  }
  openOver(el, {
    mode: buttons.some((b) => b.run) ? 'CONFIRM' : 'MESSAGE',
    keys(k) {
      const b = all.find((q) => q.key === k || q.key === letter(k)) || (k === 'Escape' || k === 'q' ? all[all.length - 1] : null) || (k === 'n' && leave ? all[all.length - 1] : null);
      if (b) return b.btn.click();
      const by = { h: -1, l: 1, ArrowLeft: -1, ArrowRight: 1 }[k];
      if (by) {
        const i = all.findIndex((q) => q.btn === document.activeElement);
        all[clamp(i + by, 0, all.length - 1)].btn.focus();
      }
      const roll = { j: 1, k: -1, ArrowDown: 1, ArrowUp: -1, d: 8, u: -8 }[k];
      const scroller = place.querySelector('pre') || place;
      if (roll) scroller.scrollTop += roll * 22;
      else if (k === 'g') scroller.scrollTop = 0;
      else if (k === 'G') scroller.scrollTop = scroller.scrollHeight;
      return undefined;
    },
  });
  (seen(all[0].btn) ? all[0].btn : el).focus();
}

/// The terms for AI players: rows as on the page, worked by the same keys.
function openAiTerms() {
  if (aiRange() == null) return note('このホストの版では、AI の詳細は決められません (vimfps update で更新できます)');
  const box = document.createElement('div');
  box.className = 'settings';
  for (const r of aiRows) {
    const p = document.createElement('p');
    p.className = 'aside';
    p.textContent = r.def.about();
    box.append(r.el, p);
  }
  dialog({ title: 'AI の詳細設定', body: box, buttons: [{ label: '閉じる', key: 'Escape' }] });
  const els = aiRows.map((r) => r.el);
  const close = $('dialog-btns').querySelector('button');
  // (NORMAL, and INSERT where a number is typed; `u` and Ctrl-r work.)
  over.mode = '';
  over.undoes = true;
  showMode();
  over.keys = (k, n, given) => {
    const at = els.indexOf(document.activeElement);
    const row = at < 0 ? null : aiRows[at];
    if (k === 'Escape' || k === 'q') return closeOver();
    if (k === 'u') return undo();
    if (k === 'j' || k === 'ArrowDown') return (els[at < 0 ? els.length : at + n] || close).focus();
    if (k === 'k' || k === 'ArrowUp') return els[at < 0 ? els.length - 1 : Math.max(0, at - n)].focus();
    if (!row) return k === 'Enter' ? closeOver() : undefined;
    const by = { h: -1, l: 1, H: -5, L: 5, '-': -1, '+': 1, ArrowLeft: -1, ArrowRight: 1 }[k];
    if (by) row.step(by * n);
    else if (k === 'Enter' || k === ' ' || k === 'c') row.enter(given);
    return undefined;
  };
  return els[0].focus();
}

/// Text to read, as it comes from the host.
function tell(title, text) {
  const pre = document.createElement('pre');
  pre.textContent = text;
  dialog({ title, body: pre, buttons: [{ label: '閉じる', key: 'Enter' }] });
}

/// A list to pick from: j / k, the arrows or the mouse. items: [{ value,
/// label, sub, chips }]; move(value): the cursor is on it; done(value);
/// left(): closed without; extra: { label, key, get, set }, a box to tick.
function pick({ title, lead = '', items, value, move = null, done: take, left = null, extra = null }) {
  const ol = $('picker-list');
  setText($('picker-title'), title);
  setText($('picker-lead'), lead);
  ol.innerHTML = '';
  const els = items.map((it) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.innerHTML = `<span class="chips"></span><b>${esc(it.label)}</b><span class="sub">${esc(it.sub || '')}</span>`;
    paintChips(li.firstChild, it.chips || null);
    ol.append(li);
    return li;
  });
  let at = Math.max(0, items.findIndex((it) => it.value === value));
  const show = (tellMove) => {
    els.forEach((li, i) => {
      li.classList.toggle('sel', i === at);
      li.setAttribute('aria-selected', i === at ? 'true' : 'false');
    });
    els[at].scrollIntoView({ block: 'nearest' });
    if (tellMove && move) move(items[at].value);
  };
  const ok = () => {
    const v = items[at].value;
    closeOver();
    take(v);
  };
  const leave = () => {
    closeOver();
    if (left) left();
  };
  els.forEach((li, i) => {
    li.addEventListener('mousemove', () => {
      if (i === at) return;
      at = i;
      show(true);
    });
    li.addEventListener('click', () => {
      at = i;
      ok();
    });
  });
  const box = $('picker-extra');
  box.hidden = !extra;
  if (extra) {
    box.innerHTML = `<input type="checkbox" tabindex="-1"><span>${esc(extra.label)}(<u>${extra.key}</u>)</span>`;
    box.firstChild.checked = extra.get();
    box.onchange = () => extra.set(box.firstChild.checked);
  }
  $('picker-ok').onclick = ok;
  $('picker-no').onclick = leave;
  openOver($('picker'), {
    mode: 'SELECT',
    keys(k, n) {
      const by = { j: 1, k: -1, ArrowDown: 1, ArrowUp: -1 }[k];
      if (by) at = clamp(at + by * n, 0, items.length - 1);
      else if (k === 'g' || k === 'Home') at = 0;
      else if (k === 'G' || k === 'End') at = items.length - 1;
      else if (k === 'Enter' || k === ' ') return ok();
      else if (k === 'Escape' || k === 'q') return leave();
      else if (extra && letter(k) === extra.key) {
        box.firstChild.checked = !box.firstChild.checked;
        extra.set(box.firstChild.checked);
        return undefined;
      } else return undefined;
      return show(true);
    },
  });
  ol.focus();
  show(false);
}

// ---------------------------------------------------------------- this page's own theme

const themeItem = (t) => ({ value: t.name, label: t.title, sub: t.desc, chips: t.chips });

function wear(name) {
  const t = findTheme(name) || findTheme(DEFAULT_THEME);
  if (t.name === DEFAULT_THEME) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t.name;
  wearTheme(t);
  setText($('mine-name'), t.title);
  paintChips($('mine-chips'), t.chips);
  layoutTiles(true);
}

function pickOwnTheme() {
  const was = own.theme;
  pick({
    title: 'この画面のテーマ',
    lead: 'この画面だけに効きます。参加者の画面は変わりません。',
    items: THEMES.map(themeItem),
    value: findTheme(was).name,
    move: wear,
    done: setOwnTheme,
    left: () => wear(was),
    extra: {
      label: 'モニターの 3D にも使う',
      key: 'w',
      get: () => own.world,
      set: (v) => {
        keep('world', v);
        wear(document.documentElement.dataset.theme || DEFAULT_THEME);
      },
    },
  });
}

function setOwnTheme(name) {
  keep('theme', name);
  wear(name);
  note(`この画面を「${findTheme(name).title}」にしました。参加者の画面はそのままです`);
}

// ---------------------------------------------------------------- where the cursor is

/// The places on the page, in order, those of each screen first.
const SETUP = ['rules', 'bots', 'look', 'join'];
const RAIL = ['match', 'people', 'log'];
const placeEl = (name) => document.querySelector(`[data-place="${name}"]`);
const seen = (el) => !!el && el.offsetParent !== null;
const places = () => [...(S.tab === 'watch' ? ['watch'] : S.tab === 'setup' ? SETUP : []), ...RAIL].filter((n) => seen(placeEl(n)));
let place = 'rules';

/// Where the cursor stops in a place that has rows or buttons.
const stops = (el) => [...el.querySelectorAll('.row, .stop')].filter(seen);
/// ... and where it was there last.
const lastStop = new Map();

function goPlace(name, end = false) {
  const el = placeEl(name);
  if (!seen(el)) return;
  place = name;
  const all = stops(el);
  if (!all.length) el.focus();
  else (end ? all[all.length - 1] : all.includes(lastStop.get(name)) ? lastStop.get(name) : all[0]).focus();
}

const home = () => goPlace(places().includes(place) ? place : places()[0]);

function goTab(tab, first = false) {
  if (S.tab === tab && !first) return;
  if (S.max && tab !== 'watch') fill(false);
  S.tab = tab;
  document.body.dataset.tab = tab;
  for (const b of document.querySelectorAll('#tabs [role="tab"]')) b.setAttribute('aria-selected', b.dataset.tab === tab ? 'true' : 'false');
  $('setup').hidden = tab !== 'setup';
  $('watch').hidden = tab !== 'watch';
  layoutTiles(true);
  // What is being typed stays where it is.
  if (!over && !typing()) goPlace(places()[0]);
  renderHints();
}

/// Those there are at this width (also while the monitor fills the page).
const tabs = () => [...document.querySelectorAll('#tabs [role="tab"]')].filter((b) => getComputedStyle(b).display !== 'none').map((b) => b.dataset.tab);

function stepTab(d) {
  const all = tabs();
  goTab(all[(((all.indexOf(S.tab) + d) % all.length) + all.length) % all.length]);
}

/// The next or previous place (`}` and `{`), or the one beside this
/// (Ctrl-w h / l).
function stepPlace(d) {
  const all = places();
  goPlace(all[clamp(all.indexOf(place) + d, 0, all.length - 1)]);
}

function besidePlace(way) {
  const all = places();
  const inRail = RAIL.includes(place);
  if (way === 'l' && !inRail) goPlace(all.find((n) => RAIL.includes(n)) || place);
  else if (way === 'h' && inRail) goPlace(all.find((n) => !RAIL.includes(n)) || place);
  else if (way === 'j') stepPlace(1);
  else if (way === 'k') stepPlace(-1);
}

/// The people or the log over the whole column on the right, or (null) the
/// three of them as they were.
function setBig(name) {
  const ol = $('log');
  const atEnd = ol.scrollTop + ol.clientHeight >= ol.scrollHeight - 24;
  S.big = name;
  if (name) document.body.dataset.big = name;
  else delete document.body.dataset.big;
  for (const b of document.querySelectorAll('.zoom')) {
    const on = b.dataset.zoom === name;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.title = `${on ? '元の大きさ' : '右の列いっぱいに大きく'} (z)`;
    b.setAttribute('aria-label', `${b.dataset.zoom === 'log' ? '記録' : '参加者'}を${on ? '元の大きさに' : '大きく'}`);
  }
  if (atEnd) ol.scrollTop = ol.scrollHeight;
  const tr = personRows.get(S.sel);
  if (tr && tr.isConnected) tr.scrollIntoView({ block: 'nearest' });
  if (!seen(placeEl(place))) home();
  renderHints();
}

function toggleBig(name) {
  setBig(S.big === name ? null : name);
  goPlace(name);
}

document.addEventListener('focusin', (e) => {
  const el = e.target.closest('[data-place]');
  // A click beside the rows: to the one the cursor was on.
  if (el === e.target && el.tabIndex < 0 && stops(el).length) {
    goPlace(el.dataset.place);
    return;
  }
  if (el) {
    place = el.dataset.place;
    const stop = e.target.closest('.row, .stop');
    if (stop) lastStop.set(place, stop);
  }
  showMode();
  renderHints();
});
document.addEventListener('focusout', () => setTimeout(showMode));

// ---------------------------------------------------------------- modes

const typing = () => {
  const el = document.activeElement;
  return !!el && el.matches('input:not([type="checkbox"]), textarea');
};
/// CAMERA mode: the keys that move the hand camera while held (by e.code,
/// so a released Shift does not leave one stuck).
const CAM_KEYS = { k: 'fwd', j: 'back', h: 'turnl', l: 'turnr', H: 'left', L: 'right', K: 'up', J: 'down', u: 'tiltu', d: 'tiltd', ArrowUp: 'fwd', ArrowDown: 'back', ArrowLeft: 'turnl', ArrowRight: 'turnr' };
let camera = false;

const mode = () => (over && over.mode ? over.mode : !$('cmd').hidden ? 'COMMAND' : camera ? 'CAMERA' : typing() ? 'INSERT' : 'NORMAL');

function showMode() {
  const m = mode();
  if ($('m-mode').dataset.mode === m) return;
  $('m-mode').dataset.mode = m;
  setText($('m-mode'), m);
}

// ---------------------------------------------------------------- keys

let count = '';
let pending = '';
/// Where the cursor goes back to from a line that is typed (`i`, `/`).
let from = null;

function showKeys() {
  setText($('keys'), `${count}${pending === 'C-w' ? '^W' : pending}`);
}

/// What there is to press where the cursor is: [key, what it does] (the
/// key is what the button presses).
function hintsHere() {
  if (camera) return [['k j', '前後'], ['h l', '向き'], ['K J', '上下'], ['u d', '見上げる・見下ろす'], ['O', '真上から'], ['a', '自動に戻す'], ['Escape', '抜ける']];
  const row = document.activeElement && document.activeElement._row;
  const list = [];
  if (row && row.why()) list.push(['', row.why()], ['j k', '行を移る']);
  else if (row) {
    const { kind, none } = row.def;
    if (kind === 'number') list.push(['h l', '1 ずつ'], ['H L', '5 ずつ'], ['Enter', '打ち込む']);
    else if (kind === 'choice') list.push(['h l', '切り替える']);
    else if (kind === 'list') list.push(['Enter', '一覧から選ぶ'], ['h l', '前・次']);
    else list.push(['Enter', '開く']);
    if (none && row.def.get() != null) list.push(['x', `${none}に戻す`]);
    list.push(['j k', '行を移る'], ['u', '元に戻す']);
  } else if (place === 'match') list.push(['Enter', '押す'], ['j k', '移る']);
  else if (place === 'join') list.push(['y', 'URL をコピー'], ...($('qr').hidden ? [] : [['z', 'QR を大きく']]));
  else if (place === 'watch') {
    if (S.solo != null) list.push(['Enter', '一覧に戻る'], ['h l', '前・次']);
    else list.push(['h j k l', '選ぶ'], ['Enter', '大きく映す']);
    list.push(['o', 'カメラを手で動かす'], ['F', '画面いっぱい']);
  } else if (place === 'people') {
    const p = person(S.sel);
    list.push(['j k', '選ぶ']);
    if (S.sel === 'bots') list.push(['Enter', botsOpen ? 'たたむ' : '開く']);
    else if (p && !p.spectator && !waiting()) list.push(['Enter', '視点を大きく映す']);
    list.push(['/', '名前で探す'], ['z', S.big ? '元の大きさ' : '大きく']);
  } else if (place === 'log') list.push(['j k', 'スクロール'], ['i', '全員にメッセージ'], ['z', S.big ? '元の大きさ' : '大きく']);
  return [...list, ['}', '次の枠'], ['gt', S.tab === 'setup' ? 'モニター' : '準備'], ['?', '操作の一覧']];
}

let hintKey = '';
function renderHints() {
  const list = hintsHere();
  const k = JSON.stringify(list);
  if (k === hintKey) return;
  hintKey = k;
  $('hints').innerHTML = list
    .map(([keys, text]) => {
      const parts = keys.split(' ').filter(Boolean);
      return `<span class="hint">${parts.map((q) => `<button type="button" tabindex="-1" data-press="${esc(q)}">${esc({ Escape: 'Esc' }[q] || q)}</button>`).join('')}${esc(text)}</span>`;
    })
    .join('');
}

/// Presses a key, as the keyboard would (the buttons at the bottom).
function press(k) {
  if (k === 'gt') return stepTab(1);
  if (camera) return cameraKey({ key: k, code: `press-${k}` }, true);
  return normal({ key: k });
}

/// A key in NORMAL mode. Returns whether it means something.
function normal(e) {
  let k = { ArrowDown: 'j', ArrowUp: 'k', ArrowLeft: 'h', ArrowRight: 'l' }[e.key] || e.key;
  if (pending === 'C-w') {
    pending = '';
    showKeys();
    if (/^[hjkl]$/i.test(k)) besidePlace(k.toLowerCase());
    else if (k === 'w' || k === 'W') stepPlace(k === 'w' ? 1 : -1);
    else if (k === '_' && ['people', 'log'].includes(place)) setBig(place);
    else if (k === '=') setBig(null);
    return true;
  }
  if (e.ctrlKey && k === 'w') {
    pending = 'C-w';
    showKeys();
    return true;
  }
  if (e.ctrlKey && k === 'r') {
    redo();
    return true;
  }
  if (e.ctrlKey && 'fbdu'.includes(k)) {
    // Pages: of the monitor, or ten lines of a list.
    const on = k === 'f' || k === 'd';
    if (place === 'watch') return watchKey(on ? ']' : '[', 1, 0);
    if (place === 'people') return movePerson(on ? 10 : -10) || true;
    if (place === 'log') return logKey(on ? 'j' : 'k', 10);
    return false;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (/^[0-9]$/.test(k) && !pending && (k !== '0' || count)) {
    count = `${count}${k}`.slice(-4);
    showKeys();
    return true;
  }
  // Large or small is the same, but where it is two keys (after a `g`, too).
  if (pending !== 'g') k = letter(k);
  const n = Math.max(1, Number(count) || 0);
  const given = Number(count) || 0;
  if (!pending && 'gd'.includes(k) && (k === 'g' || place === 'people')) {
    pending = k;
    showKeys();
    return true;
  }
  if (pending) {
    const two = pending + k;
    pending = '';
    count = '';
    showKeys();
    if (two === 'gt') {
      if (given) goTab(tabs()[clamp(given - 1, 0, tabs().length - 1)]);
      else stepTab(1);
    } else if (two === 'gT') stepTab(-n);
    else if (two === 'gg') here('gg', n, given);
    else if (two === 'dd') kick();
    return true;
  }
  count = '';
  showKeys();
  switch (k) {
    case ':':
      openCommand();
      return true;
    case '?':
      help();
      return true;
    case 'i':
      typeInto('say', place);
      return true;
    case '/':
      typeInto('find', 'people');
      return true;
    case 'S':
      go();
      return true;
    case 'T':
      pickOwnTheme();
      return true;
    case 'F':
      setMax(!S.max);
      return true;
    case 'm':
      goTab('watch');
      if (!own.map) keep('map', true);
      select(MAP);
      toggleSolo(MAP);
      return true;
    case 'u':
      undo();
      return true;
    case 'y':
      if (document.activeElement.id === 'join-ai') copyInvite();
      else copyUrl();
      return true;
    case '}':
    case '{':
      stepPlace(k === '}' ? n : -n);
      return true;
    case 'Escape':
      if (S.big && S.big === place) setBig(null);
      else if (S.solo != null && S.tab === 'watch') toggleSolo(null);
      else if (S.max) setMax(false);
      else if (S.big) setBig(null);
      else if (find) {
        $('find').value = '';
        setFind('');
      } else clearNote();
      return true;
    default:
      return here(k, n, given);
  }
}

/// A key that means something only where the cursor is.
function here(k, n, given) {
  if (!seen(placeEl(place))) home();
  if (place === 'watch') return watchKey(k, n, given);
  if (place === 'people') return peopleKey(k, n, given);
  if (place === 'log') return logKey(k, n);
  const el = document.activeElement;
  const all = place === 'match' ? stops(placeEl('match')) : SETUP.flatMap((p) => stops(placeEl(p)));
  const at = all.indexOf(el);
  if (at < 0) {
    home();
    return true;
  }
  const row = el._row;
  switch (k) {
    case 'j':
      if (at === all.length - 1 && place === 'match') goPlace('people');
      else all[clamp(at + n, 0, all.length - 1)].focus();
      return true;
    case 'k':
      all[clamp(at - n, 0, all.length - 1)].focus();
      return true;
    case 'gg':
      all[clamp(given - 1, 0, all.length - 1)].focus();
      return true;
    case 'G':
      all[given ? clamp(given - 1, 0, all.length - 1) : all.length - 1].focus();
      return true;
    case 'h':
    case 'l':
    case 'H':
    case 'L':
      if (row) row.step((k.toLowerCase() === 'h' ? -1 : 1) * (k === 'H' || k === 'L' ? 5 : 1) * n);
      return true;
    case '+':
    case '-':
      if (row) row.step(k === '+' ? n : -n);
      return true;
    case 'Enter':
    case ' ':
      if (row) row.enter(given);
      else if (el._enter) el._enter();
      else el.click();
      return true;
    case 'c':
      // (Vim's own way into a value.)
      if (row) row.enter();
      return true;
    case 'x':
      if (row) row.clear();
      return true;
    case 'z':
      if (place === 'join') bigQr();
      return true;
    default:
      return false;
  }
}

function peopleKey(k, n, given) {
  const p = person(S.sel);
  switch (k) {
    case 'j':
      if (!movePerson(n) && S.sel != null) goPlace('log');
      return true;
    case 'k':
      if (!movePerson(-n)) goPlace('match', true);
      return true;
    case 'gg':
    case 'G': {
      const ids = listed();
      if (ids.length) select(ids[k === 'G' && !given ? ids.length - 1 : clamp(given - 1, 0, ids.length - 1)]);
      return true;
    }
    case 'h':
    case 'l':
      if (p && p.bot) stepSkill(k === 'h' ? -n : n);
      else if (k === 'h') besidePlace('h');
      return true;
    case 'w':
      toWatch();
      return true;
    case 'z':
      toggleBig('people');
      return true;
    case 'Enter':
    case ' ':
      seePerson();
      return true;
    default:
      return false;
  }
}

function logKey(k, n) {
  const ol = $('log');
  if (k === 'k' && ol.scrollTop <= 0) goPlace('people');
  else if (k === 'j' || k === 'k') ol.scrollTop += (k === 'j' ? 1 : -1) * 22 * n;
  else if (k === 'gg') ol.scrollTop = 0;
  else if (k === 'G') ol.scrollTop = ol.scrollHeight;
  else if (k === 'h') besidePlace('h');
  else if (k === 'z') toggleBig('log');
  else return false;
  return true;
}

function cameraKey(e, once) {
  if (e.key === 'Escape' || e.key === ':') {
    leaveCamera();
    if (e.key === ':') openCommand();
  } else if (e.key === 'a') {
    setCam('auto');
    leaveCamera();
  } else if (e.key === 'O') birdsEye();
  else if (letter(e.key) === 'F') setMax(!S.max);
  else if ('ST'.includes(letter(e.key))) {
    leaveCamera();
    normal({ key: letter(e.key) });
  }
  else if (CAM_KEYS[e.key]) {
    S.cam.held.set(e.code, CAM_KEYS[e.key]);
    if (once) setTimeout(() => S.cam.held.delete(e.code), 250);
  }
}

function leaveCamera() {
  camera = false;
  S.cam.held.clear();
  showMode();
  renderHints();
}

let ctrlAt = 0;
document.addEventListener('keydown', (e) => {
  if (e.key === 'Control') ctrlAt = performance.now();
  if ($('desk').hidden || e.isComposing) return;
  const k = meantKey(e, !!e.getModifierState && e.getModifierState('CapsLock'));
  if (over) {
    if (over.undoes && e.ctrlKey && k === 'r' && !typing()) {
      e.preventDefault();
      redo();
      return;
    }
    if (k === 'Tab' || e.ctrlKey || e.metaKey || e.altKey || typing()) return;
    // A button that has the focus is pressed by the browser.
    if ((k === 'Enter' || k === ' ') && document.activeElement.closest('#dialog button')) return;
    if (/^[0-9]$/.test(k)) {
      count = `${count}${k}`.slice(-3);
      return;
    }
    const given = Number(count) || 0;
    count = '';
    e.preventDefault();
    over.keys(k, Math.max(1, given), given);
    return;
  }
  if (!$('cmd').hidden) return;
  if (typing()) {
    if (k === 'Escape') {
      e.preventDefault();
      leaveTyping(document.activeElement);
    }
    return;
  }
  if (camera) {
    if (e.ctrlKey && k !== 'Escape') return;
    e.preventDefault();
    cameraKey({ key: k, code: e.code }, false);
    return;
  }
  if (k === 'Tab') return;
  // A button reached with Tab does what a button does.
  const el = document.activeElement;
  if ((k === 'Enter' || k === ' ') && el && el.matches('button, select, input') && !el.matches('.stop')) return;
  if (el && el.matches('select') && /^Arrow/.test(k)) return;
  if (normal({ key: k, ctrlKey: e.ctrlKey && k !== 'Escape', metaKey: e.metaKey, altKey: e.altKey })) e.preventDefault();
});

document.addEventListener('keyup', (e) => S.cam.held.delete(e.code));
window.addEventListener('blur', () => S.cam.held.clear());
// Ctrl-W is a habit from Vim, and closes the page in many browsers (which
// keep it to themselves): then, and only then, they are to ask first.
window.addEventListener('beforeunload', (e) => {
  if ($('desk').hidden || performance.now() - ctrlAt > 1500) return;
  e.preventDefault();
  e.returnValue = '';
});

/// To a line that is typed into; `back`: the place to go back to. (Narrow
/// pages have it on a tab, or not at all: then `:` does.)
function typeInto(id, back) {
  if (S.big && S.big !== (id === 'say' ? 'log' : 'people')) setBig(null);
  if (!seen($(id))) goTab('people');
  if (!seen($(id))) return openCommand(`${id} `);
  from = back;
  return $(id).focus();
}

function leaveTyping(el) {
  if (el === $('find')) {
    el.value = '';
    setFind('');
  }
  if (from && seen(placeEl(from))) goPlace(from);
  else home();
  from = null;
}

/// The monitor over the whole page, and the screen itself when the browser
/// lets it.
function setMax(yes) {
  fill(yes);
  goTab('watch');
  goPlace('watch');
  layoutTiles(true);
}

function fill(yes) {
  S.max = yes;
  document.body.classList.toggle('max', yes);
  try {
    if (yes && document.fullscreenEnabled && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
    if (!yes && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch {
    // No full screen here: the page is still filled.
  }
}

// Out of full screen by the browser's own Esc: the monitor goes back as well.
document.addEventListener('fullscreenchange', () => !document.fullscreenElement && S.max && setMax(false));

// ---------------------------------------------------------------- the command line

const history = [];
let histAt = 0;
let cands = null;
let candAt = -1;

function openCommand(text = '') {
  if (camera) leaveCamera();
  backTo = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  $('cmd').hidden = false;
  const input = $('cmd-input');
  input.value = text;
  histAt = history.length;
  input.focus();
  showCands();
  showMode();
}

function closeCommand() {
  $('cmd').hidden = true;
  $('cands').hidden = true;
  if (backTo && seen(backTo)) backTo.focus();
  else home();
  showMode();
}

// A click elsewhere leaves the line.
$('cmd-input').addEventListener('blur', () =>
  setTimeout(() => {
    if ($('cmd').hidden || document.activeElement === $('cmd-input')) return;
    $('cmd').hidden = true;
    showMode();
  }),
);

/// What the line may go on with, over it.
function showCands() {
  const all = S.state ? S.state.players : [];
  cands = candidates($('cmd-input').value, { names: all.map((p) => p.name), bots: all.filter((p) => p.bot).map((p) => p.name), now: shared() });
  candAt = -1;
  const ol = $('cands');
  ol.hidden = !cands;
  ol.innerHTML = '';
  if (!cands) return;
  cands.cands.forEach(([word, what], i) => {
    const li = document.createElement('li');
    li.innerHTML = `<b>${esc(word)}</b><span>${esc(what)}</span>`;
    li.addEventListener('mousedown', (e) => {
      e.preventDefault();
      takeCand(i, true);
    });
    ol.append(li);
  });
}

/// Puts a candidate into the line; `on`: and goes on from there.
function takeCand(i, on) {
  const [word] = cands.cands[i];
  const input = $('cmd-input');
  const more = !cands.head.trim() || cands.head.trim() === ':';
  input.value = `${cands.head}${word}${on && more ? ' ' : ''}`;
  candAt = i;
  if (on) return showCands();
  [...$('cands').children].forEach((li, j) => li.classList.toggle('sel', j === i));
  return $('cands').children[i].scrollIntoView({ block: 'nearest' });
}

$('cmd-input').addEventListener('input', showCands);
$('cmd-input').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const tab = (e.key === 'Tab' && !e.ctrlKey) || (e.ctrlKey && (e.key === 'n' || e.key === 'p'));
  if (tab) {
    e.preventDefault();
    if (!cands) return;
    const n = cands.cands.length;
    const back = e.shiftKey || e.key === 'p';
    takeCand(candAt < 0 ? (back ? n - 1 : 0) : (candAt + (back ? n - 1 : 1)) % n, n === 1);
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    histAt = clamp(histAt + (e.key === 'ArrowUp' ? -1 : 1), 0, history.length);
    e.target.value = history[histAt] || '';
    showCands();
  } else if (e.key === 'Escape' || (e.ctrlKey && e.key === '[')) {
    e.preventDefault();
    e.stopPropagation();
    closeCommand();
  }
});
$('cmd-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const line = $('cmd-input').value;
  closeCommand();
  runCommand(line);
});

function runCommand(text) {
  const line = text.trim().replace(/^:+\s*/, '');
  if (!line) return undefined;
  if (history[history.length - 1] !== line) history.push(line);
  if (history.length > 50) history.shift();
  if (/^\d+$/.test(line)) return goTab(tabs()[clamp(Number(line) - 1, 0, tabs().length - 1)]);
  const [word] = line.split(/\s+/);
  const arg = line.slice(word.length).trim();
  switch (fullName(word)) {
    case 'theme': {
      if (!arg) return pickOwnTheme();
      const t = findTheme(arg);
      return t ? setOwnTheme(t.name) : note(`「${arg}」というテーマはありません。:theme だけで一覧が出ます`, true);
    }
    case 'setup':
      return goTab('setup');
    case 'monitor':
      S.solo = null;
      goTab('watch');
      return layoutTiles(true);
    case 'map':
      return normal({ key: 'm' });
    case 'cam':
      goTab('watch');
      if (arg === 'free') return watchKey('o', 1, 0);
      return ['', 'auto', 'off'].includes(arg) ? setCam(arg || 'auto') : note(':cam auto か free か off です', true);
    case 'full':
      return setMax(!S.max);
    case 'detail':
      return openAiTerms();
    case 'undo':
      return undo();
    case 'redo':
      return redo();
    case 'help':
      return help();
    case 'quit':
      return askQuit();
    case 'write':
      return note('保存はいりません。変えたものは、すぐ効いています');
    default:
      return command(`${fullName(word)} ${arg}`.trim(), { line, before: setup() });
  }
}

function askQuit() {
  dialog({ title: 'ログオフ', text: 'この画面からログオフしますか？\n試合は、そのまま続きます。', buttons: [{ label: 'ログオフする', key: 'y', run: signOut }], esc: 'やめる' });
}

// ---------------------------------------------------------------- help

const HELP = [
  [
    'どこでも',
    [
      ['S', '試合を開始する / 取り消す / 終える'],
      ['gt', '準備とモニターを行き来する'],
      ['} {', '次の枠、前の枠 (Tab で 1 つずつ)'],
      ['Ctrl-w h l', '左、右の列'],
      ['u  Ctrl-r', '変更を元に戻す、やり直す'],
      [':', 'コマンド (Tab で続きが出る)'],
      ['i', '全員にメッセージ'],
      ['y', '参加用の URL をコピー'],
      ['T', 'この画面のテーマ'],
      ['Esc', '閉じる、戻る'],
    ],
  ],
  [
    '準備の行',
    [
      ['j k', '行を移る ({n}j で n 行、gg G で端)'],
      ['h l', '1 ずつ変える、切り替える'],
      ['H L', '5 ずつ変える'],
      ['Enter', '数を打つ、一覧を開く'],
      ['15 Enter', '15 にする'],
      ['x', '「各自」に戻す'],
    ],
  ],
  [
    'モニター',
    [
      ['hjkl', 'タイルを選ぶ'],
      ['Enter', '1 つだけ大きく映す、一覧に戻る'],
      ['m', 'マップを大きく'],
      ['F', '画面いっぱいに映す'],
      ['a  o', 'カメラを自動に、手で動かす'],
      ['+ - =', '1 ページの人数を増やす、減らす、自動'],
      ['] [', '次のページ、前のページ'],
      ['c  r  b', '自動でめくる、並べ方、bot も映す'],
    ],
  ],
  [
    '参加者',
    [
      ['j k', '選ぶ'],
      ['/', '名前で探す'],
      ['Enter', 'その人の視点を大きく映す'],
      ['w', '観戦に回す'],
      ['dd', '退出させる'],
      ['h l', 'bot の強さ'],
      ['z', '右の列いっぱいに大きく、元の大きさに (記録も)'],
    ],
  ],
];

function help() {
  const box = document.createElement('div');
  box.className = 'help';
  box.innerHTML = `<p>マウスだけでも、すべて操作できます。ボタンの名前の (S) のような文字が、そのキーです (Shift は要りません)。</p>${HELP.map(([name, list]) => `<section><h3>${name}</h3><dl>${list.map(([k, what]) => `<dt>${esc(k)}</dt><dd>${esc(what)}</dd>`).join('')}</dl></section>`).join('')}`;
  dialog({ title: '操作の一覧', body: box, wide: true, buttons: [{ label: '閉じる', key: 'Enter' }] });
}

// ---------------------------------------------------------------- the mouse

/// A button does what it does and leaves the cursor in its place: keys go
/// on from where they were.
document.addEventListener('mousedown', (e) => {
  // (Nor does a click on nothing take the cursor away; it leaves `:`.)
  if (!e.target.closest('button, input, select, label, [tabindex], #log, .url, pre')) e.preventDefault();
  // (The path, not the element: a list that was clicked is drawn anew.)
  if (document.activeElement === $('cmd-input') && !e.composedPath().includes($('cmd'))) closeCommand();
  const b = e.target.closest('button');
  if (!b || b.closest('.row, #dialog, #picker, #signin')) return;
  e.preventDefault();
  const el = b.closest('[data-place]');
  if (b.matches('.stop')) b.focus();
  else if (el && !el.contains(document.activeElement)) goPlace(el.dataset.place);
});

const click = (id, act) => $(id).addEventListener('click', act);
click('go', go);
click('to-lobby', () => send({ t: 'lobby' }));
click('bots-none', () => setMix([0, 0, 0, 0, 0], 'bot をすべて外しました'));
click('m-mode', help);
click('cmd-open', () => openCommand());
click('mine', pickOwnTheme);
click('msg-undo', undo);
click('hints', (e) => {
  const b = e.target.closest('[data-press]');
  if (b) press(b.dataset.press);
});
click('qr', bigQr);
click('t-full', () => setMax(!S.max));
click('max-off', () => setMax(false));
click('t-back', () => toggleSolo(null));
click('t-prev', () => watchKey('[', 1, 0));
click('t-next', () => watchKey(']', 1, 0));
click('a-solo', seePerson);
click('a-watch', toWatch);
click('a-kick', kick);
click('a-weaker', () => stepSkill(-1));
click('a-stronger', () => stepSkill(1));
// (The room around the cross counts, too.)
for (const x of ['dialog-x', 'picker-x']) $(x).parentElement.addEventListener('click', () => over && over.keys('Escape', 1));
click('shade', () => over && over.keys('Escape', 1));
for (const b of document.querySelectorAll('#tabs [role="tab"]')) b.addEventListener('click', () => goTab(b.dataset.tab));
// The button in the title, or two clicks on the title, as windows have it.
for (const b of document.querySelectorAll('.zoom')) {
  b.addEventListener('click', () => toggleBig(b.dataset.zoom));
  b.parentElement.addEventListener('dblclick', (e) => !b.contains(e.target) && toggleBig(b.dataset.zoom));
}

$('people').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  select(numberOr(tr.dataset.id));
  if (S.sel === 'bots') seePerson();
});
$('people').addEventListener('dblclick', (e) => e.target.closest('tr[data-id]') && S.sel !== 'bots' && seePerson());
$('find').addEventListener('input', (e) => setFind(e.target.value));
$('find').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  // Picked: the list as it was, with the cursor on them.
  leaveTyping(e.target);
});
$('say-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('say').value.trim();
  $('say').value = '';
  if (text) send({ t: 'say', text }, { quiet: true });
  leaveTyping($('say'));
});
$('signin-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const k = $('signin-key').value.trim();
  if (k) signIn(k);
});

on('note', note);
on('select', select);
on('home', () => goPlace('watch'));
on('camera', () => {
  camera = true;
  showMode();
  renderHints();
});

// ---------------------------------------------------------------- start

(function start() {
  const m = location.hash.match(/key=([^&]+)/);
  let k = null;
  if (m) {
    try {
      k = decodeURIComponent(m[1]);
    } catch {
      k = m[1];
    }
    // Out of the address bar (and history) at once.
    window.history.replaceState(null, '', location.pathname + location.search);
  }
  makeRows();
  setBig(null);
  startWatch();
  wear(own.theme);
  document.body.dataset.tab = S.tab;
  showMode();
  k = k || keptKey();
  if (k) signIn(k);
  else showSignin('');
})();
