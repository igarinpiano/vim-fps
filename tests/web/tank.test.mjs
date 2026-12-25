import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TANK, tankHold } from '../../web/js/world.js';

const sim = readFileSync(new URL('../../crates/vimfps-core/src/sim.rs', import.meta.url), 'utf8');

/// How far a tank going `v` m/s goes with the key down for `secs`, by the
/// server's rules (sim.rs: update_driver, 60 times a second).
function drive(secs, v, top) {
  const dt = 1 / 60;
  let x = 0;
  for (let t = 0; t < secs || Math.abs(v) > 1e-9; t += dt) {
    const want = t < secs ? top : 0;
    const rate = (want === 0 || want * v < 0 ? TANK.brake : TANK.accel) * dt;
    v += Math.max(-rate, Math.min(rate, want - v));
    x += v * dt;
  }
  return x;
}

test('tank: the numbers are the server’s', () => {
  const num = (name) => Number(new RegExp(`const ${name}: f32 = ([\\d.]+)`).exec(sim)[1]);
  assert.equal(TANK.speed, num('TANK_SPEED'));
  assert.equal(TANK.reverse, num('TANK_REVERSE'));
  assert.equal(TANK.accel, num('TANK_ACCEL'));
  assert.equal(TANK.turn, num('TANK_TURN'));
  assert.equal(TANK.brake, TANK.accel * 2.5);
});

test('tank: {n}k and {n}j go n metres, rolling to a stop included', () => {
  for (const top of [TANK.speed, TANK.reverse]) {
    for (const v of [0, 2, top, -3]) {
      for (const n of [1, 2, 5, 10, 30]) {
        // (Already too fast to stop within n metres: it rolls on.)
        const least = v > 0 ? (v * v) / (2 * TANK.brake) : 0;
        const went = drive(tankHold(n, v, top), v, top);
        assert.ok(Math.abs(went - Math.max(n, least)) < 0.25, `${n} m at ${v} m/s, ${top} m/s at most: ${went.toFixed(2)} m`);
      }
    }
  }
});
