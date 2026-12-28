import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { THEMES, THEME_NAMES, DEFAULT_THEME, findTheme, completeTheme } from '../../web/js/themes.js';
import { Settings, OPTIONS } from '../../web/js/settings.js';
import { Profile } from '../../web/js/profile.js';
import { Vim } from '../../web/js/vim.js';
import { applyRc, buildRc, parseRc, CUSTOM_DEFAULTS } from '../../web/js/rc.js';
import { EVENT_SOUNDS } from '../../web/js/audio.js';
import { TEXTURE_SLOTS } from '../../web/js/textures.js';
import { PAINTER_NAMES, paint } from '../../web/js/worldart.js';
import { PLAIN, LABELS, CROWNS, trunkTop, DRAWN, drawnWhen } from '../../web/js/render.js';
import { MODES as POST_MODES } from '../../web/js/post.js';
import { MAP_COLORS, mapColors, mapLegend } from '../../web/js/mapview.js';
import { KINDS as HUD_KINDS } from '../../web/js/themehud.js';
import { lettering } from '../../web/js/themedeco.js';

const page = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../web/themes.css', import.meta.url), 'utf8');
const baseCss = readFileSync(new URL('../../web/style.css', import.meta.url), 'utf8');
const own = THEMES.filter((t) => t.name !== DEFAULT_THEME);

function mem(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}

/// Every key of `o` is one of `known` (a misspelt one would do nothing).
function onlyKnown(o, known, where) {
  for (const k of Object.keys(o || {})) assert.ok(known.includes(k), `${where}: ${k}`);
}

test('themes: names, other names and what the picker shows', () => {
  assert.ok(THEME_NAMES.includes('95') && THEME_NAMES.includes('gta6'));
  assert.equal(THEMES[0].name, DEFAULT_THEME);
  const seen = new Set();
  for (const t of THEMES) {
    // (What data-theme and the script in index.html take.)
    assert.match(t.name, /^[a-z0-9]+$/);
    for (const n of [t.name, ...(t.alias || [])]) {
      assert.ok(!seen.has(n), `${n} names two themes`);
      seen.add(n);
      assert.equal(findTheme(n), t, n);
    }
    assert.ok(t.title && t.desc, t.name);
    assert.equal(t.chips.length, 4, t.name);
    for (const c of t.chips) assert.match(c, /^#[0-9a-f]{6}$/, t.name);
  }
});

test('themes: a name can be spelt the way people do', () => {
  for (const n of ['95', 'Win95', 'win-95', 'Windows 95']) assert.equal(findTheme(n).name, '95', n);
  for (const n of ['gta6', 'GTA6', 'gta', 'GTA 6']) assert.equal(findTheme(n).name, 'gta6', n);
  for (const n of ['', ' ', null, undefined, 'nope', '9', 'constructor']) assert.equal(findTheme(n), null, String(n));
});

test('themes: Tab', () => {
  assert.deepEqual(completeTheme(''), THEME_NAMES);
  assert.deepEqual(completeTheme('g'), ['gta6', 'gameboy']);
  assert.deepEqual(completeTheme('mi'), ['minecraft']);
  // No theme starts like this, but another name of one does.
  assert.deepEqual(completeTheme('windows9'), ['95']);
  assert.deepEqual(completeTheme('zzz'), []);
});

test('themes: the option takes names, other names and the default', () => {
  const store = mem();
  const s = new Settings(store);
  assert.equal(s.get('theme'), DEFAULT_THEME);
  assert.equal(s.command('theme=95').error, null);
  assert.equal(s.get('theme'), '95');
  assert.equal(s.command('theme=GTA').error, null);
  assert.equal(s.get('theme'), 'gta6');
  assert.equal(new Settings(store).get('theme'), 'gta6');
  assert.match(s.command('theme=nope').error, /^E474/);
  assert.match(s.command('theme+=95').error, /^E474/);
  assert.equal(s.get('theme'), 'gta6');
  s.command('theme&');
  assert.equal(s.get('theme'), DEFAULT_THEME);
  assert.deepEqual(s.completeValue('theme', 'mi'), ['minecraft']);
  assert.deepEqual(s.completeValue('sensitivity', '1'), []);
});

test('themes: .vimfpsrc carries the theme', () => {
  const s = new Settings(null);
  assert.deepEqual(applyRc(parseRc('set theme=win95 noworldtheme\n'), { set: (args) => s.command(args).error }), []);
  assert.equal(s.get('theme'), '95');
  const rc = buildRc({ set: s.changedArgs(), skin: null, custom: { ...CUSTOM_DEFAULTS }, host: [] });
  const again = new Settings(null);
  assert.deepEqual(applyRc(parseRc(rc), { set: (args) => again.command(args).error, custom: () => null, skin: () => null }), []);
  assert.equal(again.get('theme'), '95');
  assert.equal(again.get('worldtheme'), false);
});

test('themes: a theme kept by a later version is not an error', () => {
  const store = mem();
  new Profile(store).put('set', { theme: 'from-the-future', fov: 100 });
  const s = new Settings(new Profile(store).section('set'));
  assert.equal(s.get('theme'), DEFAULT_THEME);
  assert.equal(s.get('fov'), 100);
});

// index.html puts the theme on before the first frame, and so has to know
// where the settings are.
test('themes: the page wears the kept theme before main.js runs', () => {
  const [, script] = page.match(/<script>([\s\S]*?)<\/script>/);
  const wears = (store) => {
    const dataset = {};
    vm.runInNewContext(script, { localStorage: store, document: { documentElement: { dataset } } });
    return dataset.theme;
  };
  const store = mem();
  assert.equal(wears(store), undefined);
  const s = new Settings(new Profile(store).section('set'));
  s.command('theme=gta6');
  assert.equal(wears(store), 'gta6');
  s.command('theme&');
  assert.equal(wears(store), undefined);
  for (const bad of ['{', '[]', 'null', '{"set":{"theme":7}}', '{"set":{"theme":"\\"><b>"}}']) {
    assert.equal(wears({ getItem: () => bad }), undefined, bad);
  }
  const none = () => {
    throw new Error('SecurityError');
  };
  assert.equal(wears({ getItem: none }), undefined);
});

test('themes: the default is the game as it comes', () => {
  const xp = findTheme(DEFAULT_THEME);
  assert.deepEqual(Object.keys(xp).sort(), ['alias', 'chips', 'desc', 'name', 'title']);
  assert.deepEqual(mapColors(xp), MAP_COLORS);
  assert.ok(!css.includes(`data-theme="${DEFAULT_THEME}"`));
});

test('themes: each one has its part of themes.css, and nothing else has', () => {
  const styled = new Set([...css.matchAll(/data-theme="([a-z0-9]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...styled].sort(), own.map((t) => t.name).sort());
  for (const t of own) assert.ok(css.includes(`\nhtml[data-theme="${t.name}"] {`), t.name);
});

test('themes: the room the bars take is in plain pixels', () => {
  // frameInsets() in main.js reads these as numbers.
  const bars = [...css.matchAll(/(--bar(?:-top|-left)?):\s*([^;]+);/g)];
  assert.ok(bars.length >= own.length);
  for (const [, name, value] of bars) assert.match(value, /^\d+px$/, `${name}: ${value}`);
});

test('themes: no files from elsewhere', () => {
  // Drawn in CSS and code: no image, no font, no other site.
  assert.ok(!/@import|@font-face/.test(css));
  assert.ok(!/url\(/.test(css.replace(/url\("data:[^"]*"\)/g, '')));
});

const PARTS = ['name', 'alias', 'title', 'desc', 'chips', 'words', 'world', 'map', 'minimap', 'tunes', 'hud'];
const WORDS = ['logo', 'tag', 'windows', 'hand', 'mode', 'kill', 'death', 'boot', 'result', 'ringwarn', 'progress'];
const isColour = (c) => (typeof c === 'number' ? Number.isInteger(c) && c >= 0 && c <= 0xffffff : /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgba?\([\d.,\s]+\)|transparent)$/i.test(c));

test('themes: parts are spelt as the code that reads them does', () => {
  for (const t of own) {
    onlyKnown(t, PARTS, t.name);
    onlyKnown(t.words, WORDS, `${t.name}.words`);
    if (t.hud) assert.ok(HUD_KINDS[t.hud], `${t.name}.hud: ${t.hud}`);
    // The windows it renames are on the page.
    for (const id of Object.keys((t.words || {}).windows || {})) assert.ok(page.includes(`id="${id}"`), `${t.name}: #${id}`);
  }
});

test('themes: the 3D world', () => {
  for (const t of own) {
    const w = t.world;
    onlyKnown(w, [...Object.keys(PLAIN), 'textures'], `${t.name}.world`);
    if (w.crown) assert.ok(CROWNS[w.crown], `${t.name}: ${w.crown}`);
    for (const k of ['fog', 'low', 'mid', 'high', 'outer', 'wall', 'roof', 'rock', 'cover', 'crate', 'trunk', 'fence', 'leaves', 'tank', 'ring', 'tracer', 'shell', 'explosion']) {
      if (w[k] != null) assert.ok(isColour(w[k]), `${t.name}: ${k}`);
    }
    for (const [slot, s] of Object.entries(w.textures || {})) {
      assert.ok(TEXTURE_SLOTS[slot], `${t.name}: ${slot}`);
      assert.ok(PAINTER_NAMES.includes(s.paint), `${t.name}: ${s.paint}`);
    }
    if (w.labels) {
      onlyKnown(w.labels, Object.keys(LABELS), `${t.name}.labels`);
      onlyKnown(w.labels.bar, Object.keys(LABELS.bar), `${t.name}.labels.bar`);
    }
    // One colour, or the inside and the outline.
    for (const [k, m] of Object.entries(w.marks || {})) {
      assert.ok(k in PLAIN.marks, `${t.name}: ${k}`);
      if (Array.isArray(m)) assert.equal(m.length, 2, `${t.name}: ${k}`);
      for (const c of [m].flat()) assert.ok(isColour(c), `${t.name}: ${k}: ${c}`);
    }
    if (w.post) assert.ok(POST_MODES[w.post.mode], `${t.name}: ${w.post.mode}`);
    if (w.post && w.post.mode === 'shades') assert.equal(w.post.colors.length, 4, t.name);
  }
});

test('themes: straight up, a sky is one colour whichever way one faces', () => {
  // The top row of a panorama is a single point overhead. What goes by the
  // compass up to there meets in a star, and a very wide view (:set fov=270)
  // has it on screen all the time, looking straight ahead. (Not blocksky: the
  // corners of its square clouds do meet overhead.)
  let top = null;
  const ctx = {
    fillRect() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (img) => (top = img),
  };
  const before = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
  try {
    for (const name of ['clouds', 'aero', 'sunset', 'engraved']) {
      top = null;
      paint(name, { horizon: '#d8f0fc' });
      assert.ok(top, name);
      for (let c = 0; c < 3; c++) {
        let low = 255;
        let high = 0;
        for (let k = c; k < top.width * 4; k += 4) {
          low = Math.min(low, top.data[k]);
          high = Math.max(high, top.data[k]);
        }
        assert.ok(high - low <= 30, `${name}: ${low} to ${high}`);
      }
    }
  } finally {
    globalThis.document = before;
  }
});

test('themes: maps have colours for everything there is on them', () => {
  const light = (c) => [1, 3, 5].reduce((sum, i, j) => sum + parseInt(c.slice(i, i + 2), 16) * [0.299, 0.587, 0.114][j], 0);
  for (const t of own) {
    onlyKnown(t.map, Object.keys(MAP_COLORS), `${t.name}.map`);
    const col = mapColors(t);
    onlyKnown(col.pickup, Object.keys(MAP_COLORS.pickup), `${t.name}.map.pickup`);
    for (const [k, c] of Object.entries({ ...col, ...col.pickup })) {
      if (typeof c === 'string') assert.ok(isColour(c), `${t.name}: ${k}: ${c}`);
    }
    if (col.shades) {
      for (const c of col.shades) assert.match(c, /^#[0-9a-f]{6}$/i, t.name);
      const at = col.shades.map(light);
      assert.deepEqual([...at].sort((a, b) => a - b), at, `${t.name}: from dark to light`);
    }
    for (const what of ['武器', '回復', 'グレネード', '弾薬', '戦車', 'リング']) assert.ok(mapLegend(col).includes(what), `${t.name}: ${what}`);
  }
});

/// Lines of wording: [class, text …], with something to read among them
/// and nothing that a missing fact leaves behind.
function checkLines(lines, where) {
  assert.ok(Array.isArray(lines) && lines.length > 0, where);
  assert.ok(lines.some(([cls, ...texts]) => cls || texts.some(Boolean)), where);
  for (const [cls, ...texts] of lines) {
    assert.match(cls, /^[a-z ]*$/, where);
    assert.ok(texts.length > 0, where);
    for (const text of texts) {
      assert.equal(typeof text, 'string', where);
      assert.ok(!/undefined|null|NaN|\[object/.test(text), `${where}: ${text}`);
      if (cls.split(' ').includes('px')) checkDots(text, where);
    }
  }
}

/// A text in big dots: made of the letters there are.
function checkDots(text, where) {
  for (const ch of text.replace(/ /g, '')) assert.ok(lettering(ch).includes('M'), `${where}: no "${ch}" in ${text}`);
}

test('themes: what they say about kills, deaths and results', () => {
  const how = 'AR · ヘッドショット · 45 m';
  const kills = [
    { killer: 'hjkl', victim: 'bot-1', mine: false, self: false, ring: false, how },
    { killer: 'hjkl', victim: 'bot-1', mine: true, self: false, ring: false, how },
    { killer: 'bot-1', victim: 'bot-1', mine: false, self: true, ring: false, how: 'グレネード' },
    { killer: 'bot-1', victim: 'bot-1', mine: false, self: false, ring: true, how: 'リング' },
  ];
  const deaths = [];
  for (const count of [null, 0, 3]) {
    deaths.push({ name: 'hjkl', killer: 'bot-1', ring: false, how, count, kills: 2 });
    deaths.push({ name: 'hjkl', killer: null, ring: true, how: 'リング', count, kills: 0 });
    deaths.push({ name: 'hjkl', killer: null, ring: false, how: 'グレネード', count, kills: 0 });
  }
  const results = [
    { name: 'hjkl', rank: 1, tied: false, total: 8, kills: 12, deaths: 3, won: true },
    { name: 'hjkl', rank: 8, tied: false, total: 8, kills: 0, deaths: 9, won: false },
    { name: 'hjkl', rank: 1, tied: true, total: 8, kills: 0, deaths: 0, won: false },
  ];
  for (const t of own) {
    const w = t.words || {};
    for (const k of w.kill ? kills : []) {
      const said = w.kill(k);
      assert.equal(said.length, 2, t.name);
      checkLines([['', ...said]], `${t.name}.kill`);
      // Whoever is down is named.
      assert.ok(said.join(' ').includes('bot-1'), `${t.name}: ${said}`);
      if (k.killer === 'hjkl' && !k.mine) assert.ok(said.join(' ').includes('hjkl'), `${t.name}: ${said}`);
    }
    for (const d of w.death ? deaths : []) {
      checkLines(w.death(d), `${t.name}.death`);
      if (d.killer) assert.ok(w.death(d).flat().join(' ').includes(d.killer), `${t.name}: by whom`);
    }
    for (const d of w.boot ? deaths : []) checkLines(w.boot(d), `${t.name}.boot`);
    for (const r of w.result ? results : []) checkLines(w.result(r), `${t.name}.result`);
    // Where a place is told in words, so is that it is shared.
    if (w.result && /位|い /.test(w.result(results[1]).flat().join(' '))) assert.match(w.result(results[2]).flat().join(' '), /タイ/, t.name);
    if (w.ringwarn) assert.match(w.ringwarn(12, 5), /12.*5/, t.name);
    if (w.mode) assert.ok(w.mode('NORMAL').includes('NORMAL'), t.name);
  }
});

test('themes: titles in big dots use letters there are', () => {
  for (const t of own) {
    const { logo } = t.words || {};
    if (logo && logo.px) checkDots(logo.px, t.name);
  }
  // One that is not there is left out, without a gap.
  assert.equal(lettering('A~'), lettering('A'));
});

test('themes: tunes are notes a synthesizer can play', () => {
  for (const t of own) {
    onlyKnown(t.tunes, Object.keys(EVENT_SOUNDS), `${t.name}.tunes`);
    for (const [ev, notes] of Object.entries(t.tunes || {})) {
      assert.ok(notes.length > 0, `${t.name}: ${ev}`);
      for (const [at, freq, dur, type, gain, to] of notes) {
        const where = `${t.name}: ${ev}: ${[at, freq, dur, type, gain, to]}`;
        assert.ok(at >= 0 && at < 10, where);
        assert.ok(freq >= 20 && freq <= 12000, where);
        assert.ok(dur > 0.01 && dur < 6, where);
        assert.ok(['sine', 'square', 'triangle', 'sawtooth'].includes(type), where);
        assert.ok(gain > 0, where);
        assert.ok(to === undefined || (to >= 20 && to <= 12000), where);
      }
      // Those that sound together must not clip.
      for (const [t0] of notes) {
        const together = notes.filter(([at, , dur]) => at <= t0 && t0 < at + dur).reduce((sum, n) => sum + n[4], 0);
        assert.ok(together <= 1, `${t.name}: ${ev}: ${together} at ${t0} s`);
      }
      // Being hit must not drown out the rest: short.
      if (ev === 'error2') assert.ok(Math.max(...notes.map(([at, , dur]) => at + dur)) <= 0.5, t.name);
    }
  }
});

test('themes: they change how things look, not what is known', () => {
  // The minimap comes with a theme but is there for everyone.
  assert.deepEqual(OPTIONS.minimap.values, ['auto', 'on', 'off']);
  const s = new Settings(mem());
  assert.equal(s.command('minimap=on').error, null);
  assert.equal(s.command('noworldtheme').error, null);
  assert.equal(s.get('worldtheme'), false);
});

test('the theme picker: moving tries one on, Enter keeps it, Esc does not', () => {
  const seen = [];
  const act = new Proxy({}, { get: (_, name) => (...args) => seen.push([name, ...args]) });
  const vim = new Vim(new Settings(null), act, () => 0);
  vim.mode = 'theme';
  const press = (key, repeat = false) => {
    seen.length = 0;
    vim.key({ type: 'down', key, code: `Key${key.toUpperCase()}`, repeat });
    return seen.filter(([name]) => name.startsWith('theme') || name === 'command');
  };
  assert.deepEqual(press('j'), [['themeMove', 1, false]]);
  assert.deepEqual(press('j', true), [['themeMove', 1, false]]);
  assert.deepEqual(press('k'), [['themeMove', -1, false]]);
  press('3');
  assert.deepEqual(press('j'), [['themeMove', 3, false]]);
  press('g');
  assert.deepEqual(press('g'), [['themeMove', 0, true]]);
  assert.deepEqual(press('G'), [['themeMove', -1, true]]);
  press('2');
  assert.deepEqual(press('G'), [['themeMove', 1, true]]);
  press('4');
  assert.deepEqual(press('Enter'), [['themeMove', 3, true], ['themeKeep']]);
  assert.deepEqual(press('Enter'), [['themeKeep']]);
  assert.deepEqual(press('Escape'), [['themeCancel']]);
  assert.deepEqual(press(':'), [['themeCancel'], ['command']]);
  // Keys that mean nothing here do nothing.
  assert.deepEqual(press('f'), []);
});

test('the theme picker on a phone: k and j are in one place in every theme', () => {
  // The keys stand over the task bar, which is as high as the theme has it:
  // here they stand clear of the highest one instead.
  const bars = [...(baseCss + css).matchAll(/--bar:\s*(\d+)px/g)].map((m) => Number(m[1]));
  assert.ok(bars.length > 5 && Math.max(...bars) > 0);
  const up = /#touchpad\[data-scene="theme"\]\s*\{\s*bottom:\s*(\d+)px;?\s*\}/.exec(baseCss);
  assert.ok(up, 'a place of its own');
  assert.ok(Number(up[1]) > Math.max(...bars), `${up[1]} px, over ${Math.max(...bars)} px`);
  // And no theme moves or resizes the pad or its keys: they only paint them.
  const rules = [...css.matchAll(/([^{};]*#touchpad[^{}]*)\{([^{}]*)\}/g)];
  assert.ok(rules.length > 10);
  for (const [, sel, body] of rules) {
    for (const p of body.split(';').map((d) => d.split(':')[0].trim()).filter(Boolean)) {
      assert.match(p, /^(border(-.*)?|background|color|box-shadow|text-shadow|font-family|font-weight)$/, `${sel.trim()}: ${p}`);
    }
  }
});

test('trees: a trunk ends inside its crown', () => {
  // The crown as drawn (render.js): 5 m high, `r` in radius, from `base` up.
  const g = CROWNS.cone();
  const p = g.index ? g.toNonIndexed().attributes.position : g.attributes.position;
  const heightAt = (x, z, r, base) => {
    let top = -Infinity;
    for (let i = 0; i < p.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [p.getX(i + k) * r, base + 2.5 + p.getY(i + k) * 5, p.getZ(i + k) * r]);
      const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
      if (Math.abs(d) < 1e-9) continue;
      const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
      const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
      top = Math.max(top, u * a[1] + v * b[1] + (1 - u - v) * c[1]);
    }
    return top;
  };
  for (const r of [1.8, 2.2, 3]) {
    for (const base of [2.2, 2.7, 3.2]) {
      const top = trunkTop([0, 0, r, base], 7);
      assert.ok(top > base + 1, `up into the crown: ${top}`);
      for (const [x, z] of [[0.3, 0.3], [0.3, -0.3], [-0.3, 0.3], [-0.3, -0.3]]) {
        assert.ok(heightAt(x, z, r, base) > top, `r ${r}, from ${base} m: the corner at ${top.toFixed(2)} m under ${heightAt(x, z, r, base).toFixed(2)} m`);
      }
    }
  }
});

test('what is see-through is drawn in its place among the ring\'s wall', () => {
  const ring = { x: 100, z: -50, r: 40 };
  const at = (x, y = 5, z = 0) => ({ x: ring.x + x, y, z: ring.z + z });
  const when = (eye, there) => drawnWhen(ring, eye, there);
  const { behind, far, inside, near, before } = DRAWN;
  assert.ok(behind < far && far < inside && inside < near && near < before);
  // From inside the circle the wall is behind who is in it, and in front of
  // who is out of it.
  assert.equal(when(at(-20), at(-10)), before);
  assert.equal(when(at(-20), at(39)), before);
  assert.equal(when(at(-20), at(41)), behind);
  assert.equal(when(at(0), at(0, 5, 90)), behind);
  // From outside: between the halves, behind both, this side of both.
  assert.equal(when(at(-60), at(0)), inside);
  assert.equal(when(at(-60), at(60)), behind);
  assert.equal(when(at(-60), at(-45)), before);
  assert.equal(when(at(-60), at(-90)), before);
  // Past it, where no wall is on the way.
  assert.equal(when(at(-60, 5, 50), at(60, 5, 50)), before);
  // Over the wall, from high up: in through the open top, and out below it.
  assert.equal(when(at(-60, 300), at(30)), before);
  assert.equal(when(at(-60, 300), at(45)), behind);
  assert.equal(when(at(0, 300), at(0)), before);
  // No ring; and the eye itself.
  assert.equal(drawnWhen(null, at(-60), at(60)), before);
  assert.equal(when(at(0), at(0)), before);
});
