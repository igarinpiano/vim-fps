import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, Screen, lagFor, practicePace, quality } from '../../web/js/quality.js';
import { Settings } from '../../web/js/settings.js';

const at = (level) => {
  const s = new Settings(null);
  s.command(`quality=${level}`);
  return s;
};

test('quality: each level is at least as fine as the one before, high is as ever', () => {
  const all = LEVELS.map((l) => quality(at(l)));
  for (const k of ['ratio', 'guns', 'sounds']) for (let i = 1; i < all.length; i++) assert.ok(all[i][k] > all[i - 1][k], `${k} ${LEVELS[i]}`);
  assert.deepEqual(quality(new Settings(null)), { ratio: 2, guns: 150, sounds: 48, tick: 60, send: 20 });
  assert.match(at('high').command('quality=ultra').error, /^E474/);
});

test('quality: practice goes by the screen where there is no end to it', () => {
  assert.deepEqual(practicePace(at('high'), 240), { tick: 60, send: 20 });
  assert.deepEqual(practicePace(at('xhigh'), 240), { tick: 120, send: 60 });
  assert.deepEqual(practicePace(at('max'), 0), { tick: 120, send: 60 });
  assert.deepEqual(practicePace(at('max'), 144), { tick: 144, send: 144 });
  assert.deepEqual(practicePace(at('max'), 500), { tick: 250, send: 250 });
});

test('the screen: how often it shows a picture, on a busy page too', () => {
  for (const hz of [60, 75, 120, 144, 165, 240, 360]) {
    const s = new Screen();
    assert.equal(s.hz, 0);
    let now = 1000;
    for (let i = 0; i < 200; i++) {
      // Every fourth one is late by a whole picture.
      now += (1000 / hz) * (i % 4 ? 1 : 2);
      s.see(now + (i % 3) * 0.05);
    }
    assert.ok(Math.abs(s.hz - hz) <= hz * 0.03, `${hz}: ${s.hz}`);
  }
  // Hidden for a while: that is no slow screen.
  const s = new Screen();
  for (let i = 0; i < 60; i++) s.see(i * 7 + (i > 30 ? 60000 : 0));
  assert.equal(s.hz, 143);
});

test('how far behind the others are shown', () => {
  const even = (ms, n = 59) => Array(n).fill(ms);
  // As ever at 20 a second, however they come; farther when there are fewer.
  assert.equal(lagFor([10, 90, 50], 20), 100);
  assert.equal(lagFor(even(50), undefined), 100);
  assert.equal(lagFor(even(100), 10), 200);
  // Nearer when there are more, but not on an unsteady line.
  assert.ok(Math.abs(lagFor(even(1000 / 60), 60) - 33.3) < 0.1);
  assert.ok(Math.abs(lagFor(even(1000 / 144), 144) - 13.9) < 0.1);
  const unsteady = even(1000 / 60).map((g, i) => g + (i % 2 ? 14 : -14));
  assert.ok(lagFor(unsteady, 60) > 44, `${lagFor(unsteady, 60)}`);
  assert.equal(lagFor(even(1000 / 60).map((g, i) => (i % 5 ? 1 : 80)), 60), 100);
  assert.equal(lagFor([16, 17], 60), 100, 'not known yet');
});
