// The admin page's command line (`:`): what there is to type, and what a
// line may go on with (Tab, or a click in the list over it).
//
// Pure module: no DOM, testable with node --test.

import { OPTIONS } from './settings.js';
import { THEMES, completeTheme } from './themes.js';

/// [name, what goes after it, what it does]. The first part are the host's
/// (crates/vimfps/src/admin.rs), the rest this page's own.
export const HOST_COMMANDS = [
  ['start', '[秒]', '試合を開始する (0 ですぐ)'],
  ['cancel', '', '開始を取り消す'],
  ['end', '', '結果を出して試合を終える'],
  ['lobby', '', '結果を出さずに待機へ戻す'],
  ['auto', 'on / off', '結果のあと、自動で次の試合へ進む'],
  ['set', '項目=値 …', 'ルールと、全員の画面の設定 (set だけで一覧)'],
  ['bots', '数 / 強さ:数 …', 'bot の数 (5:5 4:2 なら強さ 5 を 5 体、4 を 2 体)'],
  ['order', '並べ方', 'bot の番号の振り方'],
  ['level', '名前 1〜5', 'bot の強さ (all で全員)'],
  ['ai', 'on / off / 1〜5 / range 距離 / see …', 'AI の参加者 (MCP) を入れるか、腕前、手がかりの距離、画像かテキストか'],
  ['replay', 'on / off', '試合ごとに、リプレイのファイルをホストに保存する'],
  ['kick', '名前', '退出させる'],
  ['watch', '名前', '観戦に回す'],
  ['say', 'ことば', '全員にメッセージを送る'],
  ['status', '', '状態と参加者の一覧'],
];
export const PAGE_COMMANDS = [
  ['theme', '名前', 'この画面だけのテーマ (参加者には影響しない)'],
  ['setup', '', '準備の画面へ'],
  ['monitor', '', 'モニターの画面へ'],
  ['map', '', 'マップを大きく映す'],
  ['cam', 'auto / free / off', 'カメラを自動・手動・なしに'],
  ['full', '', 'モニターだけを画面いっぱいに'],
  ['detail', '', 'AI の詳細設定を開く'],
  ['undo', '', '直前の変更を元に戻す'],
  ['redo', '', '元に戻したのをやり直す'],
  ['help', '', '操作の一覧'],
  ['quit', '', 'ログオフする (試合はそのまま)'],
];
export const COMMANDS = [...HOST_COMMANDS, ...PAGE_COMMANDS];

/// Shorter ways to say them.
const SHORT = { h: 'help', q: 'quit', 'q!': 'quit', th: 'theme', colo: 'theme', colorscheme: 'theme', fs: 'full', mon: 'monitor', tiles: 'monitor', u: 'undo', red: 'redo', se: 'set', s: 'status', go: 'start', stop: 'end', w: 'write' };
export const fullName = (c) => (Object.hasOwn(SHORT, c) ? SHORT[c] : c);

/// The rules `set` takes: [word, what it is].
const RULES = [
  ['time=', '時間 (分)'],
  ['frags=', '終了キル数'],
  ['bots=', 'bot の数'],
  ['skill=', 'bot の全体の強さ 1〜5'],
  ['respawn=', '復活 on / off'],
  ['ring=', 'リング on / off'],
  ['tanks=', '戦車 on / off'],
];
const SWITCHES = ['respawn', 'ring', 'tanks'];

/// How far off there may be hints of enemies for AI players (m), and what they
/// may be given.
const AI_RANGES = [
  ['0', '手がかりなし (画像で見つけた相手とだけ戦う)'],
  ['10', 'すぐそばの敵だけ (初期値)'],
  ['25', '近くの敵'],
  ['50', '中くらいの距離まで'],
  ['250', '見える敵すべて'],
];
const AI_SEES = [
  ['both', '画像とテキスト'],
  ['picture', '画像のみ'],
  ['text', 'テキストのみ'],
];

/// The options of :set that a host may set for everyone.
export const SHARED = Object.keys(OPTIONS).filter((k) => !OPTIONS[k].own);

/// What it says about an option, without the details in brackets.
const brief = (k) => OPTIONS[k].desc.replace(/\s*[(:：].*$/s, '');

function setWords(word, line, now) {
  const value = word.match(/^([a-z]+)=(.*)$/);
  if (!value) {
    const words = [...RULES];
    for (const k of SHARED) {
      if (OPTIONS[k].type === 'bool') words.push([k, brief(k)], [`no${k}`, `なし: ${brief(k)}`]);
      else words.push([`${k}=`, brief(k)]);
    }
    // What is set for everyone already can be given back.
    for (const w of now) {
      const k = optionOf(w);
      if (k) words.push([`${k}&`, 'それぞれの設定に戻す']);
    }
    if (now.length) words.push(['all&', '全員の設定をすべて、それぞれに戻す']);
    return words.filter(([w]) => w.startsWith(word));
  }
  const [, k, typed] = value;
  if (SWITCHES.includes(k)) return ['on', 'off'].filter((v) => v.startsWith(typed)).map((v) => [v, '']);
  if (k === 'theme') return themeWords(typed);
  const o = OPTIONS[k];
  if (o && o.type === 'enum') return o.values.filter((v) => v.startsWith(typed)).map((v) => [v, '']);
  if (o && o.type === 'number' && !typed) return [[String(o.def), `${o.min}〜${o.max === Infinity ? 'inf' : o.max} (初期値 ${o.def})`]];
  return [];
}

const themeWords = (typed) => completeTheme(typed).map((n) => [n, THEMES.find((t) => t.name === n).title]);

/// The option a word of :set is about: `theme=95` and `notheme` are `theme`.
export function optionOf(word) {
  const name = (word.match(/^[a-z]+/) || [''])[0];
  if (Object.hasOwn(OPTIONS, name)) return name;
  return name.startsWith('no') && Object.hasOwn(OPTIONS, name.slice(2)) ? name.slice(2) : null;
}

/// What the last word of `line` may be: { head: what stays before it,
/// cands: [[word, what it is]] }, or null. `names`: who is there; `bots`:
/// which of them are bots; `now`: what is set for everyone.
export function candidates(line, { names = [], bots = [], now = [] } = {}) {
  const [, lead, text] = line.match(/^([\s:]*)(.*)$/s);
  const m = text.match(/^(\S+)(\s+)(.*)$/s);
  if (!m) {
    const cands = COMMANDS.filter(([c]) => c.startsWith(text)).map(([c, args, does]) => [c, `${does}${args ? `  ${args}` : ''}`]);
    return cands.length ? { head: lead, cands } : null;
  }
  const rest = m[3];
  const named = (list) => list.filter((n) => n.toLowerCase().startsWith(rest.toLowerCase())).map((n) => [n, '']);
  const oneOf = (list) => list.filter(([w]) => w.startsWith(rest));
  let head = `${lead}${m[1]}${m[2]}`;
  let cands = [];
  switch (fullName(m[1])) {
    case 'theme':
      cands = themeWords(rest);
      break;
    case 'set': {
      const word = rest.match(/\S*$/)[0];
      const typed = word.includes('=') ? word.slice(word.indexOf('=') + 1) : word;
      head = line.slice(0, line.length - typed.length);
      cands = setWords(word, line, now);
      break;
    }
    case 'auto':
      cands = oneOf([['on', '自動で次の試合へ'], ['off', '管理者が開始するまで待機']]);
      break;
    case 'replay':
      cands = oneOf([['on', '試合ごとに保存する'], ['off', '保存しない']]);
      break;
    case 'ai': {
      const more = rest.match(/^(range|see)\s+(\S*)$/);
      if (more) {
        head += rest.slice(0, rest.length - more[2].length);
        cands = (more[1] === 'range' ? AI_RANGES : AI_SEES).filter(([w]) => w.startsWith(more[2]));
      } else cands = oneOf([['on', 'AI の参加者を入れる'], ['off', '新しく入れない'], ...['とても弱い', '弱い', '普通', '強い', 'とても強い'].map((t, i) => [String(i + 1), `腕前: ${t}`]), ['range', '敵の手がかりを出す距離 (m)'], ['see', '画像とテキストのどちらを渡すか']]);
      break;
    }
    case 'order':
      cands = oneOf([['strong', '強い順'], ['weak', '弱い順'], ['random', 'ランダム']]);
      break;
    case 'cam':
      cands = oneOf([['auto', '見どころを自動で追う'], ['free', '手で動かす'], ['off', '出さない']]);
      break;
    case 'kick':
    case 'watch':
      cands = named(names.filter((n) => !bots.includes(n)));
      break;
    case 'level':
      cands = named(['all', ...bots]);
      break;
    default:
      break;
  }
  return cands.length ? { head, cands } : null;
}

/// What to tell an AI for it to play in the match people join at `url`.
export function inviteAi(url) {
  const [base, frag = ''] = url.split('#');
  const mcp = `${base.replace(/\/+$/, '')}/mcp`;
  const pw = frag.startsWith('pw=') ? decodeURIComponent(frag.slice(3)) : '';
  return [
    'vim-fps (ブラウザーの FPS) の試合に、プレイヤーとして参加して遊んでください。',
    `MCP サーバー (Streamable HTTP、サインイン不要): ${mcp}`,
    ...(pw ? [`合言葉: ${pw} (join の password に入れてください)`] : []),
    'つないだら join で参加し、試合が終わるまで act を繰り返し呼びます。くわしい使い方は、つなぐとサーバーから届きます。',
    `Claude Code で登録するなら: claude mcp add --transport http vimfps ${mcp}`,
  ].join('\n');
}
