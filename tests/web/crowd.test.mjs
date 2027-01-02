import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sound } from '../../web/js/audio.js';
import { Director, FEW, NEAR } from '../../web/js/director.js';
import { quality } from '../../web/js/quality.js';
import { Settings } from '../../web/js/settings.js';

const DIN = quality(new Settings(null)).sounds;

/// Ears at the origin, with a clock to be set.
function ears() {
  const s = new Sound(new Settings(null));
  Object.assign(s, { ctx: { currentTime: 0 }, lx: 0, ly: 0, lz: 0 });
  return s;
}

test('sound: nothing is left out until very many are as loud', () => {
  const s = ears();
  for (let i = 0; i < DIN; i++) assert.ok(s.heard({ x: 200 - i, y: 0, z: 0 }, 0.7, 0.12), 'so many are all heard');
  // One as far off as the farthest is lost among them; one near by is not.
  assert.equal(s.heard({ x: 250, y: 0, z: 0 }, 0.7, 0.12), false);
  assert.ok(s.heard({ x: 10, y: 0, z: 0 }, 0.7, 0.12));
  // (By how loud they are: a step is no gunshot, a tank gun is more.)
  assert.equal(s.heard({ x: 150, y: 0, z: 0 }, 0.08, 0.07), false);
  assert.ok(s.heard({ x: 200, y: 0, z: 0 }, 1.3, 0.6));
  // One's own always; and the others again once it is quieter.
  assert.ok(s.heard(null, 0.01, 0.1));
  s.ctx.currentTime = 0.2;
  assert.ok(s.heard({ x: 300, y: 0, z: 0 }, 0.7, 0.12));
});

test('sound: with a thousand who shoot there is an end to it', () => {
  const s = ears();
  let played = 0;
  for (let i = 0; i < 4000; i++) {
    s.ctx.currentTime = i / 4000;
    const a = i * 2.4;
    if (s.heard({ x: Math.cos(a) * ((i * 37) % 200), y: 0, z: Math.sin(a) * ((i * 37) % 200) }, 0.7, 0.12)) played++;
    assert.ok(s.din.length < DIN * 5, `${s.din.length} at once`);
  }
  assert.ok(played > 400 && played < 2500, `${played} of 4000`);
});

test('the automatic camera: how near the next one is, as by asking everybody', () => {
  let seed = 5;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [n, size] of [[FEW - 1, 300], [FEW, 300], [1500, 300], [FEW, 4000], [400, 1200], [FEW, 3]]) {
    const all = Array.from({ length: n }, (_, id) => ({ id, x: (rand() - 0.5) * size, z: (rand() - 0.5) * size }));
    const d = Object.create(Director.prototype);
    for (const p of all) {
      const want = Math.min(NEAR, ...all.filter((q) => q !== p).map((q) => Math.hypot(q.x - p.x, q.z - p.z)));
      assert.equal(d.gap(p, all), want, `${n} in ${size} m`);
    }
  }
});
