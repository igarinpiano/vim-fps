import test from 'node:test';
import assert from 'node:assert/strict';
import { doing, inHands } from '../../web/js/world.js';

test('what a watched player holds: an item, their gun, in a tank nothing', () => {
  assert.equal(inHands({ gun: 'ar', tank: null }), 'ar');
  assert.equal(inHands({ gun: 'ar', item: 'medkit' }), 'medkit');
  assert.equal(inHands({ gun: 'sr', item: 'grenade', tank: undefined }), 'grenade');
  assert.equal(inHands({ gun: 'ar', item: 'medkit', tank: 2 }), null);
  assert.equal(inHands({ gun: null }), null);
});

test('and what they are at, in words', () => {
  assert.deepEqual(doing({ gun: 'ar' }), { what: 'AR', how: '' });
  assert.deepEqual(doing({ gun: 'ar', ads: true }), { what: 'AR', how: '構え' });
  // (The second stage: `scope` in the match's state, `zoom` in the admin's.)
  assert.deepEqual(doing({ gun: 'sr', ads: true, scope: true }), { what: 'SR', how: 'スコープ' });
  assert.deepEqual(doing({ gun: 'sr', ads: true, zoom: 2 }), { what: 'SR', how: 'スコープ' });
  assert.deepEqual(doing({ gun: 'ar', ads: true, reload: 0 }), { what: 'AR', how: 'リロード中' });
  assert.deepEqual(doing({ gun: 'ar', item: 'medkit', heal: 0.3 }), { what: '回復キット', how: '回復中' });
  assert.deepEqual(doing({ gun: 'ar', item: 'grenade' }), { what: 'グレネード', how: '' });
  assert.deepEqual(doing({ gun: 'ar', tank: 1, ads: true }), { what: '戦車', how: '' });
  assert.deepEqual(doing({ gun: null }), { what: '—', how: '' });
});
