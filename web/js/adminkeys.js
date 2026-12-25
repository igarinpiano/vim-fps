// The keys of the admin page: which one was meant, whatever the keyboard
// makes of it. A button that says (S) is pressed with S, with or without
// Shift, with Caps Lock on, and with the Japanese input on.
//
// Pure module: no DOM, testable with node --test.

/// What the Japanese input makes of some keys (full-width signs aside).
const KANA_SIGNS = { '「': '[', '」': ']', ー: '-', '・': '/', '、': ',', '。': '.' };
/// Signs by their place, for when the input says nothing about the key:
/// [plain, with Shift].
const PLACES = { Slash: ['/', '?'], Semicolon: [';', ':'], BracketLeft: ['[', '{'], BracketRight: [']', '}'], Minus: ['-', '_'], Equal: ['=', '+'], Space: [' ', ' '], Enter: ['Enter', 'Enter'], NumpadEnter: ['Enter', 'Enter'], Escape: ['Escape', 'Escape'], Tab: ['Tab', 'Tab'], Backspace: ['Backspace', 'Backspace'] };

/// The key of a keydown event as Vim writes it: 's', 'S', 'Escape', ':'.
/// `caps`: Caps Lock is on (it changes nothing).
export function meantKey({ key, code = '', shiftKey = false, ctrlKey = false, keyCode = 0 }, caps = false) {
  // Ctrl-[ is Esc (the browser takes Esc out of full screen).
  if (ctrlKey && key === '[') return 'Escape';
  let k = key;
  // The Japanese input has the key: as 'Process', or as what it would write.
  if (k === 'Process' || k === 'Unidentified' || keyCode === 229 || /^[^\u0000-\u007f]$/.test(k)) {
    const letter = code.match(/^Key([A-Z])$/);
    const digit = code.match(/^(?:Digit|Numpad)(\d)$/);
    if (letter) k = shiftKey ? letter[1] : letter[1].toLowerCase();
    else if (k.length === 1) k = KANA_SIGNS[k] || k.normalize('NFKC');
    else if (digit && !shiftKey) [, k] = digit;
    else if (PLACES[code]) k = PLACES[code][shiftKey ? 1 : 0];
    else if (/^Arrow/.test(code)) k = code;
  }
  if (caps && /^[a-z]$/i.test(k)) return shiftKey ? k.toUpperCase() : k.toLowerCase();
  return k;
}

/// Letters that are one thing small and another large.
const TWO = 'ghljko';
/// ... and those written large on their buttons.
const LARGE = 'sft';

/// The letter as the page knows it: S for s, y for Y.
export function letter(k) {
  if (!/^[a-z]$/i.test(k)) return k;
  const small = k.toLowerCase();
  if (TWO.includes(small)) return k;
  return LARGE.includes(small) ? small.toUpperCase() : small;
}
