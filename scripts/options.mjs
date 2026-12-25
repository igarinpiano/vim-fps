// web/options.json: the options of `:set` as `vimfps host` needs to know
// them, to check what it is told to set for everyone (`--set theme=95`; see
// crates/vimfps/src/shared.rs). Made from web/js/settings.js; a host reads
// the one of the client it serves, so a new theme needs no new host.
//
//   node scripts/options.mjs        writes it (tests/web/share.test.mjs
//                                   fails when it is out of date)

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OPTIONS, SMOOTH_GROUP } from '../web/js/settings.js';
import { THEMES } from '../web/js/themes.js';

const FILE = fileURLToPath(new URL('../web/options.json', import.meta.url));

function entry(name, o) {
  const e = { name, ...(o.alias ? { alias: o.alias } : {}) };
  if (o.own) return { ...e, type: 'own' };
  if (o.type === 'bool') return { ...e, type: 'bool' };
  // (No end to it: null.)
  if (o.type === 'number') return { ...e, type: 'number', min: o.min, max: o.max === Infinity ? null : o.max };
  if (o.type !== 'enum') throw new Error(`${name}: a text of one's own, or another type here`);
  // Each value with the other names it goes by.
  const other = name === 'theme' ? new Map(THEMES.map((t) => [t.name, t.alias || []])) : new Map();
  return { ...e, type: 'enum', values: o.values.map((v) => [v, ...(other.get(v) || [])]) };
}

/// The text of the file.
export function optionsJson() {
  const options = Object.entries(OPTIONS).map(([k, o]) => entry(k, o));
  const smooth = SMOOTH_GROUP.filter((k) => !OPTIONS[k].own);
  // One option to a line.
  return `{\n"options": [\n${options.map((o) => JSON.stringify(o)).join(',\n')}\n],\n"smooth": ${JSON.stringify(smooth)}\n}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(FILE, optionsJson());
  console.log(`${FILE}: ${Object.keys(OPTIONS).length} options`);
}
