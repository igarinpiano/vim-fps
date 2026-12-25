import { test } from 'node:test';
import assert from 'node:assert/strict';
import { places, placeText } from '../../web/js/ranks.js';

const p = (kills, deaths = 0, out = false) => ({ kills, deaths, out });
const say = (rows, respawn) => places(rows, respawn).map(placeText);

test('places: level players share one', () => {
  assert.deepEqual(say([p(0), p(0), p(0)]), ['1 位タイ', '1 位タイ', '1 位タイ']);
  assert.deepEqual(say([p(9, 1), p(5, 2), p(5, 2), p(5, 3), p(1)]), ['1 位', '2 位タイ', '2 位タイ', '4 位', '5 位']);
  assert.deepEqual(say([p(3)]), ['1 位']);
  assert.deepEqual(say([]), []);
});

test('places: without respawns whoever fell later is ahead', () => {
  // Two still up with as many kills, then the fallen, the last one first.
  const rows = [p(2), p(2), p(1), p(1, 1, true), p(1, 1, true)];
  assert.deepEqual(say(rows, false), ['1 位タイ', '1 位タイ', '3 位', '4 位', '5 位']);
});
