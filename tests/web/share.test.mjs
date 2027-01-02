// What a host sets for everyone (`vimfps host --set theme=95 nocompass`):
// over a player's own settings while on its server, and never in place of
// them (web/js/settings.js: share).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Settings, OPTIONS, SMOOTH_GROUP } from '../../web/js/settings.js';
import { mergeSkins } from '../../web/js/skin.js';
import { optionsJson } from '../../scripts/options.mjs';

/// A browser's storage, and settings read from it.
function browser() {
  const m = new Map();
  const store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  return { load: () => new Settings(store) };
}

test('web/options.json (what the host knows of the options) is up to date', () => {
  const file = readFileSync(new URL('../../web/options.json', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(file, optionsJson(), 'run: node scripts/options.mjs');
  // (What stays each player's own: spelled out, so that no new option gets
  // to be either without a thought.)
  const own = JSON.parse(file).options.filter((o) => o.type === 'own').map((o) => o.name);
  assert.deepEqual(own, ['name', 'forward', 'invert', 'timeoutlen', 'volume', 'speakers', 'spatial', 'reverb', 'eq', 'quality', 'touch', 'autojoin', 'bob', 'uianim']);
});

test('docs/config.md says of each option whose it is', () => {
  const guide = readFileSync(new URL('../../docs/config.md', import.meta.url), 'utf8');
  const part = guide.split('### 全員の設定をそろえる (host set)')[1].split('\n---')[0];
  const [shared, own] = part.split('いつも各自のまま');
  for (const [k, o] of Object.entries(OPTIONS)) assert.ok((o.own ? own : shared.split('| 設定 |')[1]).includes(`\`${k}\``), k);
});

test("the host's settings are in force, one's own wait underneath", () => {
  const b = browser();
  const s = b.load();
  s.command('theme=gta6 fov=100 name=alice');
  const heard = [];
  s.onChange((k, v) => heard.push([k, v]));
  s.share(['theme=95', 'nocompass', 'accel=inf']);
  assert.deepEqual(heard, [['theme', '95'], ['accel', Infinity], ['compass', false]]);
  assert.deepEqual([s.get('theme'), s.get('fov'), s.get('compass')], ['95', 100, false]);
  assert.deepEqual([s.own('theme'), s.own('compass')], ['gta6', true]);
  assert.deepEqual(s.sharedWords(), ['theme=95', 'nocompass', 'accel=inf']);
  // Nothing of it is kept: not in the browser, not in .vimfpsrc.
  s.save(true);
  assert.equal(b.load().get('theme'), 'gta6');
  assert.deepEqual(s.changedArgs(), ['name=alice', 'theme=gta6', 'fov=100']);
  // Another set of them, and none.
  heard.length = 0;
  s.share(['theme=95', 'fov=90']);
  assert.deepEqual(heard, [['accel', 200], ['fov', 90], ['compass', true]]);
  heard.length = 0;
  s.share([]);
  assert.deepEqual(heard, [['theme', 'gta6'], ['fov', 100]]);
  assert.deepEqual(s.sharedWords(), []);
});

test(':set while the host has set it: kept for later, and said to be', () => {
  const b = browser();
  const s = b.load();
  s.share(['theme=95', 'fov=90']);
  let heard = 0;
  s.onChange(() => heard++);
  const r = s.command('fov=70 minimap=on');
  assert.deepEqual([r.error, r.changed, r.held], [null, ['fov', 'minimap'], ['fov']]);
  assert.equal(heard, 1, 'only what changes on the screen');
  assert.equal(s.get('fov'), 90);
  assert.equal(b.load().get('fov'), 70);
  // Relative to one's own.
  s.command('fov+=5');
  assert.equal(s.own('fov'), 75);
  assert.deepEqual(s.command('fov=75').held, ['fov'], 'already so, and still not seen');
  // The lists say whose is in force.
  assert.deepEqual(s.command('').lines, [
    '  theme=95  (ホスト。自分の設定: theme=xp)',
    '  minimap=on',
    '  fov=90  (ホスト。自分の設定: fov=75)',
  ]);
  assert.deepEqual(s.command('fov?').lines, ['  fov=90  (ホスト。自分の設定: fov=75)']);
  s.share([]);
  assert.equal(s.get('fov'), 75);
  assert.deepEqual(s.command('fov?').lines, ['  fov=75']);
});

test("what goes by the person or the device is not the host's to set", () => {
  const s = browser().load();
  s.command('name=alice volume=40');
  s.share(['name=bob', 'volume=100', 'touch=on', 'forward=j', 'invert', 'noautojoin', 'eq=bass', 'theme=95']);
  assert.deepEqual(s.sharedWords(), ['theme=95']);
  assert.deepEqual([s.get('name'), s.get('volume'), s.get('forward')], ['alice', 40, 'k']);
  // Nor what this browser does not know (a newer host), or cannot read.
  s.share(['theme=nosuch', 'gone=1', 'fov=9999', '', 'all&', 'fov=60']);
  assert.deepEqual(s.sharedWords(), ['fov=60']);
});

test('smooth and nosmooth: the group, but for what one can stand to look at', () => {
  const s = browser().load();
  s.command('bob uianim');
  s.share(['nosmooth']);
  for (const k of SMOOTH_GROUP) assert.equal(s.get(k), !!OPTIONS[k].own, k);
  assert.equal(s.get('smooth'), false);
  assert.equal(s.own('smooth'), true);
  assert.deepEqual(s.command('smooth?').lines, ['nosmooth  (ホスト。自分の設定: smooth)']);
  assert.deepEqual(s.command('smooth').held, ['smooth']);
  // (Turns one's own the other way, not what is seen.)
  s.command('smooth!');
  s.share([]);
  assert.equal(s.get('smooth'), false);
  s.command('smooth');
  assert.equal(s.get('smooth'), true);
});

test('skins: over the theme of the one who chose it; one\'s own kept out where the host says so', () => {
  const layer = (name, slots, sounds) => ({
    name,
    textures: Object.fromEntries(slots.map((s) => [s, { src: name }])),
    sounds: Object.fromEntries(sounds.map((s) => [s, name])),
    ui: { window: name },
  });
  const site = layer('site', ['ground', 'sky'], ['startup', 'error', 'shutdown']);
  const host = layer('host', ['ground', 'wall'], ['startup', 'error']);
  const mine = layer('mine', ['ground'], ['startup']);
  const theme = { name: '95', textures: { ground: { paint: 'x' }, roof: { paint: 'y' } }, sounds: { startup: { notes: [] } }, ui: {} };
  const from = (layers, how) => {
    const m = mergeSkins({ site: null, host: null, theme: null, mine: null, ...layers }, how);
    const t = (s) => (m.textures[s] ? m.textures[s].from : '-');
    return `${['ground', 'wall', 'roof', 'sky'].map(t).join(' ')} | ${['startup', 'error', 'shutdown'].map((e) => m.from.sounds[e] || '-').join(' ')} | ${m.from.ui.window || '-'}`;
  };
  assert.equal(from({ site, host, mine }), 'mine host - site | mine host site | mine');
  // A theme of one's own: a look of its own, under one's own skin.
  assert.equal(from({ site, host, theme, mine }), 'mine - theme - | mine host site | mine');
  assert.equal(from({ site, host, theme }), 'theme - theme - | theme host site | -');
  assert.equal(from({ site, host, theme }, { world: false }), 'theme host theme site | theme host site | -');
  // :set nouserskin: only one's own skin goes.
  assert.equal(from({ site, host, mine }, { own: false }), 'host host - site | host host site | host');
  assert.equal(from({ site, host, theme, mine }, { own: false }), 'theme - theme - | theme host site | -');
  // The host's theme: its skin over it, and nothing of one's own.
  assert.equal(from({ site, host, theme, mine }, { hostTheme: true, own: false }), 'host host theme - | host host site | host');
  assert.equal(from({ site, theme, mine }, { hostTheme: true, own: false }), 'theme - theme - | theme site site | -');
  assert.equal(from({ site, host, mine }, { hostTheme: true, own: false }), 'host host - site | host host site | host', 'xp: no layer');
});

test('a theme tried on while the host sets one does not stay', () => {
  // (As the list of themes does: main.js, takeShared and closeThemes.)
  const s = browser().load();
  s.command('theme=mac');
  s.set('theme', 'excel', false);
  s.share(['theme=95']);
  s.set('theme', 'mac', false);
  assert.equal(s.get('theme'), '95');
  s.share([]);
  assert.equal(s.get('theme'), 'mac');
});

test('in a replay they are only how it was: what is set here goes over them', () => {
  const b = browser();
  const s = b.load();
  s.command('fov=100 nocompass');
  s.share(['theme=95', 'fov=70', 'nouserskin', 'minimap=on'], true);
  assert.deepEqual([s.get('theme'), s.get('fov'), s.get('userskin')], ['95', 70, false]);
  assert.match(s.command('fov').lines[0], /fov=70 {2}\(リプレイのホスト。自分の設定: fov=100\)/);
  // From what one sees; and it is one's own from then on, and kept.
  const heard = [];
  s.onChange((k, v) => heard.push([k, v]));
  let r = s.command('fov+=5');
  assert.deepEqual([r.changed, r.held, s.get('fov'), s.own('fov')], [['fov'], [], 75, 75]);
  assert.equal(b.load().get('fov'), 75);
  s.command('userskin!');
  assert.deepEqual([s.get('userskin'), s.isShared('userskin')], [true, false]);
  assert.deepEqual(heard, [['fov', 75], ['userskin', true]]);
  // The very one that one has oneself counts too.
  r = s.command('theme=xp');
  assert.deepEqual([r.changed, r.same, s.get('theme')], [['theme'], [], 'xp']);
  assert.deepEqual(s.sharedWords(), ['minimap=on']);
  // The host changes something in the middle: not what one has set here.
  s.share(['theme=gta6', 'fov=60', 'nominimap', 'minimap=off', 'noworldtheme'], true);
  assert.deepEqual([s.get('theme'), s.get('fov'), s.get('minimap'), s.get('worldtheme')], ['xp', 75, 'off', false]);
  // The next replay starts from the beginning.
  s.share([]);
  assert.deepEqual([s.get('theme'), s.get('fov'), s.get('worldtheme')], ['xp', 75, true]);
  s.share(['theme=gta6'], true);
  assert.equal(s.get('theme'), 'gta6');
  assert.ok(s.command('all&').changed.includes('theme'));
  assert.equal(s.get('theme'), 'xp');
});

test('a theme tried on in a replay goes back to that of the replay', () => {
  const b = browser();
  const s = b.load();
  s.command('theme=mac');
  s.share(['theme=95'], true);
  s.set('theme', 'gta6', false);
  assert.equal(s.get('theme'), 'gta6');
  s.putBack('theme', 'mac', '95');
  assert.deepEqual([s.get('theme'), s.own('theme'), s.isLent('theme')], ['95', 'mac', true]);
  s.share(['theme=vim'], true);
  assert.equal(s.get('theme'), 'vim');
  assert.equal(b.load().get('theme'), 'mac');
});
