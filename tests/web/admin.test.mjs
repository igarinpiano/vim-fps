// The admin page: its command line (js/admincmd.js), and that its parts fit
// together: the page, its scripts, its colours in every theme, and the
// commands of the host. `node --test tests/web/*.test.mjs`

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { COMMANDS, HOST_COMMANDS, PAGE_COMMANDS, SHARED, candidates, fullName, optionOf } from '../../web/js/admincmd.js';
import { OPTIONS } from '../../web/js/settings.js';
import { DEFAULT_THEME, THEMES } from '../../web/js/themes.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const html = read('web/admin.html');
const css = read('web/admin.css').replace(/\/\*[\s\S]*?\*\//g, '');
const scripts = readdirSync(new URL('../../web/js/', import.meta.url)).filter((f) => /^admin\w*\.js$/.test(f));
const js = scripts.map((f) => read(`web/js/${f}`)).join('\n');

const words = (line, more) => (candidates(line, more) || { cands: [] }).cands.map(([w]) => w);

test('commands: completed by their first letters', () => {
  assert.deepEqual(words('st'), ['start', 'status']);
  assert.deepEqual(words(':mo'), ['monitor']);
  assert.equal(words('').length, COMMANDS.length);
  assert.equal(candidates('zzz'), null);
  // The line stays as it is before the word.
  assert.equal(candidates(':st').head, ':');
});

test('commands: shorter ways to say them lead to one there is', () => {
  const names = new Set(COMMANDS.map(([c]) => c));
  assert.equal(names.size, COMMANDS.length, 'twice the same');
  for (const [short, full] of [['q', 'quit'], ['se', 'set'], ['colorscheme', 'theme'], ['h', 'help'], ['stop', 'end']]) {
    assert.equal(fullName(short), full);
    assert.ok(names.has(full));
  }
  assert.equal(fullName('w'), 'write', ':w is a habit; the page says that nothing needs saving');
  // Words of Object are commands of nobody.
  assert.equal(fullName('constructor'), 'constructor');
});

test('commands: the host knows those that are its own', () => {
  const rust = read('crates/vimfps/src/admin.rs');
  const server = read('crates/vimfps/src/server.rs');
  for (const [c] of HOST_COMMANDS) assert.match(rust + server, new RegExp(`"${c}"`), c);
  // ... and the page those it answers itself.
  const page = read('web/js/admin.js');
  for (const [c] of PAGE_COMMANDS) assert.ok(page.includes(`case '${c}':`), c);
});

test('set: rules, options for everyone, and what they take', () => {
  assert.deepEqual(words('set ti'), ['time=']);
  assert.deepEqual(words('set comp'), ['compass']);
  assert.deepEqual(words('set nocomp'), ['nocompass']);
  assert.deepEqual(words('set theme=g'), ['gta6', 'gameboy']);
  assert.deepEqual(words('set ring='), ['on', 'off']);
  assert.deepEqual(words('set minimap=o'), ['on', 'off']);
  assert.deepEqual(words('set fov='), [String(OPTIONS.fov.def)]);
  // Only the last word is being typed.
  const c = candidates('set time=15 theme=9');
  assert.equal(c.head, 'set time=15 theme=');
  assert.deepEqual(c.cands.map(([w]) => w), ['95']);
});

test('set: options of a person or a device are not for everyone', () => {
  assert.ok(SHARED.includes('theme'));
  for (const k of SHARED) assert.ok(!OPTIONS[k].own, k);
  assert.deepEqual(words('set vol'), []);
});

test('set: what is set for everyone can be given back', () => {
  assert.deepEqual(words('set theme&'), []);
  const now = ['theme=95', 'nocompass'];
  assert.deepEqual(words('set theme&', { now }), ['theme&']);
  assert.ok(words('set comp', { now }).includes('compass&'));
  assert.deepEqual(words('set all', { now }), ['all&']);
});

test('names: people for kick and watch, bots for level', () => {
  const who = { names: ['aki', 'Sora', 'bot-1', 'bot-2'], bots: ['bot-1', 'bot-2'] };
  assert.deepEqual(words('kick ', who), ['aki', 'Sora']);
  assert.deepEqual(words('watch s', who), ['Sora']);
  assert.deepEqual(words('level b', who), ['bot-1', 'bot-2']);
  assert.deepEqual(words('theme mi'), ['minecraft']);
});

test('a word of :set and the option it is about', () => {
  assert.equal(optionOf('theme=95'), 'theme');
  assert.equal(optionOf('nocompass'), 'compass');
  assert.equal(optionOf('fov&'), 'fov');
  assert.equal(optionOf('nothing'), null);
  assert.equal(optionOf(''), null);
});

test('page: every element a script asks for is there, once', () => {
  const ids = [...html.matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'the same id twice');
  const asked = [...js.matchAll(/(?:\$|click|change)\('([a-z][\w-]*)'/g)].map((m) => m[1]);
  assert.ok(asked.length > 60);
  for (const id of new Set(asked)) assert.ok(ids.includes(id), `#${id}`);
  for (const place of ['rules', 'bots', 'look', 'join', 'watch', 'match', 'people', 'log']) assert.match(html, new RegExp(`data-place="${place}"`));
});

test('page: a key written on a button is one it has', () => {
  const page = read('web/js/admin.js') + read('web/js/adminwatch.js');
  const keys = [...html.matchAll(/\(<u>([^<]+)<\/u>\)/g)].map((m) => m[1]);
  assert.ok(keys.length > 8);
  for (const k of keys) {
    const name = { Esc: 'Escape' }[k] || k;
    assert.ok(name === 'Enter' || page.includes(`case '${name}'`) || page.includes(`'${name}')`), k);
  }
});

test('style: every colour used is set, and every theme sets the same ones', () => {
  const set = new Set([...css.matchAll(/(--a-[\w-]+)\s*:/g)].map((m) => m[1]));
  // (With a second choice, it may be missing.)
  for (const [, name] of css.matchAll(/var\((--a-[\w-]+)\)/g)) assert.ok(set.has(name), name);
  // What a theme sets is a colour of the usual look: a slip of the pen
  // would go unseen.
  const start = css.indexOf('body.admin {');
  const usual = new Set([...css.slice(start, css.indexOf('}', start)).matchAll(/(--a-[\w-]+)\s*:/g)].map((m) => m[1]));
  const choice = new Set([...css.matchAll(/var\((--a-[\w-]+),/g)].map((m) => m[1]));
  for (const { name } of THEMES) {
    if (name === DEFAULT_THEME) continue;
    const at = css.indexOf(`html[data-theme="${name}"] body.admin {`);
    assert.ok(at > 0, `${name}: no look for the admin page`);
    const next = css.indexOf('\nhtml[data-theme=', at + 1);
    const own = [...css.slice(at, next < 0 ? css.length : next).matchAll(/(--a-[\w-]+)\s*:/g)].map((m) => m[1]);
    assert.ok(own.length > 30, `${name}: ${own.length}`);
    for (const v of own) assert.ok(usual.has(v) || choice.has(v), `${name}: ${v}`);
  }
});

test('style: the page and the game do not use the same id', () => {
  const ids = [...html.matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]);
  for (const file of ['web/style.css', 'web/themes.css']) {
    const text = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\("[^"]*"\)/g, '');
    const selectors = [...text.matchAll(/([^{};]+)\{/g)].map((m) => m[1]).join(' ');
    const used = new Set([...selectors.matchAll(/#([\w-]+)/g)].map((m) => m[1]));
    assert.deepEqual(ids.filter((id) => used.has(id)), [], file);
  }
});
