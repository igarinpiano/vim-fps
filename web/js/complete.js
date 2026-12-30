// Tab on the command line: what a line may go on with.
//
// Pure module: no DOM, testable with node --test.

import { completeTheme } from './themes.js';

/// The commands by their full names (main.js: runCommand also takes short
/// ones, such as :se and :h).
export const COMMANDS = [
  'auto',
  'bench',
  'bots',
  'botskill',
  'connect',
  'custom',
  'eq',
  'follow',
  'fullscreen',
  'help',
  'host',
  'join',
  'ls',
  'mkvimrc',
  'name',
  'net',
  'options',
  'play',
  'practice',
  'quit',
  'range',
  'replay',
  'set',
  'skin',
  'sounds',
  'source',
  'speakers',
  'spec',
  'texture',
  'theme',
  'version',
  'watch',
  'write',
];

/// The candidates for the last word of `line`: { head: what stays before
/// it, cands }, or null when there are none. A value is completed as a value
/// and never as the name of an option. `names`: of those in the match.
export function candidates(line, settings, names = []) {
  const [, lead, text] = line.match(/^([\s:]*)(.*)$/s);
  const m = text.match(/^(\S+)(\s+)(.*)$/s);
  let head;
  let cands;
  if (!m) {
    head = lead;
    cands = COMMANDS.filter((c) => c.startsWith(text));
  } else if (/^(th|themes?|colo|colorscheme)$/.test(m[1]) && !/\s/.test(m[3])) {
    head = `${lead}${m[1]}${m[2]}`;
    cands = completeTheme(m[3]);
  } else if (m[1] === 'follow') {
    head = `${lead}${m[1]}${m[2]}`;
    cands = names.filter((n) => n.toLowerCase().startsWith(m[3].toLowerCase()));
  } else if (/^set?$/.test(m[1])) {
    const word = m[3].match(/\S*$/)[0];
    const value = word.match(/^([a-z]+)[=:](.*)$/);
    const typed = value ? value[2] : word;
    head = line.slice(0, line.length - typed.length);
    if (!value) cands = /^[a-z]*$/.test(word) ? settings.complete(word) : [];
    else cands = value[1] === 'theme' ? completeTheme(value[2]) : settings.completeValue(value[1], value[2]);
  }
  return cands && cands.length ? { head, cands } : null;
}
