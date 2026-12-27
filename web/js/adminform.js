// The admin page's settings: rows with one control each (a number, a few
// choices side by side, a list to pick from, a button). Keys, Tab and the
// mouse all work the same row: the cursor of the page is the focus of the
// browser, and nothing else.
//
// A row is made once and kept up to date, never drawn anew, so that neither
// a click nor what is being typed is lost to a state that comes in.

import { clamp, emit, setText } from './adminstate.js';

/// What a row is:
///   id, label
///   kind: 'number' | 'choice' | 'list' | 'button'
///   get(): the value now; set(v): changes it
///   off(): why it cannot be changed now ('' when it can)
///   number: min, max, unit; by: how much one step is; none: what no value
///     (null) is called; from: where no value starts counting
///   choice: options, [[value, label], ...]
///   list: text(): what is picked, chips(): its colours; open(row)
///   button: text(), run()
///   title: more about it (on hover)
export class Row {
  constructor(def) {
    this.def = def;
    const el = document.createElement('div');
    el.className = `row is-${def.kind}`;
    el.tabIndex = 0;
    el.dataset.row = def.id;
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', def.label);
    if (def.title) el.title = def.title;
    el._row = this;
    this.el = el;
    const lab = document.createElement('span');
    lab.className = 'lab';
    lab.textContent = def.label;
    el.append(lab);
    const ctl = document.createElement('span');
    ctl.className = 'ctl';
    el.append(ctl);
    ({ number: () => this.number(ctl), choice: () => this.choice(ctl), list: () => this.list(ctl), button: () => this.button(ctl) })[def.kind]();
    // A click anywhere on the row brings the cursor here.
    el.addEventListener('mousedown', (e) => {
      if (e.target.closest('input')) return;
      e.preventDefault();
      el.focus();
    });
    this.render();
  }

  // ---- the controls

  number(ctl) {
    const { def } = this;
    ctl.innerHTML = '<button type="button" class="xpbtn step" tabindex="-1" aria-label="減らす">−</button><input inputmode="numeric" autocomplete="off" spellcheck="false" tabindex="-1"><button type="button" class="xpbtn step" tabindex="-1" aria-label="増やす">+</button>';
    const [less, input, more] = ctl.children;
    this.input = input;
    input.setAttribute('aria-label', def.label);
    if (def.none) input.placeholder = def.none;
    const unit = document.createElement('span');
    unit.className = 'unit';
    unit.textContent = def.unit || '';
    ctl.append(unit);
    if (def.none) {
      this.reset = document.createElement('button');
      this.reset.type = 'button';
      this.reset.className = 'xpbtn step reset';
      this.reset.tabIndex = -1;
      this.reset.textContent = '×';
      this.reset.title = `${def.none}に戻す (x)`;
      this.reset.addEventListener('click', () => this.clear());
      ctl.append(this.reset);
    }
    hold(less, () => this.step(-1));
    hold(more, () => this.step(1));
    input.addEventListener('focus', () => {
      this.was = input.value;
      input.select();
      // (Again once the click that brought it here is over.)
      setTimeout(() => document.activeElement === input && input.select());
    });
    input.addEventListener('blur', () => this.commit());
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const by = { ArrowUp: 1, ArrowDown: -1, PageUp: 5, PageDown: -5 }[e.key];
      if (by) {
        e.preventDefault();
        this.commit();
        this.step(by);
        this.was = input.value = this.shown();
        input.select();
      } else if (e.key === 'Enter' || e.key === 'Escape' || (e.ctrlKey && e.key === '[')) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key !== 'Enter') input.value = this.was;
        this.el.focus();
      } else if (e.key.length === 1 && !/[0-9０-９]/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // No part of a number: done with it, and the key is one of the
        // page's (it goes on to the document).
        e.preventDefault();
        this.el.focus();
      }
    });
  }

  choice(ctl) {
    ctl.classList.add('seg');
    ctl.setAttribute('role', 'radiogroup');
    ctl.setAttribute('aria-label', this.def.label);
    this.opts = this.def.options.map(([v, text]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.tabIndex = -1;
      b.textContent = text;
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => this.put(v));
      ctl.append(b);
      return b;
    });
  }

  list(ctl) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'combo';
    b.tabIndex = -1;
    b.innerHTML = '<span class="chips"></span><span class="what"></span><span class="arrow" aria-hidden="true"></span>';
    b.addEventListener('click', () => this.def.open(this));
    ctl.append(b);
    this.combo = b;
  }

  button(ctl) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'plain';
    b.tabIndex = -1;
    b.addEventListener('click', () => this.def.run(this));
    ctl.append(b);
    this.btn = b;
  }

  // ---- what they do

  /// Why the row is out of use now, or ''.
  why() {
    return (this.def.off && this.def.off()) || '';
  }

  /// Whether it is, and says why.
  shut() {
    const why = this.why();
    if (why) emit('note', why);
    return !!why;
  }

  /// Sets it, within bounds. Returns whether there was anything to change.
  put(v) {
    if (this.shut()) return false;
    const { def } = this;
    if (def.kind === 'number' && v != null) v = clamp(Math.round(v), def.min, def.max);
    if (v === def.get()) return false;
    def.set(v);
    this.render();
    return true;
  }

  /// `h` and `l`, the arrows, − and +: so many on.
  step(n) {
    const { def } = this;
    const v = def.get();
    if (def.kind === 'number') this.put(v == null ? def.from : v + n * (def.by || 1));
    else if (def.kind === 'choice') {
      const at = def.options.findIndex(([o]) => o === v);
      const len = def.options.length;
      this.put(def.options[(((at + Math.sign(n)) % len) + len) % len][0]);
    } else if (def.kind === 'list' && !this.shut()) def.step(n);
  }

  /// Enter: type a number (or, with a count, that number), the next choice,
  /// the list, the button.
  enter(count = 0) {
    const { def } = this;
    if (this.shut()) return;
    if (def.kind === 'number') {
      if (count) this.put(count);
      else this.input.focus();
    } else if (def.kind === 'choice') this.step(1);
    else if (def.kind === 'list') def.open(this);
    else def.run(this);
  }

  /// `x`: no value of its own.
  clear() {
    if (this.def.none) this.put(null);
    this.el.focus();
  }

  /// Takes what is in the box (full-width digits too).
  commit() {
    const text = this.input.value.normalize('NFKC').trim();
    if (text !== this.was) {
      if (text === '' && this.def.none) this.put(null);
      else if (text !== '' && Number.isFinite(Number(text))) this.put(Number(text));
    }
    this.was = this.input.value = this.shown();
  }

  shown() {
    const v = this.def.get();
    return v == null ? '' : String(v);
  }

  render() {
    const { def, el } = this;
    const why = this.why();
    el.setAttribute('aria-disabled', why ? 'true' : 'false');
    if (def.off) el.title = why || def.title || '';
    if (def.kind === 'number') {
      const text = this.shown();
      if (document.activeElement !== this.input && this.input.value !== text) this.input.value = text;
      this.input.disabled = !!why;
      if (this.reset) this.reset.hidden = text === '';
    } else if (def.kind === 'choice') {
      const v = def.get();
      def.options.forEach(([o], i) => this.opts[i].setAttribute('aria-checked', o === v ? 'true' : 'false'));
    } else if (def.kind === 'list') {
      setText(this.combo.querySelector('.what'), def.text());
      paintChips(this.combo.querySelector('.chips'), def.chips ? def.chips() : null);
    } else setText(this.btn, def.text());
  }
}

/// Four little squares: the colours of a theme.
export function paintChips(el, colours) {
  const key = (colours || []).join();
  if (el._key === key) return;
  el._key = key;
  el.hidden = !colours;
  el.innerHTML = (colours || []).map((c) => `<i style="background:${c}"></i>`).join('');
}

/// A button that goes on while it is held down.
function hold(b, act) {
  let timer = null;
  const stop = () => clearTimeout(timer);
  b.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    act();
    const again = () => {
      act();
      timer = setTimeout(again, 60);
    };
    timer = setTimeout(again, 420);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, stop);
  // (A click that is none of the above: a screen reader's.)
  b.addEventListener('click', (e) => e.detail === 0 && act());
}

/// Rows into a place of the page. Returns them.
export function rows(host, defs) {
  const made = defs.map((d) => new Row(d));
  host.append(...made.map((r) => r.el));
  return made;
}
