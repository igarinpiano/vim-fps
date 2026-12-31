// What `:help ai` says of a host's options is what the host does without
// them (crates/vimfps/src/server.rs), and it takes them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');

test(':help ai: the options of a host, as they are without a word', () => {
  const main = read('web/js/main.js');
  const page = main.slice(main.indexOf('function aiHelp('), main.indexOf('const AI_DOC_URL'));
  const server = read('crates/vimfps/src/server.rs');
  const ai = read('crates/vimfps/src/ai/mod.rs');
  const number = (name) => ai.match(new RegExp(`pub const ${name}: \\w+ = (\\d+);`))[1];
  const see = server.match(/default_value = "(\w+)"[^\n]*\n\s*pub ai_see/)[1];
  const rows = [...page.matchAll(/\['  --([\w-]+)(?: (\w+))?', '([^']*)'\]/g)].map((m) => m.slice(1));
  assert.deepEqual(rows.map((r) => r.slice(0, 2)), [
    ['ai-range', number('DEFAULT_RANGE')],
    ['ai-see', see],
    ['ai-skill', number('DEFAULT_SKILL')],
    ['no-ai', undefined],
  ]);
  for (const [name, value, text] of rows) {
    assert.match(server, new RegExp(`pub ${name.replace('-', '_')}: `), name);
    if (value) assert.ok(text.includes(`既定 ${value}`), name);
  }
  // The page the README has on it is where the link goes.
  const anchor = decodeURIComponent(main.match(/AI_DOC_URL = '[^#']*#([^']+)'/)[1]);
  const heads = read('README.md').split('\n').filter((l) => /^#+ /.test(l));
  const slug = (l) => l.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').replaceAll(' ', '-');
  assert.ok(heads.some((l) => slug(l) === anchor), anchor);
});
