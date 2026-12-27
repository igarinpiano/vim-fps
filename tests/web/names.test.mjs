// A page does not open at all when a module uses a name it has not imported,
// or imports one that is not there. (node --check looks at the syntax only.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../../web/js/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
const read = (f) => readFileSync(new URL(f, dir), 'utf8');

/// The code without comments, and without what is in quotes (but with what is
/// worked out inside a template).
function code(src) {
  let out = '';
  const inside = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const two = src.slice(i, i + 2);
    if (inside.at(-1) === '`') {
      if (c === '\\') i++;
      else if (c === '`') inside.pop();
      else if (two === '${') {
        inside.push('{');
        out += ' (';
        i++;
      }
    } else if (two === '//') i = src.indexOf('\n', i) - 1;
    else if (two === '/*') i = src.indexOf('*/', i) + 1;
    else if (c === "'" || c === '"') {
      for (i++; src[i] !== c; i++) if (src[i] === '\\') i++;
      out += '0';
    } else if (c === '`') {
      inside.push('`');
      out += '0';
    } else if (c === '/' && /(^|[=(,:!&|?{};\n]|=>|return)\s*$/.test(out.slice(-12))) {
      // (A regular expression.)
      for (let set = false; ; ) {
        i++;
        if (src[i] === '\\') i++;
        else if (src[i] === '[') set = true;
        else if (src[i] === ']') set = false;
        else if (src[i] === '/' && !set) break;
      }
      out += '0';
    } else {
      if (inside.length && c === '{') inside.push('{');
      if (inside.length && c === '}') {
        inside.pop();
        if (inside.at(-1) === '`') {
          out += ') ';
          continue;
        }
      }
      out += c;
    }
  }
  return out;
}

const imports = (src) => [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/([\w.]+)'/g)].map((m) => ({ from: m[2], names: m[1].split(',').map((n) => n.trim()).filter(Boolean) }));

test('what a module imports is there', () => {
  for (const f of files) {
    for (const { from, names } of imports(read(f))) {
      const there = read(from);
      for (const n of names.map((n) => n.split(/\s+as\s+/)[0])) {
        const own = new RegExp(`export\\s+(async\\s+)?(const|let|function\\*?|class)\\s+${n.replace(/\$/g, '\\$&')}(?![\\w$])`);
        const listed = [...there.matchAll(/export\s*\{([^}]*)\}/g)].some((m) => m[1].split(',').some((e) => e.trim().split(/\s+as\s+/).at(-1) === n));
        assert.ok(own.test(there) || listed, `${f} imports ${n}, which ${from} does not export`);
      }
    }
  }
});

test('what a module makes or calls it knows', () => {
  const words = new Set('if for while switch catch return typeof await super import function async new in of do else case void delete throw yield constructor'.split(' '));
  // What a browser has and Node has not.
  const page = new Set('addEventListener alert AnalyserNode Audio AudioContext AudioWorkletNode cancelAnimationFrame confirm DOMMatrix FileReader getComputedStyle getSelection Image ImageData IntersectionObserver matchMedia MediaRecorder MutationObserver OffscreenCanvas Path2D PointerEvent prompt requestAnimationFrame requestIdleCallback ResizeObserver webkitAudioContext Worker XMLHttpRequest'.split(' '));
  for (const f of files) {
    const src = code(read(f));
    const known = new Set();
    for (const { names } of imports(read(f))) for (const n of names) known.add(n.split(/\s+as\s+/).at(-1));
    for (const m of src.matchAll(/\b(?:function\*?|class|const|let|var)\s+([\w$]+)/g)) known.add(m[1]);
    // Taken apart, or handed in: `{ a, b: c } =`, `(a, b = 1) =>`, `a =>`.
    for (const m of src.matchAll(/(?<![.\w$])([\w$]+)\s*(?=[,}\])=]|=>)/g)) known.add(m[1]);
    // A method where it is written: `name(...) {`.
    for (const m of src.matchAll(/(?<![.\w$])([\w$]+)\s*\((?:[^()]|\([^()]*\))*\)\s*\{/g)) known.add(m[1]);
    for (const m of src.matchAll(/(?<![.\w$])(new\s+)?([A-Za-z_$][\w$]*)\s*\(/g)) {
      const n = m[2];
      if (!words.has(n)) assert.ok(known.has(n) || n in globalThis || page.has(n), `${f}: ${n} comes from nowhere`);
    }
  }
});
