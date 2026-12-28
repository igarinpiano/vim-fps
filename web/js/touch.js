// On-screen keys for phones and tablets. Each button sends the same key
// events a keyboard would, so the modes and rules stay exactly the same
// (no aiming by dragging: still no "mouse").
//
// The keys on screen follow what is going on (a "scene"): fighting shows
// the full pad, a menu only what moves and picks, watching the camera keys,
// and so on. Pure layout data: `SCENES` below.

const HJKL = [
  [null, 'k', null],
  ['h', 'j', 'l'],
];
const UP_DOWN = [
  [null, 'k', null],
  [null, 'j', null],
];

/// A key is: one character ('f', ':', 'N' — capitals are sent with Shift),
/// 'Escape' / 'Enter' / 'Shift' (a toggle), two keys in a row ('dd', 'gt',
/// 'gg'), Ctrl with a letter ('^d'), or '123' (NUMBERS on and off).
export const SCENES = {
  // Fighting on foot (NORMAL and VIEW).
  combat: {
    left: HJKL,
    right: [
      ['Escape', 'v', 'f'],
      ['dd', 'r', 'y'],
      [',', '.', '~'],
      ['s', 'm', '*'],
      ['Shift', 'i', ':'],
      ['Enter', 'gt', '123'],
    ],
    shiftCase: true,
  },
  // The same, next to a tank nobody is in: e (get in) where ⏎ was.
  boarding: {
    left: HJKL,
    right: [
      ['Escape', 'v', 'f'],
      ['dd', 'r', 'y'],
      [',', '.', '~'],
      ['s', 'm', '*'],
      ['Shift', 'i', ':'],
      ['e', 'gt', '123'],
    ],
    hint: { e: '乗る' },
    shiftCase: true,
  },
  // Driving a tank.
  tank: {
    left: HJKL,
    right: [
      ['Escape', 'v', 'f'],
      [',', '.', '~'],
      ['e', 'm', '*'],
      ['i', ':', '123'],
    ],
    hint: { e: '降りる', v: '構え', f: '砲撃', k: '前進', j: '後退', h: '左旋回', l: '右旋回' },
    shiftCase: true,
  },
  // Killed: under the stop screen, until the respawn.
  down: {
    left: [],
    right: [['i', ':']],
    hint: { i: '会話' },
  },
  // Out of the game for now, and the result screen.
  wait: {
    left: [],
    right: [['m', 'i', ':']],
    hint: { m: '地図', i: '会話' },
  },
  // The result screen with a ranking longer than its box: j / k scroll it.
  results: {
    left: UP_DOWN,
    right: [['m', 'i', ':']],
    hint: { k: '上へ', j: '下へ', m: '地図', i: '会話' },
  },
  // Title menu.
  menu: {
    left: UP_DOWN,
    right: [[':', 'Enter']],
    hint: { Enter: '決定' },
  },
  // A message window (:help, :spec ...).
  msg: {
    left: HJKL,
    right: [
      ['gg', 'G', 'Escape'],
      ['^u', '^d', ':'],
    ],
    hint: { gg: '先頭', G: '末尾', '^u': '半頁↑', '^d': '半頁↓', Escape: '閉じる' },
  },
  // The custom match form.
  form: {
    left: HJKL,
    right: [
      ['H', 'L', 'Escape'],
      [null, ':', 'Enter'],
    ],
    hint: { H: '−5', L: '+5', Enter: '開始', Escape: '戻る' },
  },
  inventory: {
    left: UP_DOWN,
    right: [
      ['gg', 'G', 'Escape'],
      [null, null, 'Enter'],
    ],
    hint: { gg: '先頭', G: '末尾', Enter: '決定' },
  },
  // The theme picker (:theme).
  theme: {
    left: UP_DOWN,
    right: [['Escape', 'Enter']],
    hint: { Escape: '戻す', Enter: '決定' },
  },
  // The benchmark (:bench).
  bench: {
    left: [['h', null, 'l']],
    right: [
      ['r', 't', 'Escape'],
      [null, null, 'y'],
    ],
    hint: { h: '左', l: '右', r: 'もう一度', t: '表', y: 'コピー', Escape: '閉じる' },
  },
  map: {
    left: [],
    right: [['Escape']],
    hint: { Escape: '閉じる' },
  },
  // Typing (chat, command line): the phone's own keyboard is up.
  typing: {
    left: [],
    right: [['Escape']],
    hint: { Escape: '取り消し' },
  },
  // Watching a player (their eyes, or the automatic camera).
  watch: {
    left: [['N', null, 'n']],
    right: [
      ['a', 'o', 'O'],
      ['m', 'i', ':'],
    ],
    hint: { N: '前の人', n: '次の人', a: '自動', o: '自由', O: '空から', m: '地図', i: '会話' },
  },
  // Watching with the free camera or from the sky.
  fly: {
    left: [
      ['K', 'k', 'u'],
      ['h', 'j', 'l'],
      ['J', null, 'd'],
    ],
    right: [
      ['a', 'n', 'N'],
      ['o', 'O', 'm'],
      [',', '.', 'Shift'],
      ['i', ':', null],
    ],
    hint: { K: '上', J: '下', u: '見上げ', d: '見下ろ', a: '自動', n: '次の人', N: '前の人', o: '自由', O: '空から', m: '地図', Shift: '速く' },
  },
};

/// The number keys, for counts (5k, 3dd, 2,): '123' puts them where the
/// right side was. They go again with the key the number was for.
export const NUMBERS = [
  ['Escape', ',', '.'],
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['dd', '0', '123'],
];

const LABEL = { Escape: 'Esc', Shift: 'Shift', Enter: '⏎', '^d': '^d', '^u': '^u' };

/// The key events (key, with Ctrl / Shift) one press of a pad key sends.
export function keysOf(token) {
  if (token.length === 2 && token[0] === '^') return [{ key: token[1], ctrl: true }];
  if (token.length === 2) return [...token].map((key) => ({ key }));
  return [{ key: token }];
}

/// The pad keys held down, one per finger (pointer id). A key is let go
/// however its finger leaves: lifted anywhere on the screen, cancelled by
/// the system, the page hidden, or its button taken off the pad (a new
/// scene, such as being killed). Without this, a key whose button vanished
/// under the finger never got its "up": walking went on after the respawn.
export class HeldKeys {
  constructor(send) {
    this.send = send;
    this.byPointer = new Map(); // pointer id -> { key, up }
  }

  /// A finger pressed `key`; `up` is the event that lets it go.
  press(pointerId, key, up) {
    this.release(pointerId);
    this.byPointer.set(pointerId, { key, up });
  }

  /// The finger left: send its key's "up" (once). True if it held one.
  release(pointerId) {
    const h = this.byPointer.get(pointerId);
    if (!h) return false;
    this.byPointer.delete(pointerId);
    this.send(h.up);
    return true;
  }

  /// Let go of every key not in `keys` (the buttons still on the pad).
  keep(keys) {
    for (const [id, h] of [...this.byPointer]) {
      if (!keys.has(h.key)) this.release(id);
    }
  }

  releaseAll() {
    for (const id of [...this.byPointer.keys()]) this.release(id);
  }

  has(key) {
    for (const h of this.byPointer.values()) if (h.key === key) return true;
    return false;
  }

  get size() {
    return this.byPointer.size;
  }
}

/// What a side of a scene looks like: a side is only rebuilt when this
/// changes, so a key held on the left pad survives the right pad changing
/// (walking up to a tank swaps ⏎ for e).
export function sideLayout(scene, side) {
  const rows = scene[side] || [];
  const hints = rows.flat().map((k) => (k && scene.hint && scene.hint[k]) || '');
  return JSON.stringify([rows, hints]);
}

export class TouchPad {
  constructor(root, settings, send) {
    this.root = root;
    this.s = settings;
    this.send = send;
    this.active = false;
    this.shiftOn = false;
    this.numbers = false;
    this.scene = null;
    this.held = new HeldKeys(send);
    this.pads = { left: null, right: null };
    this.layout = { left: null, right: null };
    this.setScene('menu');
    this.update();
    settings.onChange((k) => {
      if (k === 'touch') this.update();
    });
    if (window.matchMedia) {
      const mq = window.matchMedia('(pointer: coarse)');
      if (mq.addEventListener) mq.addEventListener('change', () => this.update());
    }
    // Some phones and tablets do not report a coarse pointer: the first
    // touch counts as one.
    this.touched = false;
    window.addEventListener(
      'touchstart',
      () => {
        if (!this.touched) {
          this.touched = true;
          this.update();
        }
      },
      { passive: true },
    );
    // Fast taps on the keys must not zoom the page. iOS Safari still zooms
    // on a double tap now and then despite touch-action (also when the
    // second tap lands in a gap between keys), so the touch end of every
    // tap on the pad is cancelled: the keys work on pointer events, which
    // have already fired by then.
    const stop = (e) => {
      if (e.cancelable) e.preventDefault();
    };
    root.addEventListener('touchend', stop, { passive: false });
    root.addEventListener('dblclick', stop);
    // Two fingers on the pad (two keys at once) must not pinch-zoom either.
    root.addEventListener('touchmove', stop, { passive: false });
    root.addEventListener('gesturestart', stop);
    // A finger lifted (or cancelled) somewhere else than on its key still
    // lets the key go.
    const lifted = (e) => {
      if (this.held.release(e.pointerId)) this.markDown();
    };
    window.addEventListener('pointerup', lifted, true);
    window.addEventListener('pointercancel', lifted, true);
    // Every finger off the screen: nothing can still be held. (On some
    // phones the touch of a button taken off the page never reports back.)
    const allUp = (e) => {
      if (e.touches && e.touches.length === 0 && this.held.size) this.releaseAll();
    };
    window.addEventListener('touchend', allUp, { capture: true, passive: true });
    window.addEventListener('touchcancel', allUp, { capture: true, passive: true });
  }

  wanted() {
    const t = this.s.get('touch');
    if (t === 'on') return true;
    if (t === 'off') return false;
    return this.touched || !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  }

  update() {
    this.active = this.wanted();
    this.root.classList.toggle('hidden', !this.active);
    document.body.classList.toggle('touch', this.active);
  }

  /// Show the keys of a scene (a name in SCENES). A held key whose button
  /// is not on the new pad is let go here.
  setScene(name) {
    if (!SCENES[name]) name = 'combat';
    if (name === this.scene) return;
    this.scene = name;
    this.root.dataset.scene = name;
    if (!SCENES[name].right.flat().includes('123')) this.numbers = false;
    this.build();
  }

  /// The number keys in place of the right side, or that side back.
  showNumbers(on) {
    if (on === this.numbers) return;
    this.numbers = on;
    this.build();
  }

  /// Let go of every key a finger holds (killed, respawned, the page left).
  releaseAll() {
    this.held.releaseAll();
    this.markDown();
  }

  /// Show as pressed exactly the keys a finger holds.
  markDown() {
    for (const b of this.root.querySelectorAll('button[data-key]')) {
      const key = b.dataset.key;
      // Shift is a toggle and dd / gt light up only while touched.
      if (key !== 'Shift' && key.length !== 2) b.classList.toggle('down', this.held.has(key));
    }
  }

  /// Turn the Shift toggle off (a respawn or a new match starts without
  /// sneaking).
  releaseShift() {
    if (!this.shiftOn) return;
    this.shiftOn = false;
    const b = this.root.querySelector('button[data-key="Shift"]');
    if (b) b.classList.remove('on');
    this.send(this.ev('up', 'Shift'));
  }

  ev(type, key, ctrl = false) {
    const code = `Touch-${key}`;
    return { type, key, code, shift: this.shiftOn || (key.length === 1 && key !== key.toLowerCase()), ctrl, repeat: false };
  }

  build() {
    const scene = this.numbers ? { ...SCENES[this.scene], right: NUMBERS } : SCENES[this.scene];
    for (const side of ['left', 'right']) {
      const layout = sideLayout(scene, side);
      if (this.pads[side] && this.layout[side] === layout && this.pads[side].parentNode === this.root) continue;
      const pad = document.createElement('div');
      pad.className = `pad ${side}`;
      const rows = scene[side] || [];
      const cols = rows.reduce((n, r) => Math.max(n, r.length), 0);
      pad.style.setProperty('--cols', String(Math.max(1, cols)));
      for (const row of rows) {
        for (let i = 0; i < cols; i++) {
          const key = row[i] ?? null;
          const b = document.createElement('button');
          b.type = 'button';
          if (!key) {
            b.className = 'blank';
            b.disabled = true;
          } else {
            const label = document.createElement('span');
            label.textContent = LABEL[key] || key;
            b.appendChild(label);
            const hint = scene.hint && scene.hint[key];
            if (hint) {
              const small = document.createElement('small');
              small.textContent = hint;
              b.appendChild(small);
              b.classList.add('hinted');
            }
            b.dataset.key = key;
            if (key === 'f') b.classList.add('fire');
            if ((key === 'Shift' && this.shiftOn) || (key === '123' && this.numbers)) b.classList.add('on');
            this.bind(b, key);
          }
          pad.appendChild(b);
        }
      }
      if (this.pads[side] && this.pads[side].parentNode === this.root) this.root.replaceChild(pad, this.pads[side]);
      else if (side === 'left') this.root.prepend(pad);
      else this.root.appendChild(pad);
      this.pads[side] = pad;
      this.layout[side] = layout;
    }
    // Keys whose buttons are gone are let go now: their fingers' "up"
    // would never come.
    const keys = new Set([...(scene.left || []), ...(scene.right || [])].flat().filter(Boolean));
    this.held.keep(keys);
    this.markDown();
  }

  bind(b, key) {
    const combo = key.length === 2;
    const down = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (key === 'Shift') {
        // A toggle: sneak stays on until pressed again.
        this.shiftOn = !this.shiftOn;
        b.classList.toggle('on', this.shiftOn);
        this.send(this.ev(this.shiftOn ? 'down' : 'up', 'Shift'));
        return;
      }
      if (key === '123') {
        this.showNumbers(!this.numbers);
        return;
      }
      if (combo) {
        // Two keys in a row (dd, gt, gg) or Ctrl with a letter (^d).
        b.classList.add('down');
        for (const k of keysOf(key)) {
          this.send(this.ev('down', k.key, !!k.ctrl));
          this.send(this.ev('up', k.key, !!k.ctrl));
        }
        this.showNumbers(false);
        return;
      }
      // Shift on while fighting: hjkl become HJKL (fast look in VIEW).
      const shifted = SCENES[this.scene].shiftCase && this.shiftOn && /^[hjkl]$/.test(key);
      const k = shifted ? key.toUpperCase() : key;
      // The "up" is made now, so it matches this press whatever happens
      // to the pad before the finger leaves.
      this.held.press(e.pointerId, key, { ...this.ev('up', key), code: `Touch-${key}` });
      this.send({ ...this.ev('down', k), code: `Touch-${key}` });
      // (A number stays up for its next digit.)
      if (!/^\d$/.test(key)) this.showNumbers(false);
      this.markDown();
    };
    const up = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (combo) b.classList.remove('down');
      if (key === 'Shift' || key === '123' || combo) return;
      this.held.release(e.pointerId);
      this.markDown();
    };
    b.addEventListener('pointerdown', down);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', (e) => {
      if (b.classList.contains('down')) up(e);
    });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}
