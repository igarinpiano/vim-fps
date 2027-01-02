// What the admin page knows: the host's state as it comes in, what is
// picked on the page, and what this viewer keeps for themselves (in this
// browser, for nobody else).

import { GUNS } from './world.js';
import { DEFAULT_THEME, findTheme } from './themes.js';

export const $ = (id) => document.getElementById(id);
export const SKILLS = ['とても弱い', '弱い', '普通', '強い', 'とても強い'];

export const S = {
  /// From the host's welcome.
  server: '',
  name: '',
  map: null,
  world: null,
  specs: null,
  maxBots: 500,
  /// Where players join: [{ reach, url, qr }].
  join: [],
  /// The latest state (AdminState), 20 times a second.
  state: null,
  /// id -> {x, y, z, yaw, pitch} drawn (smoothed toward the latest state).
  view: new Map(),
  roster: new Map(),
  pickups: [],
  /// id -> time of the last shot fired or hit taken (in a fight).
  action: new Map(),
  /// id -> time of the last shot (muzzle flash and kick in their view).
  muzzle: new Map(),
  /// What is on the page: 'setup', 'watch', or (narrow screens) 'people'.
  tab: 'setup',
  /// Who is picked: in the list, on the monitor and on the map alike.
  sel: null,
  /// The one tile shown alone on the monitor, or null.
  solo: null,
  page: 0,
  cycleAt: 0,
  /// The hand camera, the keys holding it in motion, the director and its
  /// last pick ({subject, rival}).
  cam: { mode: 'auto', free: { x: 0, y: 60, z: 120, yaw: 0, pitch: -0.4 }, held: new Map(), director: null, out: null, last: null },
  /// The monitor fills the page.
  max: false,
  /// What has the whole column on the right: 'people', 'log', or null.
  big: null,
};

// ---------------------------------------------------------------- one's own

const OWN_STORE = 'vimfps-admin-view';
export const CYCLES = [0, 5, 10, 20, 30];
/// Most views a page may be set to hold.
export const MAX_PER_PAGE = 64;

const whole = (lo, hi) => (v) => Number.isInteger(v) && v >= lo && v <= hi;
const oneOf = (...list) => (v) => list.includes(v);
/// [what it starts as, what it may be].
const OWN = {
  /// The theme of this page, whatever the players have.
  theme: [DEFAULT_THEME, (v) => typeof v === 'string' && !!findTheme(v)],
  /// ... on the 3D views too.
  world: [true, oneOf(true, false)],
  /// Views on the monitor at once (0: as many as fit), and seconds between
  /// its pages (0: no turning by itself).
  perPage: [0, whole(0, MAX_PER_PAGE)],
  cycle: [0, oneOf(...CYCLES)],
  /// Ranking order ('rank') or by name ('name': kana in 五十音 order,
  /// letters A–Z, numbers by value).
  order: ['rank', oneOf('rank', 'name')],
  showBots: [false, oneOf(true, false)],
  cam: ['auto', oneOf('auto', 'off')],
  map: [true, oneOf(true, false)],
  /// Seconds counted down before a match.
  countdown: [5, whole(0, 60)],
};

/// This viewer's own settings.
export const own = Object.fromEntries(Object.entries(OWN).map(([k, [def]]) => [k, def]));
try {
  const kept = JSON.parse(localStorage.getItem(OWN_STORE) || '{}');
  for (const [k, [, ok]] of Object.entries(OWN)) if (ok(kept[k])) own[k] = kept[k];
} catch {
  // No storage: as they start.
}

export function keep(k, v) {
  own[k] = v;
  try {
    localStorage.setItem(OWN_STORE, JSON.stringify(own));
  } catch {
    // Not kept: fine for this visit.
  }
}

// ---------------------------------------------------------------- helpers

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function fmtTime(s) {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

/// An address in the pieces its lines may end after: a - or a dot of the
/// name, but not before its last one (`example.com`), nor inside a number.
export const urlPieces = (text) => (/^[\d.:]+$/.test(text) ? [text] : text.match(/[^-.]+(\.[^-.]+$|[-.]?)/g) || [text]);

/// Names in the order a Japanese reader looks them up: kana by 五十音,
/// letters A–Z (either case), numbers by value (bot-2 before bot-10).
export const byName = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });

export const phase = () => (S.state ? S.state.phase : 'none');
/// Nobody is on the field yet.
export const waiting = () => phase() === 'lobby' || phase() === 'countdown';
/// Everybody in the state there is, by their number.
const known = { of: null, by: new Map() };
export function person(id) {
  if (id == null || !S.state) return null;
  const { players } = S.state;
  if (known.of !== players) Object.assign(known, { of: players, by: new Map(players.map((p) => [p.id, p])) });
  return known.by.get(id) || null;
}

/// A player as everyone is told: an AI is one by its name, too.
export const label = (p) => (p.ai ? `${p.name} (AI)` : p.name);

export function nameOf(id) {
  const p = person(id) || S.roster.get(id);
  return p ? label(p) : `#${id}`;
}

export const gunName = (g) => (GUNS[g] || { name: g || '—' }).name;

export function pingClass(ms) {
  if (ms == null) return '';
  return ms < 60 ? 'ok' : ms < 150 ? 'mid' : 'bad';
}

export const hpClass = (hp) => (hp <= 25 ? 'low' : hp <= 50 ? 'mid' : '');

/// Players on the field (not spectators), ranked.
export const players = () => (S.state ? S.state.players.filter((p) => !p.spectator) : []);
export const watchers = () => (S.state ? S.state.players.filter((p) => p.spectator) : []);
export const bots = () => players().filter((p) => p.bot);

// ---------------------------------------------------------------- events

const heard = new Map();
/// The page's parts tell each other what happened, by name.
export const on = (what, fn) => heard.set(what, [...(heard.get(what) || []), fn]);
export const emit = (what, ...args) => (heard.get(what) || []).forEach((fn) => fn(...args));
