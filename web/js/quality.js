// How finely everything is done here: `:set quality`. It is the page's own side
// of it (the picture, the sound, the practice that it runs itself); how finely a
// host works out its match is the host's (`vimfps host --quality`). What one can
// see and hit is the same on every level.

/// From the lightest on. 'high' is what there is without a word.
export const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

/// ratio: the most points of the screen to one of the page's, each way.
/// guns: so many in a picture are drawn as they are, however far off.
/// sounds: among so many louder ones another is not played.
/// tick, send: of practice, ticks and snapshots a second; null: as many as the
/// screen shows pictures.
const AT = {
  low: { ratio: 1, guns: 40, sounds: 16, tick: 60, send: 20 },
  medium: { ratio: 1.5, guns: 80, sounds: 32, tick: 60, send: 20 },
  high: { ratio: 2, guns: 150, sounds: 48, tick: 60, send: 20 },
  xhigh: { ratio: 3, guns: 600, sounds: 96, tick: 120, send: 60 },
  max: { ratio: Infinity, guns: Infinity, sounds: Infinity, tick: null, send: null },
};

export const quality = (settings) => AT[settings.get('quality')] || AT.high;

/// How often the screen shows a picture, by when the last ones came. (Some are
/// late on a busy page, none is early: of the times between them the short ones
/// count.)
export class Screen {
  constructor() {
    this.gaps = [];
    this.last = null;
  }

  /// A frame at `now` (ms).
  see(now) {
    const gap = this.last === null ? 0 : now - this.last;
    this.last = now;
    // (Hidden for a while, or two at once: says nothing.)
    if (gap < 0.9 || gap > 100) return;
    this.gaps.push(gap);
    if (this.gaps.length > 90) this.gaps.shift();
  }

  /// Pictures a second, or 0 when that is not known yet.
  get hz() {
    if (this.gaps.length < 20) return 0;
    const all = [...this.gaps].sort((a, b) => a - b);
    return Math.round(1000 / all[Math.floor(all.length * 0.3)]);
  }
}

/// The ticks and snapshots a second of a practice match here.
export function practicePace(settings, hz) {
  const q = quality(settings);
  // (A timer of the browser goes off 250 times a second at the most.)
  const screen = Math.min(250, Math.max(60, hz || 60));
  return { tick: q.tick ?? Math.max(120, screen), send: q.send ?? screen };
}

/// How far behind the newest snapshot the others are shown (ms), so that there
/// is always one to go on to: two snapshots, as a rule. gaps: between the last
/// ones as they came; rate: how many a second the host means to send.
export function lagFor(gaps, rate) {
  if (!(rate > 20)) return 2000 / (rate || 20);
  if (gaps.length < 10) return 100;
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  // (Told more often they are as unpunctual on the way as ever.)
  const off = gaps.map((g) => Math.abs(g - mean)).sort((a, b) => a - b);
  const late = off[Math.floor(off.length * 0.95)];
  return Math.min(100, Math.max(2 * mean, mean + 2 * late));
}
