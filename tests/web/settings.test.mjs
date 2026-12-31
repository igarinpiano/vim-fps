import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Settings, OPTIONS, SMOOTH_GROUP, NAME_MAX, cutText } from '../../web/js/settings.js';

function mem() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}

test('number options, aliases and arithmetic', () => {
  const s = new Settings(mem());
  assert.equal(s.command('sens=120').error, null);
  assert.equal(s.get('sensitivity'), 120);
  s.command('sensitivity+=30');
  assert.equal(s.get('sensitivity'), 150);
  s.command('acc=inf');
  assert.equal(s.get('accel'), Infinity);
  assert.deepEqual(s.command('accel?').lines, ['  accel=inf']);
  assert.match(s.command('sens=abc').error, /^E521/);
  assert.match(s.command('fov=1000').error, /^E474/);
  assert.match(s.command('fov=361').error, /^E474/);
  assert.equal(s.command('fov=360').error, null);
  assert.equal(s.get('fov'), 360);
  s.command('fov&');
  assert.match(s.command('nope=1').error, /^E518/);
  s.command('sens&');
  assert.equal(s.get('sensitivity'), OPTIONS.sensitivity.def);
});

test('booleans: no, inv, !', () => {
  const s = new Settings(mem());
  s.command('invert');
  assert.equal(s.get('invert'), true);
  s.command('noinvert');
  assert.equal(s.get('invert'), false);
  s.command('invert!');
  assert.equal(s.get('invert'), true);
  s.command('invinvert');
  assert.equal(s.get('invert'), false);
  // `=on` and `=off` too, as a host's `set` takes them; not what is neither.
  const words = [['compass=off', 'compass', false], ['compass=On', 'compass', true], ['nocompass', 'compass', false], ['compass=1', 'compass', true], ['invert=yes', 'invert', true], ['invert=no', 'invert', false]];
  for (const [arg, name, v] of words) {
    assert.equal(s.command(arg).error, null, arg);
    assert.equal(s.get(name), v, arg);
  }
  s.command('smooth=off');
  for (const k of SMOOTH_GROUP) assert.equal(s.get(k), false, k);
  s.command('smooth=on');
  for (const k of SMOOTH_GROUP) assert.equal(s.get(k), true, k);
  const was = JSON.stringify(s.values);
  for (const [arg, how] of [['compass=', 'compass / nocompass'], ['invert=auto', 'invert / noinvert'], ['nocompass=on', 'compass / nocompass'], ['invinvert=on', 'invert / noinvert'], ['compass+=1', 'compass / nocompass'], ['smooth=2', 'smooth / nosmooth'], ['nosmooth=on', 'smooth / nosmooth']]) {
    assert.equal(s.command(arg).error, `E474: Invalid argument: ${arg} (${how})`);
  }
  assert.equal(JSON.stringify(s.values), was);
});

test('nosmooth turns every smoothing option off and smooth back on', () => {
  const s = new Settings(mem());
  assert.ok(SMOOTH_GROUP.includes('adsanim') && SMOOTH_GROUP.includes('moveaccel'));
  s.command('nosmooth');
  for (const k of SMOOTH_GROUP) assert.equal(s.get(k), false, k);
  assert.deepEqual(s.command('smooth?').lines, ['nosmooth']);
  s.command('adsanim');
  assert.equal(s.get('smooth'), false);
  s.command('smooth');
  for (const k of SMOOTH_GROUP) assert.equal(s.get(k), true, k);
});

test('enum and persistence', () => {
  const store = mem();
  const s = new Settings(store);
  assert.match(s.command('forward=x').error, /^E474/);
  s.command('forward=j name=alice nomoveaccel accel=inf');
  const t = new Settings(store);
  assert.equal(t.get('forward'), 'j');
  assert.equal(t.get('name'), 'alice');
  assert.equal(t.get('moveaccel'), false);
  assert.equal(t.get('accel'), Infinity);
  t.command('all&');
  assert.equal(t.get('forward'), 'k');
});

test('names are cut to what the server takes, never inside a character, and it is said', () => {
  const s = new Settings(null);
  const r = s.command('name=abcdefghijklmnopqrstuvwxyz');
  assert.equal(s.get('name'), 'abcdefghijklmnop');
  assert.equal(s.get('name').length, NAME_MAX);
  assert.match(r.notes.join(), /16 文字まで.*abcdefghijklmnop/);
  assert.deepEqual(s.command('name=short').notes, []);
  // The server counts characters: an emoji is one (two units of a string),
  // a family several; half of either is left out.
  assert.equal(cutText('abcdefghijklmno😀', 16), 'abcdefghijklmno😀');
  assert.equal(cutText('abcdefghijklmnop😀', 16), 'abcdefghijklmnop');
  assert.equal(cutText('abcdefghijklmn👩‍👩‍👧', 16), 'abcdefghijklmn');
  assert.equal(cutText('a\ud83d', 16), 'a', 'half a pair is no text');
  // One kept by an older version is mended as it is read.
  const store = mem();
  store.setItem('vimfps.settings.v1', JSON.stringify({ name: 'abcdefghijklmno\ud83d' }));
  assert.equal(new Settings(store).get('name'), 'abcdefghijklmno');
});

test('only the options there are: no `constructor`', () => {
  const s = new Settings(null);
  for (const n of ['constructor', 'toString', 'noconstructor', '__proto__']) {
    assert.match(s.command(n).error, /^E518/, n);
    assert.match(s.command(`${n}=5`).error, /^E518/, n);
  }
  assert.deepEqual(s.completeValue('constructor', ''), []);
  const store = mem();
  store.setItem('vimfps.settings.v1', JSON.stringify({ constructor: 5, volume: 50 }));
  const t = new Settings(store);
  assert.equal(t.get('volume'), 50);
  assert.equal(Object.hasOwn(t.values, 'constructor'), false);
});

test('inf - inf is not a number, and not a value', () => {
  const s = new Settings(null);
  s.command('accel=inf');
  for (const a of ['accel-=inf', 'accel^=0']) {
    assert.match(s.command(a).error, /^E474/, a);
    assert.equal(s.get('accel'), Infinity);
  }
});

test('an error ends :set there; what came before stays, and is kept', () => {
  const store = mem();
  const s = new Settings(store);
  const r = s.command('volume=30 name=foo bar turnangle=30');
  assert.match(r.error, /^E518: Unknown option: bar/);
  assert.deepEqual(r.changed, ['volume', 'name']);
  assert.deepEqual(r.left, ['turnangle=30'], 'and what was not looked at is told');
  const t = new Settings(store);
  assert.equal(t.get('volume'), 30);
  assert.equal(t.get('name'), 'foo');
  assert.equal(t.get('turnangle'), OPTIONS.turnangle.def);
});

test('what is already so is told apart from what changed', () => {
  const s = new Settings(null);
  assert.deepEqual(s.command('fov=80'), { lines: [], error: null, left: [], changed: [], same: ['fov'], held: [], notes: [] });
  const r = s.command('fov=90 volume=70 nocompass');
  assert.deepEqual([r.changed, r.same], [['fov', 'compass'], ['volume']]);
  assert.deepEqual(s.command('smooth').same, ['smooth']);
  assert.deepEqual(s.command('nosmooth').same, []);
  s.command('all&');
  assert.deepEqual(s.command('all&').same, ['all']);
});

test('Tab: no… and inv… for on/off options only; values, never names', () => {
  const s = new Settings(null);
  assert.ok(s.complete('no').every((n) => n === 'nosmooth' || OPTIONS[n.slice(2)].type === 'bool'));
  assert.ok(s.complete('no').length > 10);
  assert.deepEqual(s.complete('noc'), ['nocompass', 'nocardboard']);
  assert.deepEqual(s.complete('nose'), []);
  assert.deepEqual(s.complete('invi'), ['invinvert', 'invinterp']);
  assert.deepEqual(s.complete('spe'), ['speakers']);
  assert.deepEqual(s.completeValue('speakers', 'st'), ['stereo']);
  assert.deepEqual(s.completeValue('fov', ''), ['80'], 'the value it has');
  assert.deepEqual(s.completeValue('fov', '9'), []);
  assert.deepEqual(s.completeValue('compass', ''), ['on', 'off']);
  assert.deepEqual(s.completeValue('smooth', 'of'), ['off']);
  // All of them are names :set takes.
  for (const n of s.complete('').concat(s.complete('no'), s.complete('inv'))) assert.equal(s.command(n).error, null, n);
});

test('a system set to move less starts without shaking and flashing', async () => {
  const load = async (calm) => {
    globalThis.matchMedia = (q) => ({ matches: calm && q === '(prefers-reduced-motion: reduce)' });
    try {
      return await import(`../../web/js/settings.js?calm=${calm}`);
    } finally {
      delete globalThis.matchMedia;
    }
  };
  const calm = await load(true);
  const s = new calm.Settings(null);
  assert.deepEqual([s.get('bob'), s.get('uianim'), s.get('moveaccel')], [false, false, true]);
  // Turned on all the same, that is a change to keep.
  s.command('bob');
  assert.deepEqual(s.changedArgs(), ['bob']);
  s.command('all&');
  assert.equal(s.get('bob'), false);
  const usual = await load(false);
  assert.equal(new usual.Settings(null).get('bob'), true);
});
