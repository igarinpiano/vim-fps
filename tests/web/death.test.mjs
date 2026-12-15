import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deathScreen, BOOT_TIME } from '../../web/js/death.js';

const dead = { alive: false, respawnMode: true, intermission: null, serverLeft: 0, since: 0, total: 3, booting: false };

test('the stop screen counts down, then the boot screen', () => {
  assert.equal(deathScreen({ ...dead, serverLeft: 2.5 }).screen, 'bsod');
  assert.equal(deathScreen({ ...dead, serverLeft: BOOT_TIME - 0.1 }).screen, 'boot');
  // Before the first snapshot after the kill: counted from the kill.
  assert.equal(deathScreen({ ...dead, since: 1 }).screen, 'bsod');
  assert.equal(deathScreen({ ...dead, since: 2.5 }).screen, 'boot');
  // Once rebooting, it stays until the respawn.
  assert.equal(deathScreen({ ...dead, serverLeft: 2.5, booting: true }).screen, 'boot');
});

test('the match ending while dead: the results, not the death screen', () => {
  // The server holds the respawn countdown through the results, so it may
  // still say 1.2 s (or the local count has run out): neither brings the
  // stop or boot screen back over the results.
  for (const s of [
    { ...dead, intermission: 10, serverLeft: 1.2 },
    { ...dead, intermission: 10, serverLeft: 0.3 },
    { ...dead, intermission: 9, since: 30 },
    { ...dead, intermission: 0, booting: true },
  ]) {
    assert.equal(deathScreen(s).screen, null, JSON.stringify(s));
  }
});

test('no death screen while alive or out of a no-respawn round', () => {
  assert.equal(deathScreen({ ...dead, alive: true }).screen, null);
  assert.equal(deathScreen({ ...dead, respawnMode: false, serverLeft: 2 }).screen, null);
});
