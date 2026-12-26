import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frames } from '../../web/js/frames.js';

/// A browser: frames `every` ms apart (60 a second) or, when drawing takes
/// A browser: frames `every` ms apart (60 a second) or, when they take longer
/// (`cost` ms in draw() and `after` ms with the picture), one right after the
/// other; and while keys are pressed (`busy`) a frame that is due comes before
/// any timer. Runs `loop` for `ms` and counts. and while keys are pressed
/// (`busy`) a frame that is due comes before any timer. Runs `loop` for `ms`
/// and counts.
function browser({ cost, after = 0, busy = true, every = 1000 / 60, ms = 4000 }, loop) {
  let now = 0;
  let wanted = null; // the frame asked for
  let began = 0; // when the last one did
  const timers = [];
  const seen = { frames: 0, ticks: 0, gap: 0 };
  let ticked = 0;
  const tick = () => {
    seen.ticks += 1;
    seen.gap = Math.max(seen.gap, now - ticked);
    ticked = now;
    timers.push({ at: now + every, f: tick });
  };
  timers.push({ at: every, f: tick });
  loop({
    raf: (f) => (wanted = { at: Math.max(now, began + every), f }),
    later: (f) => timers.push({ at: now + 1, f }),
    clock: () => now,
  }, () => {
    seen.frames += 1;
    now += cost;
  });
  while (now < ms) {
    timers.sort((a, b) => a.at - b.at);
    const timer = timers[0];
    const first = wanted && (wanted.at <= now ? busy || wanted.at <= timer.at : wanted.at <= Math.max(now, timer.at));
    if (first) {
      now = began = Math.max(now, wanted.at);
      const { f } = wanted;
      wanted = null;
      f(now);
      now += after;
    } else {
      now = Math.max(now, timer.at);
      timers.shift().f();
    }
  }
  seen.gap = Math.max(seen.gap, now - ticked);
  return seen;
}

const plain = ({ raf }, draw) => {
  const frame = (now) => {
    draw(now);
    raf(frame);
  };
  raf(frame);
};
const ours = (b, draw) => frames(draw, b);

test('a slow page with keys being pressed: the match goes on between the frames', () => {
  // (What it was like: not one turn in four seconds.)
  assert.equal(browser({ cost: 100 }, plain).ticks, 0);
  for (const [cost, after] of [[60, 0], [100, 0], [250, 0], [10, 50], [10, 110], [5, 300]]) {
    const all = cost + after;
    const s = browser({ cost, after }, ours);
    // (Two frames until it is known to be slow, then one.)
    assert.ok(s.gap <= all * 2 + 40, `${cost} + ${after} ms a frame: ${s.gap} ms without a turn`);
    assert.ok(s.ticks >= (4000 / (all + 20)) * 0.8, `${s.ticks} turns, ${cost} + ${after} ms a frame`);
    assert.ok(s.frames >= (4000 / (all + 20)) * 0.9, `${s.frames} frames of ${all} ms`);
  }
});

test('a page with time to spare draws as often as before', () => {
  for (const cost of [2, 8, 14]) for (const busy of [true, false]) assert.equal(browser({ cost, busy }, ours).frames, browser({ cost, busy }, plain).frames);
});

test('something wrong in one frame does not stop the ones after it', () => {
  const asked = [];
  let n = 0;
  frames(() => {
    n += 1;
    if (n === 1) throw new Error('once');
  }, { raf: (f) => asked.push(f), later: () => {}, clock: () => 0 });
  assert.throws(() => asked.shift()(0), /once/);
  asked.shift()(16);
  assert.equal(n, 2);
});
