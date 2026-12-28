// The window of :bench: the match while it is measured, then the score and
// the graph. Keys: h / l along the graph, t the numbers, y copies the result,
// r once more, Esc closes (or stops it).

import { graph, layout, machine, prepare, report, result, rough, table, told } from './bench.js';
import { VERSION } from './version.js';

const HINT = {
  runs: 'Esc でやめる · ほかのタブやアプリは閉じておいてください',
  done: 'h / l グラフを読む · t 表 · y 結果をコピー · r もう一度 · Esc で閉じる',
};

export class BenchWindow {
  /// `open(on)` shows or hides the window, `say(head, body, kind)` a notice,
  /// `rows` makes a table of cells.
  constructor({ open, say, rows }) {
    Object.assign(this, { open, say, rows });
    this.$ = (id) => document.getElementById(`bench-${id}`);
    this.bench = null;
    this.levels = [];
    this.at = null;
    this.end = null;
    this.asTable = false;
    window.addEventListener('resize', () => this.draw());
    // A finger on the graph reads it there.
    this.$('graph').addEventListener('pointerdown', (e) => this.touch(e));
    this.$('graph').addEventListener('pointermove', (e) => e.buttons && this.touch(e));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.bench) this.fail('ほかのタブを開いている間は測れません。このページを開いたまま、もう一度 :bench してください');
    });
  }

  get running() {
    return !!this.bench;
  }

  async start() {
    this.close();
    Object.assign(this, { levels: [], at: null, end: null, asTable: false });
    const run = (this.now = {});
    this.open(true);
    this.phase('runs');
    this.$('bots').textContent = '準備中';
    this.$('fps').textContent = '';
    this.$('round').textContent = '';
    this.$('on').textContent = '';
    // (A new canvas each time: a graphics context cannot be had twice.)
    const canvas = document.createElement('canvas');
    this.$('view').replaceChildren(canvas);
    this.draw();
    try {
      const bench = await prepare(canvas);
      if (this.now !== run) return this.free(bench);
      this.bench = bench;
      this.on = machine(bench.renderer.renderer.getContext());
      this.$('on').textContent = this.on;
      this.draw();
      const levels = await bench.run({
        at: (n, round) => {
          this.$('bots').textContent = `bot ${n} 体`;
          this.$('round').textContent = round === 1 ? '1 回目' : '2 回目 (速いほうを採ります)';
        },
        each: (levels, i) => {
          this.levels = [...levels];
          this.$('fps').textContent = `${Math.round(1000 / levels[i].ms)} fps`;
          this.draw();
        },
      });
      this.free(bench);
      if (this.now !== run || !levels) return undefined;
      this.bench = null;
      this.finish();
    } catch (e) {
      if (this.now === run) this.fail(String(e.message || e));
    }
    return undefined;
  }

  finish() {
    const end = (this.end = result(this.levels));
    this.phase('done');
    this.$('score').textContent = String(end.score);
    this.$('n60').textContent = `${Math.floor(end.bots)} 体`;
    this.$('n60s').textContent = `${Math.floor(end.smooth)} 体`;
    this.$('n100').textContent = `${rough(end)} fps`;
    // The cursor starts where it comes under 60.
    const i = this.levels.findIndex((l) => l.bots >= end.bots);
    this.at = i < 0 ? this.levels.length - 1 : i;
    this.draw();
  }

  fail(why) {
    this.close();
    this.open(false);
    this.say('ベンチマークを中止しました', why, 'err');
  }

  /// Gives back what the measuring took.
  free(bench) {
    bench.renderer.dispose();
  }

  /// Stops what is running, and forgets it.
  close() {
    this.now = null;
    if (this.bench) this.bench.stop();
    this.bench = null;
  }

  phase(name) {
    document.getElementById('benchwin').dataset.phase = name;
    this.$('hint').textContent = HINT[name];
  }

  /// How high the graph may be: what the rest of the window leaves of it.
  room() {
    const win = document.getElementById('benchwin');
    const body = win.querySelector('.body');
    const rest = win.offsetHeight - body.clientHeight + body.scrollHeight - this.$('graph').offsetHeight;
    return parseFloat(getComputedStyle(win).maxHeight) - rest;
  }

  draw() {
    const box = this.$('graph');
    if (!box.clientWidth) return;
    // (The words first: they may take room.)
    const l = this.at == null ? null : this.levels[this.at];
    this.$('read').textContent = l ? told(l) : '';
    box.classList.toggle('rows', this.asTable);
    if (this.asTable) {
      box.replaceChildren(this.rows(table(this.levels)));
    } else {
      const w = Math.max(280, box.clientWidth);
      const h = Math.floor(Math.max(88, Math.min(300, Math.max(190, w * 0.42), this.room())));
      box.innerHTML = graph(this.levels, { w, h, at: this.at, end: this.end });
    }
  }

  touch(e) {
    if (!this.end || this.asTable) return;
    const box = this.$('graph').getBoundingClientRect();
    const { x } = layout(this.levels, box.width, box.height);
    const near = (l) => Math.abs(x(l.bots) - (e.clientX - box.left));
    let best = 0;
    for (const [i, l] of this.levels.entries()) if (near(l) < near(this.levels[best])) best = i;
    this.at = best;
    this.draw();
  }

  move(n) {
    if (!this.end) return;
    if (this.asTable) this.$('graph').scrollTop += n * 60;
    else this.at = Math.max(0, Math.min(this.levels.length - 1, this.at + n));
    this.draw();
  }

  async copy() {
    try {
      await navigator.clipboard.writeText(report(this.end, this.on, VERSION));
      this.say('結果をコピーしました', `総合スコア ${this.end.score}`);
    } catch {
      this.say('コピーできません', 'このブラウザーかページでは、クリップボードを使えません', 'err');
    }
  }

  /// `n`: a count typed before it. Returns false when the window is to close.
  key(key, n) {
    if (key === 'Escape' || key === 'q' || (key === 'Enter' && this.end)) return false;
    if (!this.end) return true;
    if (key === 'h' || key === 'ArrowLeft' || key === 'k') this.move(-n);
    else if (key === 'l' || key === 'ArrowRight' || key === 'j') this.move(n);
    else if (key === 'g') this.move(-1e6);
    else if (key === 'G') this.move(1e6);
    else if (key === 't') {
      this.asTable = !this.asTable;
      this.draw();
    } else if (key === 'y') this.copy();
    else if (key === 'r') this.start();
    return true;
  }
}

