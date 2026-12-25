import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TouchPad, HeldKeys, SCENES, NUMBERS, sideLayout } from '../../web/js/touch.js';
import { Vim } from '../../web/js/vim.js';
import { Settings } from '../../web/js/settings.js';

// Just enough of a DOM for the pad: elements with children, classes,
// dataset and listeners, and a window that keeps its listeners.
class El {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = { setProperty() {} };
    this.listeners = {};
    this.className = '';
    const cls = new Set();
    this.classList = {
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
      toggle: (c, on = !cls.has(c)) => (on ? cls.add(c) : cls.delete(c), on),
    };
  }
  set textContent(t) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.text = t;
  }
  appendChild(c) {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  prepend(c) {
    c.parentNode = this;
    this.children.unshift(c);
  }
  replaceChild(n, old) {
    const i = this.children.indexOf(old);
    old.parentNode = null;
    n.parentNode = this;
    this.children[i] = n;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  fire(type, e) {
    for (const fn of this.listeners[type] || []) fn(e);
  }
  all() {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll() {
    return this.all().filter((e) => e.tag === 'button' && e.dataset.key);
  }
  querySelector(sel) {
    const key = /data-key="(.+)"/.exec(sel)[1];
    return this.querySelectorAll().find((b) => b.dataset.key === key) || null;
  }
}

const win = new El('window');
win.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.window = win;
globalThis.document = { createElement: (t) => new El(t), body: new El('body') };

function setup() {
  const s = new Settings(null);
  const log = [];
  const act = new Proxy({}, { get: (_, name) => (...a) => log.push([name, ...a]) });
  const vim = new Vim(s, act, () => 0);
  vim.mode = 'normal';
  const root = new El('div');
  const pad = new TouchPad(root, s, (ev) => vim.key(ev));
  pad.setScene('combat');
  const button = (key) => root.querySelector(`button[data-key="${key}"]`);
  const ev = (pointerId) => ({ pointerId, preventDefault() {}, stopPropagation() {} });
  return { vim, log, pad, root, button, ev };
}

const moves = (log) => log.filter((l) => l[0] === 'move');

test('touch: a key held when killed is let go (the wait pad has no hjkl)', () => {
  const { log, pad, button, ev, vim } = setup();
  button('k').fire('pointerdown', ev(1));
  assert.deepEqual(moves(log), [['move', 'fwd', true]]);
  pad.setScene('wait');
  assert.deepEqual(moves(log).at(-1), ['move', 'fwd', false]);
  assert.equal(vim.held.size, 0);
  // Respawned: the fighting pad is back and nothing walks.
  pad.setScene('combat');
  assert.equal(button('k').classList.contains('down'), false);
  assert.equal(moves(log).length, 2);
});

test('touch: walking up to a tank keeps the key held (only the right pad changes)', () => {
  const { log, pad, button, ev } = setup();
  const left = button('k');
  left.fire('pointerdown', ev(1));
  pad.setScene('boarding');
  assert.equal(button('k'), left, 'the left pad is not rebuilt');
  assert.deepEqual(moves(log), [['move', 'fwd', true]]);
  left.fire('pointerup', ev(1));
  assert.deepEqual(moves(log).at(-1), ['move', 'fwd', false]);
});

test('touch: a finger lifted off its key (anywhere) still lets it go', () => {
  const { log, button, ev } = setup();
  button('h').fire('pointerdown', ev(7));
  win.fire('pointercancel', ev(7));
  assert.deepEqual(moves(log), [['move', 'left', true], ['move', 'left', false]]);
  // Its own pointerup afterwards changes nothing.
  button('h').fire('pointerup', ev(7));
  assert.equal(moves(log).length, 2);
});

test('touch: every finger off the screen lets every key go', () => {
  const { log, button, ev } = setup();
  button('k').fire('pointerdown', ev(1));
  button('l').fire('pointerdown', ev(2));
  win.fire('touchend', { touches: { length: 0 } });
  assert.deepEqual(moves(log).slice(2), [['move', 'fwd', false], ['move', 'right', false]]);
});

test('touch: releaseAll and releaseShift end walking and sneaking', () => {
  const { log, pad, button, ev } = setup();
  button('Shift').fire('pointerdown', ev(3));
  button('j').fire('pointerdown', ev(4));
  assert.equal(pad.shiftOn, true);
  pad.releaseAll();
  pad.releaseShift();
  assert.equal(pad.shiftOn, false);
  assert.equal(button('Shift').classList.contains('on'), false);
  assert.deepEqual(
    log.filter((l) => l[0] === 'move' || l[0] === 'sneak'),
    [['sneak', true], ['move', 'back', true], ['move', 'back', false], ['sneak', false]],
  );
});

test('touch: HeldKeys sends each up once and keeps only the keys still shown', () => {
  const sent = [];
  const h = new HeldKeys((e) => sent.push(e.key));
  h.press(1, 'k', { key: 'k' });
  h.press(2, 'f', { key: 'f' });
  h.keep(new Set(['k']));
  assert.deepEqual(sent, ['f']);
  assert.equal(h.release(2), false);
  h.press(1, 'h', { key: 'h' }); // the same finger on another key
  assert.deepEqual(sent, ['f', 'k']);
  h.releaseAll();
  assert.deepEqual(sent, ['f', 'k', 'h']);
  assert.equal(h.size, 0);
});

test('touch: sideLayout tells which side of the pad changes', () => {
  assert.equal(sideLayout(SCENES.combat, 'left'), sideLayout(SCENES.boarding, 'left'));
  assert.notEqual(sideLayout(SCENES.combat, 'right'), sideLayout(SCENES.boarding, 'right'));
  assert.notEqual(sideLayout(SCENES.combat, 'left'), sideLayout(SCENES.wait, 'left'));
  assert.notEqual(sideLayout(SCENES.combat, 'left'), sideLayout(SCENES.tank, 'left'));
});

/// Taps keys of the pad, one finger each time.
function tap(button, ev, ...keys) {
  for (const key of keys) {
    const b = button(key);
    assert.ok(b, `${key} is on the pad`);
    b.fire('pointerdown', ev(9));
    b.fire('pointerup', ev(9));
  }
}

test('touch: the number keys give every count (5k, 12l, 4dd)', () => {
  const { log, button, ev } = setup();
  const does = (name) => log.filter((l) => l[0] === name);
  for (let d = 0; d <= 9; d++) assert.ok(NUMBERS.flat().includes(String(d)), `${d}`);
  assert.equal(button('5'), null, 'not there until asked for');
  tap(button, ev, '123', '5');
  assert.ok(button('5') && button('123').classList.contains('on'), 'they stay for the next digit');
  tap(button, ev, 'k');
  assert.deepEqual(does('moveTimed'), [['moveTimed', 'fwd', 5]]);
  assert.equal(button('5'), null, 'gone with the key the number was for');
  assert.ok(button('f'));
  tap(button, ev, '123', '1', '0', 'l');
  assert.deepEqual(does('moveTimed').at(-1), ['moveTimed', 'right', 10]);
  tap(button, ev, '123', '4', 'dd');
  assert.deepEqual(does('throw'), [['throw', 4]]);
  // Put away again without a number.
  tap(button, ev, '123', '123');
  assert.equal(button('5'), null);
});

test('touch: the numbers go when what is going on changes, and keep what is held', () => {
  const { log, pad, button, ev } = setup();
  const k = button('k');
  k.fire('pointerdown', ev(1));
  tap(button, ev, '123');
  assert.equal(button('k'), k, 'walking on: the left side is not touched');
  assert.deepEqual(moves(log), [['move', 'fwd', true]]);
  pad.setScene('boarding');
  assert.ok(button('5'), 'next to a tank there are numbers too');
  pad.setScene('down');
  assert.equal(button('5'), null);
  assert.equal(button('s'), null, 'no window opens under the stop screen');
  pad.setScene('combat');
  assert.equal(button('5'), null);
});
