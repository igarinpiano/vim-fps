// The read-outs some themes bring along (themes.js: `hud`), drawn over the
// 3D view next to the usual ones: gta (health, stars, cash and the weapon),
// craft (hearts and a hotbar), rpg (a status window), sheet (the name box
// and the formula bar). Where they go is up to themes.css; #th-tl and
// #th-tr are boxes at the top left and right that main.js (layoutHud) keeps
// the others clear of.
//
// They show what the task bar shows, in another way: nothing here is known
// to one theme only.

import { pix, columnName } from './themedeco.js';

const svg = (view, inner, cls = '') => `<svg class="${cls}" viewBox="${view}">${inner}</svg>`;

// ---------------------------------------------------------------- weapons, from the side

/// White shapes, 120 × 40, the muzzle to the right.
const SIDE = {
  ar: 'M2 15l4-3h20l3-3h13l2-4h20l2 4h20v3h10V8h3v4h15v4H99v3H84l-3 2H62c0 5 2 10 5 14l-9 3c-4-5-6-11-6-17h-6l-5 13h-9l4-13-9-1-12 7H5L2 25z',
  smg: 'M14 13l3-3h20l3-3h30l2 3h16v3h14v4H88v4H70l-2 1v16h-9V22h-9l-4 12h-9l3-12-6-1-13 1-2 6h-5l1-7z',
  sg: 'M2 17l10-3 18-1 8-4h30v2h50v3H70v2h36v5H74l-3-2H48l-8 2-10 1-14 8H4z',
  sr: 'M2 17l8-3h22l4-3h8V8h-8V3h34v5h-8v3h10l4 3h42v3H76l-2 3H60l-2 8h-7l1-8-8 1-5 9h-8l4-9-11 1-10 5H4z',
  grenade: 'M55 3h12l3 3h9l5 10-3 2-5-8h-7v3h1c7 3 11 8 11 14 0 8-7 12-20 12s-20-4-20-12c0-6 4-11 11-14h1V6z',
  medkit: 'M50 4h20a4 4 0 0 1 4 4v3h12a5 5 0 0 1 5 5v17a5 5 0 0 1-5 5H34a5 5 0 0 1-5-5V16a5 5 0 0 1 5-5h12V8a4 4 0 0 1 4-4zm1 5v2h18V9zm5 7v5h-5v7h5v5h8v-5h5v-7h-5v-5z',
  tank: 'M8 26l5-7h22l4-9h30l3 4h46v4H73l2 1h15l7 7c4 0 7 2 7 6s-4 7-9 7H18c-6 0-10-3-10-7 0-3 1-5 3-6z',
  none: 'M44 12c3-4 8-6 14-6h12c7 0 12 4 13 10v8c-1 7-6 11-14 11H56c-8 0-13-4-14-10zM50 16v3h26v-3zM50 23v3h26v-3z',
};

const icon = (d, cls) => svg('0 0 24 24', `<path d="${d}"/>`, cls);
const HEART = 'M12 21S3 14.5 3 8.6C3 5.4 5.4 3 8.2 3c1.6 0 3 .8 3.8 2 .8-1.2 2.2-2 3.8-2C18.6 3 21 5.4 21 8.6 21 14.5 12 21 12 21z';
const STAR = 'M12 1.8l3.15 6.6 7.25.95-5.3 5.03 1.33 7.19L12 18.08l-6.43 3.49L6.9 14.38 1.6 9.35l7.25-.95z';
const SHIELD = 'M3 9h3V5h9v2h7v2h-7v1h3l3 4v4l-2 2H5l-3-3v-4z';
const BOX = 'M9 3h6l1 1v3h4l1 1v12l-1 1H4l-1-1V8l1-1h4V4zm1 2v2h4V5zm.5 5v2.5H8v3h2.5V18h3v-2.5H16v-3h-2.5V10z';
const BOMB = 'M9 2h5l1 1h4l2 5-1.5.6L18 5h-3v2c3 1 5 3.5 5 7 0 4.5-3.6 8-8 8s-8-3.5-8-8c0-3.5 2-6 5-7z';
const SHOE = 'M3 5h6l1 5c2 2 5 3 9 4 1.5.4 2 1.5 2 3v2H3zM3 20.5h18V22H3z';

// ---------------------------------------------------------------- pixels for the hotbar

const PALETTE = { k: '#1c1c1c', g: '#8b8b8b', G: '#5a5a5a', l: '#c6c6c6', w: '#ffffff', b: '#8a5a2a', B: '#5e3a18', r: '#e02020', R: '#9a1010', p: '#ff9a9a', o: '#4f7a32', O: '#35561f', y: '#f2d24a', d: '#3a2a1a' };

const HEART_9 = ['.kk...kk.', 'krrk.krrk', 'krwrkrrrk', 'krrrrrrrk', 'krrrrrrRk', '.krrrrRk.', '..krrRk..', '...kRk...', '....k....'];
const half = (rows) => rows.map((row) => [...row].map((c, x) => (x > 4 && c !== 'k' && c !== '.' ? 'e' : c)).join(''));
const empty = (rows) => rows.map((row) => row.replace(/[^k.]/g, 'e'));
const HEARTS = { ...PALETTE, k: '#000000', e: '#3b2626' };
const PLATE_9 = ['.........', 'kk.....kk', 'klkkkkklk', 'klllllllk', 'kkllgllkk', '.kllgllk.', '.klgggGk.', '.kGgggGk.', '..kkkkk..'];
const BREAD_9 = ['......kk.', '.....kybk', '....kybbk', '...kybybk', '..kybbbk.', '.kybybk..', '.kbbbk...', '..kkk....', '.........'];

const ITEMS = {
  ar: ['................', '............kk..', '...........kgk..', '..........kgk...', '.........kgk....', '........kggk....', '.......kgGk.....', '......kgGkk.....', '.....kgGgGk.....', '....kgGkkGk.....', '...kbGGk.kGk....', '..kbbkGk..kk....', '.kbbk.kk........', '.kbBk...........', '..kk............', '................'],
  smg: ['................', '................', '...........kk...', '..........kgk...', '.........kgk....', '........kgGk....', '.......kgGkk....', '......kgGkGk....', '.....kgGk.kGk...', '.....kGGk.kGk...', '....kGkGk..kk...', '...kGk.kGk......', '...kk...kk......', '................', '................', '................'],
  sg: ['.............kk.', '............kgk.', '...........kgk..', '..........kgk...', '.........kgbk...', '........kgbk....', '.......kgbk.....', '......kggk......', '.....kgGk.......', '....kbGk........', '...kbbk.........', '..kbbk..........', '.kbBk...........', '.kBBk...........', '..kk............', '................'],
  sr: ['..............k.', '.............kk.', '............kgk.', '...........kgk..', '....kk....kgk...', '...kllk..kgk....', '....kllkkgk.....', '.....kllgk......', '......kggk......', '.....kgGkk......', '....kbGkGk......', '...kbbk.kk......', '..kbbk..........', '.kbBk...........', '.kBk............', '..k.............'],
  grenade: ['................', '......kkk.......', '.....kgggkk.....', '.....kGGkklk....', '......kGk.klk...', '.....kkokk.kk...', '....kooooOk.....', '...koooOooOk....', '...kowoOooOk....', '...kOOOOOOOk....', '...kooOooOOk....', '...kooOooOOk....', '....kOOOOOk.....', '.....kkkkk......', '................', '................'],
  medkit: ['................', '................', '.....kkkkkk.....', '....kk....kk....', '..kkkkkkkkkkkk..', '..kwwwwwwwwwlk..', '..kwwwwrrwwwlk..', '..kwwwwrrwwwlk..', '..kwwrrrrrrwlk..', '..kwwrrrrrrwlk..', '..kwwwwrrwwwlk..', '..kwwwwrrwwwlk..', '..kllllllllllk..', '..kkkkkkkkkkkk..', '................', '................'],
};

// ---------------------------------------------------------------- the kinds

const count = (n) => (n >= 1000 ? '∞' : String(n));
const cash = (kills, deaths) => Math.max(0, kills * 1000 - deaths * 250);

export const KINDS = {
  gta: {
    html: () => `<div id="th-tl">
<div class="stat hp">${icon(HEART)}<i><b data-at="hp"></b></i><span data-at="hpn"></span></div>
<div class="stat tank" data-at="tank">${icon(SHIELD)}<i><b data-at="thp"></b></i><span data-at="thpn"></span></div>
<div class="bag"><span data-at="med">${icon(BOX)}<em data-at="medn"></em></span><span data-at="gre">${icon(BOMB)}<em data-at="gren"></em></span><span data-at="sneak" class="soft">${icon(SHOE)}</span></div>
</div>
<div id="th-tr">
<div class="stars" data-at="stars">${icon(STAR).repeat(6)}</div>
<div class="cash"><span data-at="cash"></span><em data-at="gain"></em></div>
<div class="gun"><span data-at="side"></span><b data-at="ammo"></b><small data-at="rest"></small></div>
</div>`,
    update(h, st) {
      const { inv, hp } = st.me;
      h.wide('hp', hp);
      h.on('hp', 'low', hp <= 30);
      h.text('hpn', Math.max(0, hp));
      h.on('tank', 'hidden', !st.tank);
      if (st.tank) {
        h.wide('thp', (st.tank.hp / st.tank.max) * 100);
        h.text('thpn', Math.round(st.tank.hp));
      }
      h.text('medn', inv.medkits);
      h.on('med', 'off', !inv.medkits);
      h.text('gren', inv.grenades);
      h.on('gre', 'off', !inv.grenades);
      h.on('sneak', 'off', !st.sneak);
      // Stars: whom you got in this life.
      if (h.changed('streak', st.streak)) [...h.at.stars.children].forEach((s, i) => s.classList.toggle('on', i < st.streak));
      const money = cash(st.kills, st.deaths);
      const before = h.seen.money;
      if (h.changed('money', money)) {
        h.text('cash', `$${money.toLocaleString('en-US')}`);
        if (before !== undefined) h.flash('gain', `${money > before ? '+' : '−'}$${Math.abs(money - before).toLocaleString('en-US')}`, money > before ? 'up' : 'down');
      }
      const what = st.tank ? 'tank' : inv.sel === 'medkit' || inv.sel === 'grenade' ? inv.sel : st.gun ? st.gun.gun : 'none';
      if (h.changed('side', what)) h.at.side.innerHTML = svg('0 0 120 40', `<path d="${SIDE[what] || SIDE.ar}"/>`);
      const gun = !st.tank && what !== 'medkit' && what !== 'grenade' && st.gun;
      h.text('ammo', gun ? gun.ammo : st.tank ? (st.tank.reload >= 0 ? `${Math.round(st.tank.reload * 100)}%` : '1') : what === 'medkit' ? inv.medkits : what === 'grenade' ? inv.grenades : '');
      h.text('rest', gun ? count(gun.reserve) : '');
      h.on('ammo', 'low', !!gun && gun.ammo <= Math.max(1, (st.mag || 0) * 0.2));
    },
  },

  craft: {
    html: () => `<div class="bars"><div class="hearts" data-at="hearts"></div><div class="food" data-at="food"></div></div>
<div class="plates" data-at="plates"></div>
<div class="xp"><i data-at="xp"></i><b data-at="level"></b></div>
<div class="hotbar" data-at="bar">${'<div class="slot"><span></span><b></b></div>'.repeat(9)}</div>
<div class="item" data-at="item"></div>`,
    update(h, st) {
      const { inv } = st.me;
      const hp = Math.max(0, st.me.hp);
      if (h.changed('hearts', Math.ceil(hp / 5))) {
        const n = Math.ceil(hp / 5);
        const one = (i) => pix(n >= i * 2 + 2 ? HEART_9 : n === i * 2 + 1 ? half(HEART_9) : empty(HEART_9), HEARTS);
        h.at.hearts.innerHTML = Array.from({ length: 10 }, (_, i) => one(i)).join('');
        h.on('hearts', 'low', hp <= 20);
      }
      // Something to eat for each medkit.
      const most = st.most.medkits;
      if (h.changed('food', `${inv.medkits}/${most}`)) h.at.food.innerHTML = Array.from({ length: most }, (_, i) => pix(i < inv.medkits ? BREAD_9 : empty(BREAD_9), HEARTS)).join('');
      // Armour: the tank around you.
      const plates = st.tank ? Math.ceil((st.tank.hp / st.tank.max) * 10) : 0;
      if (h.changed('plates', plates)) h.at.plates.innerHTML = plates ? Array.from({ length: 10 }, (_, i) => pix(i < plates ? PLATE_9 : empty(PLATE_9), HEARTS)).join('') : '';
      h.wide('xp', st.tank ? (st.tank.reload >= 0 ? st.tank.reload * 100 : 100) : st.gun && st.mag ? (st.gun.ammo / st.mag) * 100 : 0);
      h.text('level', st.kills || '');
      const slots = [
        inv.guns[0] && ['gun0', inv.guns[0].gun, inv.guns[0].ammo],
        inv.guns[1] && ['gun1', inv.guns[1].gun, inv.guns[1].ammo],
        inv.medkits > 0 && ['medkit', 'medkit', inv.medkits],
        inv.grenades > 0 && ['grenade', 'grenade', inv.grenades],
      ];
      const order = ['gun0', 'gun1', 'medkit', 'grenade'];
      slots.forEach((s, i) => {
        const el = h.at.bar.children[i];
        if (h.changed(`slot${i}`, s ? s[1] : '')) el.firstChild.innerHTML = s ? pix(ITEMS[s[1]] || ITEMS.ar, PALETTE) : '';
        if (h.changed(`count${i}`, s ? s[2] : '')) el.lastChild.textContent = s ? String(s[2]) : '';
        if (h.changed(`sel${i}`, inv.sel === order[i])) el.classList.toggle('sel', inv.sel === order[i]);
      });
      if (h.changed('held', st.tank ? 'tank' : `${inv.sel} ${st.gun ? st.gun.gun : ''}`)) h.flash('item', st.held(), 'item');
    },
  },

  rpg: {
    html: () => `<div id="th-tl"><h2 data-at="name"></h2><dl>
<dt>レベル</dt><dd data-at="level"></dd>
<dt>HP</dt><dd data-at="hp"></dd>
<dt data-at="ammol"></dt><dd data-at="ammo"></dd>
<dt>やくそう</dt><dd data-at="med"></dd>
<dt>ばくだん</dt><dd data-at="gre"></dd>
<dt>ゴールド</dt><dd data-at="gold"></dd>
</dl></div>`,
    update(h, st) {
      const { inv } = st.me;
      const hp = Math.max(0, st.me.hp);
      h.text('name', st.name);
      h.text('level', st.kills + 1);
      h.text('hp', hp);
      h.text('ammol', st.tank ? 'せんしゃ' : st.gun ? 'たま' : 'ぶき');
      h.text('ammo', st.tank ? Math.round(st.tank.hp) : st.gun ? `${st.gun.ammo}/${count(st.gun.reserve)}` : 'なし');
      h.text('med', inv.medkits);
      h.text('gre', inv.grenades);
      h.text('gold', st.kills * 35);
      // Everything written turns with your health: white, yellow, red.
      if (h.changed('state', hp <= 25 ? 'dying' : hp <= 50 ? 'hurt' : '')) document.body.dataset.state = h.seen.state;
    },
    end() {
      delete document.body.dataset.state;
    },
  },

  sheet: {
    html: () => `<div class="xl-name" data-at="cell"></div><div class="xl-f" data-at="f"></div><i class="xl-c" data-at="col"></i><i class="xl-r" data-at="row"></i>`,
    update(h, st) {
      // The field as a sheet of 2 m cells: where you stand is the cell.
      h.text('cell', `${columnName(Math.max(0, Math.floor((st.x + st.half) / 2)))}${Math.max(1, Math.floor((st.z + st.half) / 2) + 1)}`);
      const gun = st.gun ? `${st.gunName}, ${st.gun.ammo}, ${count(st.gun.reserve)}` : '"素手"';
      h.text('f', st.tank ? `=TANK(${Math.round(st.tank.hp)}, ${st.tank.reload >= 0 ? `${Math.round(st.tank.reload * 100)}%` : 'TRUE'})` : st.mode === 'VIEW' ? `=VLOOKUP("敵", ${gun}, FALSE)` : `=SHOOT(${gun})`);
    },
  },
};

export class ThemeHud {
  constructor(root) {
    this.root = root;
    this.kind = null;
    this.at = {};
    this.seen = {};
  }

  /// Puts the read-outs `kind` on the screen (null: none).
  set(kind) {
    if (kind === this.kind) return;
    if (this.kind && KINDS[this.kind].end) KINDS[this.kind].end();
    this.kind = KINDS[kind] ? kind : null;
    this.root.className = this.kind || '';
    this.root.innerHTML = this.kind ? KINDS[kind].html() : '';
    this.seen = {};
    this.at = {};
    for (const el of this.root.querySelectorAll('[data-at]')) this.at[el.dataset.at] = el;
  }

  /// st: what main.js knows (updateThemeHud); without `me` (watching) they
  /// are hidden.
  update(st) {
    if (!this.kind) return;
    if (this.changed('shown', !!st.me)) this.root.classList.toggle('hidden', !st.me);
    if (st.me) KINDS[this.kind].update(this, st);
  }

  // Once a frame, so the page is touched only where something changed.

  changed(key, value) {
    if (this.seen[key] === value) return false;
    this.seen[key] = value;
    return true;
  }

  text(name, value) {
    if (this.changed(`t:${name}`, value)) this.at[name].textContent = value;
  }

  on(name, cls, yes) {
    if (this.changed(`c:${name}:${cls}`, yes)) this.at[name].classList.toggle(cls, yes);
  }

  /// A bar's length, in percent.
  wide(name, percent) {
    const w = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
    if (this.changed(`w:${name}`, w)) this.at[name].style.width = w;
  }

  /// A text that shows for a moment (its animation, in themes.css, starts
  /// over).
  flash(name, text, cls = '') {
    const el = this.at[name];
    el.textContent = text;
    el.className = cls;
    void el.offsetWidth;
    el.classList.add('flash');
  }
}
