// The strip under a replay: where in the match one is, who fell when, and the
// buttons. It is the page's, not the theme's: outside of the game's picture,
// so nothing of any theme lies under it. The keys do the same (vim.js); a
// pointer may be used here, for this is watching, not playing.

import { SPEEDS, showTime } from './replay.js';

/// [key, what is on it, what it does]
const BUTTONS = [
  ['{', '⏮', '前のキルへ'],
  ['[', '−5', '5 秒戻る'],
  [' ', '', '止める / 動かす'],
  [']', '+5', '5 秒進む'],
  ['}', '⏭', '次のキルへ'],
  ['<', '遅', '遅く'],
  ['>', '速', '速く'],
];
const NAME = { ' ': 'Space' };

const COLORS = { bed: '#3a3f47', done: '#8fa3bb', kill: 'rgba(255, 255, 255, 0.42)', mine: '#ffd23f', fell: '#ff5a4d', at: '#ffffff' };

export class Reel {
  /// root: the element. press: (key) => what a key does.
  constructor(root, press) {
    this.root = root;
    root.innerHTML =
      '<canvas id="reel-line"></canvas><div id="reel-row">' +
      BUTTONS.map(([k, label, what]) => `<button type="button" tabindex="-1" data-k="${k === '<' ? '&lt;' : k === '>' ? '&gt;' : k}" title="${what} (${NAME[k] || k})">${label}</button>`).join('') +
      '<span id="reel-speed"></span><span id="reel-at"></span><span id="reel-what"></span></div>';
    this.line = root.querySelector('#reel-line');
    this.play = root.querySelector('[data-k=" "]');
    this.player = null;
    this.drawn = '';
    // (The keys stay with the game.)
    root.addEventListener('mousedown', (e) => e.preventDefault());
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) press(b.dataset.k);
    });
    const to = (e) => {
      const r = this.line.getBoundingClientRect();
      const k = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      if (this.player) this.player.seek(k * this.player.length);
    };
    this.line.addEventListener('pointerdown', (e) => {
      this.line.setPointerCapture(e.pointerId);
      this.dragging = true;
      to(e);
    });
    this.line.addEventListener('pointermove', (e) => this.dragging && to(e));
    for (const end of ['pointerup', 'pointercancel']) this.line.addEventListener(end, () => (this.dragging = false));
  }

  /// For this player's replay, or (null) away.
  show(player) {
    this.player = player;
    this.drawn = '';
    this.root.classList.toggle('hidden', !player);
    document.body.classList.toggle('reel', !!player);
    if (player) {
      const h = player.replay.header;
      const when = new Date(h.started);
      const day = Number.isNaN(when.getTime()) ? '' : `${when.getFullYear()}/${when.getMonth() + 1}/${when.getDate()} ${when.getHours()}:${String(when.getMinutes()).padStart(2, '0')}`;
      this.root.querySelector('#reel-what').textContent = [day, h.server, `v${h.version}`].filter(Boolean).join(' · ');
    }
    window.dispatchEvent(new Event('resize'));
  }

  /// who: whose kills and falls stand out (an id, or null).
  update(who) {
    const p = this.player;
    if (!p) return;
    const w = this.line.clientWidth;
    const h = this.line.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const x = Math.round((p.at / Math.max(1, p.length)) * w * dpr);
    const key = `${w}|${h}|${dpr}|${x}|${who}|${p.playing}|${p.speed}|${Math.floor(p.at / 1000)}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const c = this.line;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    const mid = c.height / 2;
    const thick = 4 * dpr;
    g.fillStyle = COLORS.bed;
    g.fillRect(0, mid - thick / 2, c.width, thick);
    g.fillStyle = COLORS.done;
    g.fillRect(0, mid - thick / 2, x, thick);
    const mark = (t, color, tall) => {
      g.fillStyle = color;
      g.fillRect(Math.round((t / p.length) * c.width) - dpr / 2, mid - tall / 2, Math.max(1, dpr), tall);
    };
    for (const [t] of p.replay.kills) mark(t, COLORS.kill, 9 * dpr);
    // (Over all the others.)
    for (const [t, m] of p.replay.kills) {
      if (who == null || (m.killer !== who && m.victim !== who)) continue;
      const fell = m.victim === who;
      mark(t, fell ? COLORS.fell : COLORS.mine, 16 * dpr);
      mark(t + p.length / c.width, fell ? COLORS.fell : COLORS.mine, 16 * dpr);
    }
    g.fillStyle = COLORS.at;
    g.beginPath();
    g.arc(Math.max(6 * dpr, Math.min(c.width - 6 * dpr, x)), mid, 6 * dpr, 0, Math.PI * 2);
    g.fill();
    this.play.textContent = p.playing ? '⏸' : '▶';
    this.root.querySelector('#reel-speed').textContent = `${p.speed}×`;
    this.root.querySelector('#reel-at').textContent = `${showTime(p.at)} / ${showTime(p.length)}`;
    for (const [k, end] of [['<', 0], ['>', SPEEDS.length - 1]]) this.root.querySelector(`[data-k="${k}"]`).disabled = p.speed === SPEEDS[end];
  }
}
