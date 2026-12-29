import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMMANDS, candidates } from '../../web/js/complete.js';
import { Settings, OPTIONS } from '../../web/js/settings.js';
import { THEME_NAMES } from '../../web/js/themes.js';

const settings = new Settings(null);
/// What Tab makes of a line.
const tab = (line) => {
  const c = candidates(line, settings);
  return c && c.cands.map((x) => c.head + x);
};

test('Tab: the names of commands', () => {
  assert.deepEqual(tab('he'), ['help']);
  assert.deepEqual(tab(':he'), [':help']);
  assert.deepEqual(tab('bot'), ['bots', 'botskill']);
  assert.deepEqual(tab('zzz'), null);
  assert.deepEqual(tab(''), COMMANDS);
  // They are all there.
  const main = readFileSync(new URL('../../web/js/main.js', import.meta.url), 'utf8');
  const run = main.slice(main.indexOf('function runCommand('), main.indexOf('E492: Not an editor command'));
  for (const c of COMMANDS) assert.ok(run.includes(`case '${c}':`), c);
});

test('Tab: whom to follow', () => {
  const names = ['bot-1', 'bot-12', 'Aoi', 'a b'];
  const who = (line) => candidates(line, settings, names)?.cands;
  assert.deepEqual(who('follow bot-1'), ['bot-1', 'bot-12']);
  assert.deepEqual(who('follow a'), ['Aoi', 'a b'], 'whatever the case');
  assert.deepEqual(who('follow a b'), ['a b']);
  assert.equal(who('follow zz'), undefined);
  assert.equal(candidates('follow bot', settings), null, 'nobody there');
});

test('Tab: options, and what goes after the =', () => {
  assert.deepEqual(tab('set fov='), ['set fov=80'], 'the value it has');
  assert.deepEqual(tab('set speakers=st'), ['set speakers=stereo']);
  assert.deepEqual(tab('se spk=5'), ['se spk=5.1']);
  assert.deepEqual(tab('set nose'), null);
  assert.deepEqual(tab('set fov=90 volume=70 noc'), ['set fov=90 volume=70 nocompass', 'set fov=90 volume=70 nocardboard']);
  assert.ok(tab('set ').length > Object.keys(OPTIONS).length);
  // Never a name where a value goes.
  for (const o of Object.keys(OPTIONS)) {
    const values = tab(`set ${o}=`) || [];
    for (const v of values) assert.equal(settings.command(v.slice(4)).error, null, v);
  }
});

test('Tab: themes', () => {
  assert.deepEqual(tab('theme '), THEME_NAMES.map((n) => `theme ${n}`));
  assert.deepEqual(tab('colo 9'), ['colo 95']);
  assert.deepEqual(tab('set theme=g'), ['set theme=gta6', 'set theme=gameboy']);
  assert.deepEqual(tab('theme 95 '), null);
  assert.deepEqual(tab('bots 3'), null);
});
