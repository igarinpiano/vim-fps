// The Vim-like key machine. Turns key events into game actions, one mode at
// a time — nothing is usable from two modes at once.
//
//   NORMAL     hjkl walk (Shift held = sneak), {n}hjkl walk n metres,
//              f fire/use, {n}dd grenade, r reload, y pick up, gt swap gun,
//              {n}, {n}. turn, ~ about-face, * spot, v VIEW, s inventory,
//              m map, i/I chat, : command (any other key does nothing),
//              Esc stops a walk or turn that is still going
//              e get into / out of a tank (in one: k/j drive, h/l turn)
//   VIEW       hjkl look (Shift = fast), {n}hjkl n steps, f fire, {n}dd
//              throw, r reload, v scope, Esc back. Held hjkl turn at one
//              steady speed at the first stage, and speed up only at the
//              second (v again: the scope)
//   INVENTORY  j/k select, gg/G, {n}, Enter/Esc/s close
//   MAP        Esc/m/q close
//   SPECTATE   watching: a automatic camera on/off, n/N next/previous
//              player, o free camera (hjkl
//              move, H/L faster, K/J up/down, , . turn), O view from the
//              sky (hjkl pan, K/J height), m map of everyone, i chat.
//              A replay: Space stop / go, {n}[ ] 5 s back / on, { } the kill
//              before / after, ( ) one moment, < > slower / faster, gg/G
//              its start / end
//   CUSTOM     custom match form: j/k row, h/l value (H/L by 5), Enter
//              start, Esc back
//   THEME      (:theme) j/k, gg/G, {n} try a theme on, Enter keep it,
//              Esc/q back to the one before
//   BENCH      (:bench) h/l along the graph, gg/G its ends, t the numbers, y
//              copy, r once more, Esc/q/Enter close
//   MENU       the title: j/k, gg/G, {n} select, Enter pick
//   MESSAGE    (:help, :options, :spec ...) j/k scroll, Ctrl-d/u half page,
//              Ctrl-f/b page, gg/G top/bottom, h/l sideways, Enter/Esc/q close
//
// Pure: the caller passes key events in and gets callbacks out.

export const MODES = {
  normal: 'NORMAL',
  view: 'VIEW',
  inventory: 'INVENTORY',
  map: 'MAP',
  insert: 'INSERT',
  command: 'COMMAND',
  menu: 'MENU',
  msg: 'MESSAGE',
  spectate: 'SPECTATE',
  form: 'CUSTOM',
  theme: 'THEME',
  bench: 'BENCH',
};

/// Modes with a list or a page, where a held key keeps going (OS repeat).
const REPEAT_MODES = ['inventory', 'menu', 'msg', 'theme', 'bench'];

const MOVE_KEYS = ['h', 'j', 'k', 'l'];

/// The largest count; one typed longer is this.
const COUNT_MAX = '99999';

/// The key of an event, as without Caps Lock: a capital is a letter with
/// Shift, whatever the light on the keyboard says.
export function plainKey({ key, shift, caps }) {
  if (!caps || !/^[a-z]$/i.test(key)) return key;
  return shift ? key.toUpperCase() : key.toLowerCase();
}

export class Vim {
  /// settings: { get(name) }, act: object of callbacks (all optional).
  constructor(settings, act, now = () => Date.now()) {
    this.s = settings;
    this.act = act;
    this.now = now;
    this.mode = 'menu';
    this.count = '';
    this.pending = '';
    this.pendingAt = 0;
    // physical key code -> {kind:'move'|'look'|'fire', dir}
    this.held = new Map();
    // The walking keys held when a mode was left: { mode, keys }.
    this.parked = null;
    // What is watched is a replay: SPECTATE has its keys, too.
    this.replay = false;
  }

  call(name, ...args) {
    const fn = this.act[name];
    if (fn) return fn(...args);
    return undefined;
  }

  setMode(mode) {
    if (mode === this.mode) return;
    if (mode === 'map') this.mapReturn = this.mode === 'spectate' ? 'spectate' : 'normal';
    // Walking stops (the keys mean something else in another mode), but a
    // key still down on the way back walks on: its press does not come again.
    const walking = [...this.held].filter(([, h]) => h.kind === 'move');
    const parked = walking.length ? { mode: this.mode, keys: new Map(walking) } : this.parked;
    this.releaseAll();
    this.parked = parked;
    this.count = '';
    this.pending = '';
    const prev = this.mode;
    this.mode = mode;
    this.call('mode', mode, prev);
    this.showcmd();
    this.walkOn();
  }

  /// Into a mode with a window or a view of its own, unless the game says
  /// (with true) that it is closed just now: you are down, and the stop
  /// screen would cover it.
  enter(mode) {
    this.count = '';
    if (this.call('closed', mode) !== true) this.setMode(mode);
  }

  /// Back in the mode they were pressed in: the keys that are still down.
  walkOn() {
    if (!this.parked || this.parked.mode !== this.mode) return;
    const { keys } = this.parked;
    this.parked = null;
    for (const [code, h] of keys) {
      this.held.set(code, h);
      this.call('move', h.dir, true);
    }
  }

  /// Lets go of every key, for good (killed, the page left).
  releaseAll() {
    this.parked = null;
    for (const [code, h] of this.held) {
      if (h.kind === 'move') this.call('move', h.dir, false);
      else if (h.kind === 'look') this.call('look', h.dir, false);
      else if (h.kind === 'fire') this.call('fire', false);
      this.held.delete(code);
    }
  }

  showcmd() {
    this.call('showcmd', this.count + this.pending);
  }

  moveDir(k) {
    const fwd = this.s.get('forward') === 'j' ? 'j' : 'k';
    if (k === 'h') return 'left';
    if (k === 'l') return 'right';
    return k === fwd ? 'fwd' : 'back';
  }

  lookDir(k) {
    if (k === 'h') return 'left';
    if (k === 'l') return 'right';
    const up = k === 'k';
    return up !== !!this.s.get('invert') ? 'up' : 'down';
  }

  takeCount(def = null) {
    const n = this.count ? parseInt(this.count, 10) : def;
    this.count = '';
    return n;
  }

  /// ev: { type: 'down'|'up', key, code, shift, ctrl, caps, repeat }.
  /// Returns true when the key was used (the caller then prevents default).
  key(ev) {
    let key = plainKey(ev);
    if (ev.ctrl && (key === '[' || ev.code === 'BracketLeft')) key = 'Escape';
    if (this.parked && !ev.repeat) this.parked.keys.delete(ev.code);
    if (ev.type === 'up') return this.keyUp(ev, key);
    if (key === 'Shift') {
      this.call('sneak', true);
      return true;
    }
    if (ev.repeat) {
      // Held keys are tracked by down/up; OS key repeat is ignored except
      // for lists and pages (held j / k keep going).
      return REPEAT_MODES.includes(this.mode) ? this.keyDown(ev, key) : true;
    }
    // Ctrl is free for the browser except Esc (Ctrl-[) and paging a message.
    if (ev.ctrl && key !== 'Escape' && !(this.mode === 'msg' && /^[dufbey]$/i.test(key))) return false;
    return this.keyDown(ev, key);
  }

  keyUp(ev, key) {
    if (key === 'Shift') {
      this.call('sneak', false);
      return true;
    }
    const h = this.held.get(ev.code);
    if (!h) return false;
    this.held.delete(ev.code);
    if (h.kind === 'move') this.call('move', h.dir, false);
    else if (h.kind === 'look') this.call('look', h.dir, false);
    else if (h.kind === 'fire') this.call('fire', false);
    return true;
  }

  /// The first of two keys (d, g) is given up after timeoutlen. Called
  /// every frame, so that it goes from the screen too.
  expire() {
    if (this.pending && this.now() - this.pendingAt > this.s.get('timeoutlen')) this.clear();
  }

  keyDown(ev, key) {
    this.expire();
    switch (this.mode) {
      case 'normal':
        return this.normal(ev, key);
      case 'view':
        return this.view(ev, key);
      case 'inventory':
        return this.inventory(ev, key);
      case 'map':
        if (key === 'Escape' || key === 'm' || key === 'q' || key === 'Enter') this.setMode(this.mapReturn || 'normal');
        return true;
      case 'menu':
        return this.menu(ev, key);
      case 'msg':
        return this.msg(ev, key);
      case 'spectate':
        return this.spectate(ev, key);
      case 'form':
        return this.form(ev, key);
      case 'theme':
        return this.theme(ev, key);
      case 'bench':
        return this.bench(ev, key);
      default:
        return false; // insert / command: the text box handles keys
    }
  }

  digit(key) {
    if (/^[1-9]$/.test(key) || (key === '0' && this.count)) {
      this.count = this.count.length < COUNT_MAX.length ? this.count + key : COUNT_MAX;
      this.showcmd();
      return true;
    }
    return false;
  }

  pend(key) {
    this.pending = key;
    this.pendingAt = this.now();
    this.showcmd();
  }

  clear() {
    this.count = '';
    this.pending = '';
    this.showcmd();
  }

  /// Two-key commands shared by NORMAL and VIEW. Returns true if handled.
  twoKey(key, allowed) {
    if (!this.pending) return false;
    const p = this.pending;
    this.pending = '';
    if (p === 'd' && key === 'd') {
      this.call('throw', Math.max(1, Math.min(5, this.takeCount(3))));
    } else if (p === 'g' && (key === 't' || key === 'T') && allowed.includes('g')) {
      this.takeCount();
      this.call('swapGun');
    } else {
      this.count = '';
    }
    this.showcmd();
    return true;
  }

  normal(ev, key) {
    if (key === 'Escape') {
      this.clear();
      this.call('stop');
      return true;
    }
    if (this.twoKey(key, ['g'])) return true;
    if (this.digit(key)) return true;
    const lower = key.length === 1 ? key.toLowerCase() : key;
    if (MOVE_KEYS.includes(lower)) {
      const dir = this.moveDir(lower);
      const n = this.takeCount();
      if (n) this.call('moveTimed', dir, n);
      else {
        this.held.set(ev.code, { kind: 'move', dir });
        this.call('move', dir, true);
      }
      this.showcmd();
      return true;
    }
    switch (key) {
      case 'f':
        this.count = '';
        this.held.set(ev.code, { kind: 'fire' });
        this.call('fire', true);
        break;
      case 'd':
      case 'g':
        this.pend(key);
        return true;
      case ',':
        this.call('turn', this.s.get('turnangle') * this.takeCount(1));
        break;
      case '.':
        this.call('turn', -this.s.get('turnangle') * this.takeCount(1));
        break;
      case '~':
        this.count = '';
        this.call('turn', 180);
        break;
      case '*':
        this.count = '';
        this.call('spot');
        break;
      case 'r':
        this.count = '';
        this.call('reload');
        break;
      case 'y':
        this.count = '';
        this.call('pickup');
        break;
      case 'e':
        // Into the tank next to you, or out of the one you drive.
        this.count = '';
        this.call('use');
        break;
      case 'v':
        this.enter('view');
        break;
      case 's':
        this.enter('inventory');
        break;
      case 'm':
        this.enter('map');
        break;
      case 'i':
      case 'I':
        this.call('insert');
        break;
      case ':':
        this.call('command');
        break;
      default:
        this.count = '';
    }
    this.showcmd();
    return true;
  }

  view(ev, key) {
    if (key === 'Escape') {
      // (At once, whatever was typed before it, as Vim leaves Visual mode:
      // it is pressed to run.)
      this.call('stop');
      this.setMode('normal');
      return true;
    }
    if (this.twoKey(key, [])) return true;
    if (this.digit(key)) return true;
    const lower = key.length === 1 ? key.toLowerCase() : key;
    if (MOVE_KEYS.includes(lower)) {
      const dir = this.lookDir(lower);
      const fast = key !== lower || !!ev.shift;
      const n = this.takeCount();
      if (n) this.call('lookStep', dir, n, fast);
      else {
        this.held.set(ev.code, { kind: 'look', dir });
        this.call('look', dir, true, fast);
      }
      this.showcmd();
      return true;
    }
    switch (key) {
      case 'f':
        this.count = '';
        this.held.set(ev.code, { kind: 'fire' });
        this.call('fire', true);
        break;
      case 'd':
        this.pend('d');
        return true;
      case 'r':
        this.count = '';
        this.call('reload');
        break;
      case 'v':
        this.count = '';
        this.call('zoom');
        break;
      case 'e':
        this.count = '';
        this.call('use');
        break;
      case '*':
        this.count = '';
        this.call('spot');
        break;
      case 's':
        this.enter('inventory');
        break;
      case ':':
        this.call('command');
        break;
      default:
        this.count = '';
    }
    this.showcmd();
    return true;
  }

  inventory(ev, key) {
    if (this.pending === 'g') {
      this.pending = '';
      if (key === 'g') this.call('invSelect', 0, true);
      this.clear();
      return true;
    }
    if (this.digit(key)) return true;
    switch (key) {
      case 'j':
      case 'J':
      case 'ArrowDown':
        this.call('invSelect', this.takeCount(1), false);
        break;
      case 'k':
      case 'K':
      case 'ArrowUp':
        this.call('invSelect', -this.takeCount(1), false);
        break;
      case 'g':
        this.pend('g');
        return true;
      case 'G': {
        const n = this.takeCount();
        this.call('invSelect', n ? n - 1 : -1, true);
        break;
      }
      case 'Enter':
      case 'Escape':
      case 's':
      case 'q':
      case 'l':
        if (this.count && key === 'Enter') this.call('invSelect', this.takeCount() - 1, true);
        this.setMode('normal');
        return true;
      case ':':
        this.call('command');
        break;
      default:
        break;
    }
    this.showcmd();
    return true;
  }

  /// Watching: pick whom to follow, or fly a free camera.
  spectate(ev, key) {
    if (this.digit(key)) return true;
    if (this.replay && this.reel(key)) return true;
    switch (key) {
      case 'Escape':
        this.count = '';
        this.call('stop');
        break;
      case 'n':
        this.call('follow', this.takeCount(1));
        break;
      case 'N':
        this.call('follow', -this.takeCount(1));
        break;
      case 'a':
      case 'A':
        // The automatic (broadcast) camera, or back to the player's eyes.
        this.count = '';
        this.call('autocam');
        break;
      case 'o':
        this.count = '';
        this.call('freecam');
        break;
      case 'O':
        this.count = '';
        this.call('skycam');
        break;
      case 'h':
      case 'j':
      case 'k':
      case 'l':
      case 'H':
      case 'J':
      case 'K':
      case 'L': {
        // Free camera: hjkl walk, H/L fast sideways, K/J up and down.
        const lower = key.toLowerCase();
        const dir = key === 'K' ? 'up' : key === 'J' ? 'down' : this.moveDir(lower);
        this.count = '';
        this.held.set(ev.code, { kind: 'move', dir });
        this.call('move', dir, true);
        break;
      }
      case 'u':
      case 'U':
      case 'd':
      case 'D': {
        // Free camera and sky view: tilt the view up (u) / down (d).
        const dir = key.toLowerCase() === 'u' ? 'tiltUp' : 'tiltDown';
        this.count = '';
        this.held.set(ev.code, { kind: 'move', dir });
        this.call('move', dir, true);
        break;
      }
      case ',':
        this.call('turn', this.s.get('turnangle') * this.takeCount(1));
        break;
      case '.':
        this.call('turn', -this.s.get('turnangle') * this.takeCount(1));
        break;
      case 'm':
        this.setMode('map');
        break;
      case 'i':
      case 'I':
        this.call('insert');
        break;
      case ':':
        this.call('command');
        break;
      default:
        this.count = '';
    }
    this.showcmd();
    return true;
  }

  /// A replay is watched: the keys that stop it, wind it on and back.
  /// Returns whether it was one of them.
  reel(key) {
    if (this.pending === 'g') {
      this.pending = '';
      this.clear();
      if (key !== 'g') return false;
      this.call('reel', 'start');
      return true;
    }
    const by = { ' ': 'toggle', '[': 'back', ']': 'on', '{': 'kill-', '}': 'kill+', '(': 'step-', ')': 'step+', '<': 'slower', '>': 'faster', G: 'end' };
    if (key === 'g') {
      this.pend('g');
      return true;
    }
    if (!Object.hasOwn(by, key)) return false;
    this.call('reel', by[key], this.takeCount(1));
    this.showcmd();
    return true;
  }

  /// A settings form (custom match): rows and values.
  form(ev, key) {
    if (this.pending === 'g') {
      this.pending = '';
      if (key === 'g') this.call('formMove', 0, true);
      this.clear();
      return true;
    }
    if (this.digit(key)) return true;
    switch (key) {
      case 'g':
        this.pend('g');
        return true;
      case 'G': {
        const n = this.takeCount();
        this.call('formMove', n ? n - 1 : -1, true);
        break;
      }
      case 'j':
      case 'ArrowDown':
        this.call('formMove', this.takeCount(1));
        break;
      case 'k':
      case 'ArrowUp':
        this.call('formMove', -this.takeCount(1));
        break;
      case 'l':
      case 'ArrowRight':
        this.call('formChange', this.takeCount(1));
        break;
      case 'h':
      case 'ArrowLeft':
        this.call('formChange', -this.takeCount(1));
        break;
      case 'L':
        this.call('formChange', 5 * this.takeCount(1));
        break;
      case 'H':
        this.call('formChange', -5 * this.takeCount(1));
        break;
      case 'Enter':
        // A number typed is the value of the row; Enter alone starts.
        if (this.count) this.call('formSet', this.takeCount());
        else this.call('formSubmit');
        break;
      case 'Escape':
      case 'q':
        this.count = '';
        this.call('formCancel');
        break;
      case ':':
        this.call('command');
        break;
      default:
        this.count = '';
    }
    this.showcmd();
    return true;
  }

  /// The theme picker: moving tries a theme on at once.
  /// The window (benchwin.js) knows what its keys do.
  bench(ev, key) {
    if (this.pending === 'g') {
      this.pending = '';
      if (key === 'g') this.call('benchKey', 'g', 1);
      this.clear();
      return true;
    }
    if (this.digit(key)) return true;
    if (key === 'g') {
      this.pend('g');
      return true;
    }
    // (r and y once, however long they are held.)
    if (!ev.repeat || /^([hjkl]|Arrow.*)$/.test(key)) this.call('benchKey', key, this.takeCount(1));
    this.showcmd();
    return true;
  }

  theme(ev, key) {
    if (this.pending === 'g') {
      this.pending = '';
      if (key === 'g') this.call('themeMove', 0, true);
      this.clear();
      return true;
    }
    if (this.digit(key)) return true;
    switch (key) {
      case 'j':
      case 'J':
      case 'ArrowDown':
        this.call('themeMove', this.takeCount(1), false);
        break;
      case 'k':
      case 'K':
      case 'ArrowUp':
        this.call('themeMove', -this.takeCount(1), false);
        break;
      case 'g':
        this.pend('g');
        return true;
      case 'G': {
        const n = this.takeCount();
        this.call('themeMove', n ? n - 1 : -1, true);
        break;
      }
      case 'Enter':
      case 'l':
        // {n}Enter: that row.
        if (this.count) this.call('themeMove', this.takeCount() - 1, true);
        this.call('themeKeep');
        return true;
      case 'Escape':
      case 'q':
      case 'h':
        this.count = '';
        this.call('themeCancel');
        return true;
      case ':':
        this.count = '';
        this.call('themeCancel');
        this.call('command');
        return true;
      default:
        this.count = '';
    }
    this.showcmd();
    return true;
  }

  /// Scrolling a message window, as in Vim's pager.
  msg(ev, key) {
    if (this.pending === 'g') {
      this.pending = '';
      if (key === 'g') this.call('msgScroll', 'top', 1);
      this.clear();
      return true;
    }
    if (ev.ctrl) {
      const k = key.toLowerCase();
      const n = this.takeCount(1);
      if (k === 'd') this.call('msgScroll', 'half', n);
      else if (k === 'u') this.call('msgScroll', 'half', -n);
      else if (k === 'f') this.call('msgScroll', 'page', n);
      else if (k === 'b') this.call('msgScroll', 'page', -n);
      else if (k === 'e') this.call('msgScroll', 'line', n);
      else if (k === 'y') this.call('msgScroll', 'line', -n);
      this.showcmd();
      return true;
    }
    if (this.digit(key)) return true;
    switch (key) {
      case 'j':
      case 'J':
      case 'ArrowDown':
        this.call('msgScroll', 'line', this.takeCount(1));
        break;
      case 'k':
      case 'K':
      case 'ArrowUp':
        this.call('msgScroll', 'line', -this.takeCount(1));
        break;
      case 'l':
      case 'ArrowRight':
        this.call('msgScroll', 'side', this.takeCount(1));
        break;
      case 'h':
      case 'ArrowLeft':
        this.call('msgScroll', 'side', -this.takeCount(1));
        break;
      case 'PageDown':
        this.call('msgScroll', 'page', 1);
        break;
      case 'PageUp':
        this.call('msgScroll', 'page', -1);
        break;
      case 'g':
        this.pend('g');
        return true;
      case 'G':
        this.takeCount();
        this.call('msgScroll', 'bottom', 1);
        break;
      case ':':
        this.count = '';
        this.call('command');
        break;
      case 'Escape':
      case 'Enter':
      case 'q':
      case ' ':
        this.count = '';
        this.call('closeMsg');
        return true;
      default:
        this.count = '';
    }
    this.showcmd();
    return true;
  }

  /// The title menu. The row of a number shows as it is typed (Enter picks
  /// it); any other key goes on from the row before.
  menu(ev, key) {
    if (this.pending === 'g') {
      this.pending = '';
      if (key === 'g') this.call('menuMove', 0, true);
      this.clear();
      return true;
    }
    if (this.digit(key)) {
      this.call('menuShow', parseInt(this.count, 10));
      return true;
    }
    if (this.count) this.call('menuShow', null);
    switch (key) {
      case 'j':
      case 'ArrowDown':
        this.call('menuMove', this.takeCount(1), false);
        break;
      case 'k':
      case 'ArrowUp':
        this.call('menuMove', -this.takeCount(1), false);
        break;
      case 'g':
        this.pend('g');
        return true;
      case 'G': {
        const n = this.takeCount();
        this.call('menuMove', n ? n - 1 : -1, true);
        break;
      }
      case 'Enter':
      case 'l':
        if (this.count) this.call('menuPick', this.takeCount() - 1);
        else this.call('menuPick', null);
        break;
      case ':':
        this.call('command');
        break;
      default:
        this.count = '';
    }
    this.showcmd();
    return true;
  }
}

/// Look speed from held keys: an immediate step on press, then (after
/// aimdelay) continuous turning. Where the caller lets it accelerate: slow
/// (sensitivity) at first, faster after accelafter up to maxspeed. Where
/// not (the first stage of VIEW): one steady speed, adssens.
export class Aim {
  constructor(settings) {
    this.s = settings;
    this.held = new Map(); // dir -> {t, fast}
  }

  sign(dir) {
    // yaw: +left; pitch: +up
    return {
      left: [1, 0],
      right: [-1, 0],
      up: [0, 1],
      down: [0, -1],
    }[dir];
  }

  /// Degrees to apply right away.
  press(dir, fast, zoom = 1) {
    this.held.set(dir, { t: 0, fast });
    return this.stepDelta(dir, 1, fast, zoom);
  }

  stepDelta(dir, n, fast, zoom = 1) {
    const [sy, sp] = this.sign(dir);
    const deg = this.s.get('step') * n * (fast ? this.s.get('fastlook') : 1) * zoom;
    return { yaw: sy * deg, pitch: sp * deg };
  }

  release(dir) {
    this.held.delete(dir);
  }

  clear() {
    this.held.clear();
  }

  /// Degrees to turn this frame. accelerate = false (the first stage of
  /// VIEW): the speed stays at adssens however long the key is held.
  update(dt, zoom = 1, accelerate = true) {
    let yaw = 0;
    let pitch = 0;
    const delay = this.s.get('aimdelay') / 1000;
    for (const [dir, h] of this.held) {
      const before = h.t;
      h.t += dt;
      if (h.t <= delay) continue;
      const active = h.t - Math.max(before, delay);
      // Slow (sensitivity) for fine adjustment first; after accelafter the
      // speed grows by accel up to maxspeed.
      const accel = this.s.get('accel');
      const t = Math.max(0, h.t - delay - this.s.get('accelafter') / 1000);
      const v = !accelerate
        ? this.s.get('adssens')
        : accel === Infinity && h.t - delay > this.s.get('accelafter') / 1000
          ? this.s.get('maxspeed')
          : accel === Infinity
            ? this.s.get('sensitivity')
            : Math.min(this.s.get('maxspeed'), this.s.get('sensitivity') + accel * t);
      const deg = v * active * (h.fast ? this.s.get('fastlook') : 1) * zoom;
      const [sy, sp] = this.sign(dir);
      yaw += sy * deg;
      pitch += sp * deg;
    }
    return { yaw, pitch };
  }
}
