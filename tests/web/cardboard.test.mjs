// The words on the cardboard gun in your hands (cardboard.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { TUBE_PRINT, LABEL_LINES, STAMP_TEXT } from '../../web/js/cardboard.js';

test('the address label shows nothing but blacked-out characters', () => {
  // Only the marks of a label survive: 〒, the dash, 様; everything else is ●.
  for (const line of LABEL_LINES) assert.match(line, /^[●〒\-様]+$/u, line);
  assert.ok(LABEL_LINES.join('').includes('●'));
});

test('the print of the sender is there, as text', () => {
  assert.equal(TUBE_PRINT.length, 3);
  assert.ok(TUBE_PRINT.includes('長野県剣道連盟'));
  for (const line of [...TUBE_PRINT, STAMP_TEXT]) assert.ok(typeof line === 'string' && line.length > 0);
});

test(':set cardboard is on by default', async () => {
  const { OPTIONS } = await import('../../web/js/settings.js');
  assert.equal(OPTIONS.cardboard.type, 'bool');
  assert.equal(OPTIONS.cardboard.def, true);
});
