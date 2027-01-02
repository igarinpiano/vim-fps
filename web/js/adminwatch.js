// The admin page's monitor: the camera, the map and every player's view as
// tiles, one of them alone when it is picked (Enter, or a click), and the
// tools over them.

import { TANK, GUNS, World, doing, eyeHeight, inHands, wrapAngle } from './world.js';
import { Director } from './director.js';
import { frames } from './frames.js';
import { mapColors, paintField, paintRing, inShades } from './mapview.js';
import { TEXTURE_SLOTS } from './textures.js';
import { paint } from './worldart.js';
import { $, S, SKILLS, own, keep, CYCLES, MAX_PER_PAGE, byName, clamp, emit, hpClass, label, nameOf, person, phase, pingClass, players, setText, waiting } from './adminstate.js';

/// The tiles that are nobody's view.
export const CAM = 'cam';
export const MAP = 'map';

let renderer = null;
let theme = null;

const note = (text, err) => emit('note', text, err);

// ---------------------------------------------------------------- what is on

const camOn = () => own.cam !== 'off';
/// The camera and the map come first on every page.
const extras = () => [...(camOn() ? [CAM] : []), ...(own.map ? [MAP] : [])];

/// Everyone whose view may be on the monitor (bots if asked for), in
/// ranking order or by name. Nobody has one before the match.
function viewable() {
  if (waiting()) return [];
  const list = players().filter((p) => own.showBots || !p.bot);
  if (own.order === 'name') list.sort((a, b) => byName.compare(a.name, b.name) || a.id - b.id);
  return list;
}

/// Whose views are on the monitor now (one page of them).
function shown() {
  const all = viewable();
  if (S.solo === CAM || S.solo === MAP) return [];
  if (S.solo != null) return players().filter((p) => p.id === S.solo);
  const per = perPage();
  if (per <= 0) return all;
  S.page = clamp(S.page, 0, pageCount() - 1);
  return all.slice(S.page * per, (S.page + 1) * per);
}

function tileIds() {
  if (S.solo != null) return [S.solo];
  return [...extras(), ...shown().map((p) => p.id)];
}

// ---------------------------------------------------------------- how many, how large

/// A view is not drawn narrower than this when the number is automatic (a
/// quarter of a small page, half of a phone's): past it, the rest go onto
/// pages.
const MIN_TILE = 240;
const minTile = (W) => Math.min(W, clamp(Math.floor(W / 4), 150, MIN_TILE));
/// Title bar and status bar of a tile (px).
const TILE_BARS = 20 + 22 + 2;
const TILE_GAP = 6;

/// The largest tiles that fit `n` of them in W × H: {cols, w}.
function bestGrid(n, W, H) {
  let best = { cols: 1, w: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const lines = Math.ceil(n / cols);
    let w = (W - TILE_GAP * (cols - 1)) / cols;
    const h = w * (9 / 16) + TILE_BARS;
    if (h * lines + TILE_GAP * (lines - 1) > H) w = ((H - TILE_GAP * (lines - 1)) / lines - TILE_BARS) * (16 / 9);
    if (w > best.w) best = { cols, w };
  }
  return best;
}

let autoKey = '';
let autoPer = 0;

/// Automatic: everyone, while all of them fit at least that wide;
/// otherwise as many as fill the screen at that size, row after full row
/// (whatever the number: 15, 28, 42 ...). 0: everyone.
function autoPerPage() {
  const box = $('tiles');
  const W = Math.max(1, box.clientWidth - 12);
  const H = Math.max(1, box.clientHeight - 12);
  const more = extras().length;
  const n = viewable().length;
  const key = `${W}x${H}:${more}:${n}`;
  if (key === autoKey) return autoPer;
  autoKey = key;
  const min = minTile(W);
  if (bestGrid(n + more, W, H).w >= min - 0.5) {
    autoPer = 0;
    return 0;
  }
  const cols = Math.max(1, Math.floor((W + TILE_GAP) / (min + TILE_GAP)));
  const w = (W - TILE_GAP * (cols - 1)) / cols;
  const lines = Math.max(1, Math.floor((H + TILE_GAP) / (w * (9 / 16) + TILE_BARS + TILE_GAP)));
  autoPer = Math.max(1, cols * lines - more);
  return autoPer;
}

/// Views a page holds: the chosen number, or as many as fit (automatic).
/// 0: all of them.
const perPage = () => (own.perPage > 0 ? own.perPage : autoPerPage());

function pageCount() {
  const per = perPage();
  return per > 0 ? Math.max(1, Math.ceil(viewable().length / per)) : 1;
}

export function setPerPage(v) {
  keep('perPage', clamp(v, 0, MAX_PER_PAGE));
  S.page = 0;
  const i = v > 0 ? viewable().findIndex((p) => p.id === S.sel) : -1;
  if (i >= 0) S.page = Math.floor(i / v);
  layoutTiles(true);
}

/// One more or fewer at a time, any number (from automatic: from what it
/// shows now).
function stepPerPage(d) {
  setPerPage(Math.max(0, (own.perPage || perPage() || viewable().length) + d));
}

export function turnPage(d) {
  const n = pageCount();
  if (n <= 1) return note('ページは 1 つだけです。1 ページの人数を減らすと分かれます');
  S.page = (((S.page + d) % n) + n) % n;
  S.cycleAt = performance.now() + own.cycle * 1000;
  return layoutTiles(true);
}

function setCycle(v) {
  keep('cycle', v);
  S.cycleAt = performance.now() + v * 1000;
  renderTools();
}

// ---------------------------------------------------------------- the tools

const PER_CHOICES = [0, 4, 6, 9, 12, 16, 20, 24, 30, 36, 48, 64];

function renderTools() {
  const set = (id, v) => {
    const el = $(id);
    if (document.activeElement !== el && el.value !== String(v)) el.value = String(v);
  };
  set('t-order', own.order);
  set('t-cycle', own.cycle);
  set('t-cam', S.cam.mode);
  // A number that is not in the list (`+`, `-`) goes in.
  const per = $('t-per');
  const list = PER_CHOICES.includes(own.perPage) ? PER_CHOICES : [...PER_CHOICES, own.perPage].sort((a, b) => a - b);
  const auto = own.perPage ? 0 : perPage();
  const key = `${list.join()} ${auto}`;
  if (per._key !== key) {
    per._key = key;
    per.innerHTML = list.map((n) => `<option value="${n}">${n ? `${n} 人` : auto ? `自動 (${auto} 人)` : '自動 (全員)'}</option>`).join('');
  }
  set('t-per', own.perPage);
  $('t-map').checked = own.map;
  $('t-bots').checked = own.showBots;
  const pages = pageCount();
  $('t-pages').hidden = pages <= 1 || S.solo != null;
  $('t-turn').hidden = pages <= 1 || S.solo != null;
  setText($('t-page'), `${S.page + 1} / ${pages}`);
  $('t-back').hidden = S.solo == null;
}

/// The tools with the mouse (each has its key, see watchKey).
function bindTools() {
  const change = (id, act) =>
    $(id).addEventListener('change', (e) => {
      act(e.target);
      emit('home');
    });
  change('t-order', (el) => setOrder(el.value));
  change('t-per', (el) => setPerPage(Number(el.value)));
  change('t-cycle', (el) => setCycle(Number(el.value)));
  change('t-cam', (el) => setCam(el.value));
  change('t-map', (el) => setMapTile(el.checked));
  change('t-bots', (el) => setShowBots(el.checked));
}

function setOrder(v) {
  keep('order', v);
  layoutTiles(true);
}

function setShowBots(on) {
  keep('showBots', on);
  layoutTiles(true);
}

function setMapTile(on) {
  keep('map', on);
  if (!on && S.solo === MAP) S.solo = null;
  layoutTiles(true);
}

// ---------------------------------------------------------------- tiles

let tileKey = '';
const tileEls = new Map();
let tileCols = 1;

/// Lays the tiles out so all of them fit, each a 16:9 picture with its
/// title and status bars.
export function layoutTiles(force) {
  if (!S.state || S.tab !== 'watch') return;
  const box = $('tiles');
  if (S.solo != null && S.solo !== CAM && S.solo !== MAP && !players().some((p) => p.id === S.solo)) S.solo = null;
  if (S.solo === CAM && !camOn()) S.solo = null;
  const ids = tileIds();
  renderTools();
  const key = JSON.stringify([ids, S.solo, perPage()]);
  if (force || key !== tileKey) {
    tileKey = key;
    const W = box.clientWidth - 12;
    const H = box.clientHeight - 12;
    // A fixed number of views keeps one size from page to page.
    const n = S.solo != null ? 1 : Math.max(1, (perPage() > 0 ? perPage() : shown().length) + extras().length);
    const best = bestGrid(n, W, H);
    tileCols = best.cols;
    const w = Math.max(80, Math.floor(best.w));
    box.style.gridTemplateColumns = `repeat(${best.cols}, ${w}px)`;
    box.style.gridAutoRows = `${Math.floor(w * (9 / 16)) + TILE_BARS}px`;
    for (const [id, el] of tileEls) {
      if (!ids.includes(id)) {
        el.remove();
        tileEls.delete(id);
      }
    }
    for (const id of ids) {
      let el = tileEls.get(id);
      if (!el) {
        el = id === CAM ? camTile() : id === MAP ? mapTile() : playerTile(id);
        tileEls.set(id, el);
      }
      box.appendChild(el);
    }
    $('tiles-empty').hidden = ids.length > 0 && !waiting();
    setText($('tiles-empty'), waiting() ? '試合が始まると、全員の視点がここに並びます' : 'bot だけの試合です。「bot も」に印を付けると、bot の視点が並びます');
    if (!waiting() && (viewable().length || S.solo != null)) $('tiles-empty').hidden = true;
  }
  updateTiles();
}

function tile(cls, inside, bar) {
  const el = document.createElement('div');
  el.className = `tile ${cls}`;
  el.innerHTML = `<div class="ttl"><span></span><em></em></div><div class="pic">${inside}</div><div class="sbar">${bar}</div>`;
  return el;
}

function playerTile(id) {
  const el = tile(
    'player',
    '<i class="xh"></i><i class="hm mark"></i><div class="over" hidden></div>',
    '<span class="hpp"><span class="xpbar"><div></div></span><b class="hpn"></b></span><span class="kd"></span><span class="ping"></span>',
  );
  el.addEventListener('click', () => {
    emit('select', id);
    toggleSolo(id);
  });
  return el;
}

/// The field from above, everyone on it.
function mapTile() {
  const el = tile('map', '<canvas></canvas>', '<span class="grow"></span>');
  setText(el.querySelector('.ttl span'), 'マップ');
  const canvas = el.querySelector('canvas');
  // Small: a click makes it large. Large: a click picks who is there, two
  // go to their view.
  el.addEventListener('click', (e) => {
    if (S.solo !== MAP) {
      emit('select', MAP);
      toggleSolo(MAP);
      return;
    }
    const id = whoIsAt(canvas, e);
    if (id != null) emit('select', id);
  });
  el.addEventListener('dblclick', (e) => {
    const id = S.solo === MAP ? whoIsAt(canvas, e) : null;
    if (id != null) toggleSolo(id);
  });
  return el;
}

/// The camera: automatic, or moved by hand, with both sides of the fight it
/// shows under it.
function camTile() {
  const side = (c) => `<span class="${c}"><b></b><span class="xpbar"><div></div></span><i></i></span>`;
  const el = tile(
    'cam',
    '<div class="pad"><button type="button" data-m="up">▲</button><button type="button" data-m="fwd">前</button><button type="button" data-m="back">後</button><button type="button" data-m="down">▼</button></div>',
    `${side('a')}<span class="vsx">対</span>${side('b')}`,
  );
  const pic = el.querySelector('.pic');
  // Drag to look around (the camera goes to hand control); wheel: forward.
  let drag = null;
  pic.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.pad')) return;
    drag = { x: e.clientX, y: e.clientY, moved: 0 };
    pic.setPointerCapture(e.pointerId);
  });
  pic.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.moved < 6) return;
    if (S.cam.mode !== 'free') setCam('free');
    const f = S.cam.free;
    f.yaw = wrapAngle(f.yaw - dx * 0.006);
    f.pitch = clamp(f.pitch - dy * 0.006, -1.5, 1.2);
  });
  pic.addEventListener('pointerup', () => {
    el._dragged = drag && drag.moved >= 6;
    drag = null;
  });
  pic.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (S.cam.mode !== 'free') setCam('free');
      moveFree(-Math.sign(e.deltaY) * 4, 0, 0);
    },
    { passive: false },
  );
  // On a touch screen: held buttons move the hand camera.
  for (const b of el.querySelectorAll('.pad button')) {
    const press = (down) => (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (down) {
        if (S.cam.mode !== 'free') setCam('free');
        S.cam.held.set(`pad-${b.dataset.m}`, b.dataset.m);
      } else S.cam.held.delete(`pad-${b.dataset.m}`);
    };
    b.addEventListener('pointerdown', press(true));
    b.addEventListener('pointerup', press(false));
    b.addEventListener('pointerleave', press(false));
    b.addEventListener('click', (e) => e.stopPropagation());
  }
  el.addEventListener('click', () => {
    if (el._dragged) {
      el._dragged = false;
      return;
    }
    emit('select', CAM);
    toggleSolo(CAM);
  });
  return el;
}

/// One tile alone on the monitor, or all of them again.
export function toggleSolo(id) {
  S.solo = S.solo === id || id == null ? null : id;
  layoutTiles(true);
}

/// One step of the tile cursor (h j k l). With one tile alone, on to the
/// next one, alone too.
function moveTile(key) {
  const back = key === 'h' || key === 'k';
  if (S.solo != null) {
    const all = [...extras(), ...viewable().map((p) => p.id)];
    const j = clamp(all.indexOf(S.solo) + (back ? -1 : 1), 0, all.length - 1);
    if (all[j] == null || all[j] === S.solo) return;
    S.solo = all[j];
    emit('select', all[j]);
    layoutTiles(true);
    return;
  }
  const ids = tileIds();
  if (!ids.length) return;
  const i = ids.indexOf(S.sel);
  if (i < 0) {
    emit('select', ids[0]);
    return;
  }
  const cols = Math.max(1, tileCols);
  const col = i % cols;
  const line = Math.floor(i / cols);
  const lines = Math.ceil(ids.length / cols);
  let j = i;
  if (key === 'h' && col > 0) j = i - 1;
  else if (key === 'l' && col < cols - 1 && i + 1 < ids.length) j = i + 1;
  else if (key === 'k' && line > 0) j = i - cols;
  else if (key === 'j' && line < lines - 1) j = Math.min(i + cols, ids.length - 1);
  if (j !== i) {
    emit('select', ids[j]);
    return;
  }
  // At the edge: the next / previous page, if there is one.
  if (back ? S.page <= 0 : S.page >= pageCount() - 1) return;
  S.page += back ? -1 : 1;
  S.cycleAt = performance.now() + own.cycle * 1000;
  layoutTiles(true);
  const next = tileIds();
  // Same column on the new page (top row going down, bottom row going up).
  let k;
  if (key === 'j') k = col;
  else if (key === 'k') k = (Math.ceil(next.length / cols) - 1) * cols + col;
  // l: the first player there (what comes first is on every page).
  else k = key === 'l' ? Math.min(extras().length, next.length - 1) : next.length - 1;
  emit('select', next[clamp(k, 0, next.length - 1)]);
}

/// A key on the monitor. Returns whether it means anything there.
export function watchKey(key, n, count) {
  switch (key) {
    case 'h':
    case 'j':
    case 'k':
    case 'l':
      for (let i = 0; i < n; i++) moveTile(key);
      return true;
    case 'gg':
    case 'G': {
      const ids = tileIds();
      if (ids.length) emit('select', ids[key === 'G' ? ids.length - 1 : clamp(count - 1, 0, ids.length - 1)]);
      return true;
    }
    case 'Enter':
      if (S.solo != null) toggleSolo(null);
      else if (S.sel != null) toggleSolo(S.sel);
      return true;
    case '+':
    case '-':
      stepPerPage(key === '+' ? n : -n);
      return true;
    case '=':
      setPerPage(0);
      return true;
    case ']':
    case '[':
      turnPage(key === ']' ? n : -n);
      return true;
    case 'c': {
      const v = own.cycle > 0 ? 0 : CYCLES[2];
      setCycle(v);
      note(v ? `${v} 秒ごとに次のページへ進みます` : '自動でページを進めるのをやめました');
      return true;
    }
    case 'r':
      setOrder(own.order === 'name' ? 'rank' : 'name');
      return true;
    case 'b':
      setShowBots(!own.showBots);
      return true;
    case 'a':
      setCam('auto');
      return true;
    case 'o':
    case 'O':
      // The camera by hand: CAMERA mode until Esc.
      if (S.cam.mode !== 'free') setCam('free');
      if (key === 'O') birdsEye();
      emit('select', CAM);
      emit('camera');
      return true;
    default:
      return false;
  }
}

/// A class on a player's tile for a moment (hit mark, being hit).
function flashTile(id, cls, ms) {
  const el = tileEls.get(id);
  if (!el) return;
  el.classList.add(cls);
  clearTimeout(el[`_${cls}`]);
  el[`_${cls}`] = setTimeout(() => el.classList.remove(cls), ms);
}

function setBar(bar, hp) {
  bar.firstChild.style.width = `${hp}%`;
  bar.className = `xpbar ${hpClass(hp)}`;
}

const life = (p) => (p.alive ? Math.max(0, Math.round(p.hp)) : 0);

function updateCamTile() {
  const el = tileEls.get(CAM);
  if (!el) return;
  const { mode, out } = S.cam;
  el.classList.toggle('cur', S.sel === CAM);
  el.classList.toggle('manual', mode === 'free');
  setText(el.querySelector('.ttl span'), mode === 'free' ? 'カメラ (手動)' : 'カメラ');
  const a = out ? person(out.subject) : null;
  const b = out ? person(out.rival) : null;
  setText(el.querySelector('.ttl em'), mode === 'free' ? 'ドラッグで向きを変える' : '');
  for (const [cls, p] of [['a', a], ['b', b]]) {
    const box = el.querySelector(`.sbar .${cls}`);
    box.hidden = !p;
    if (!p) continue;
    setText(box.querySelector('b'), label(p));
    setBar(box.querySelector('.xpbar'), life(p));
    setText(box.querySelector('i'), String(life(p)));
  }
  el.querySelector('.vsx').hidden = !(a && b);
}

function updateMapTile() {
  const el = tileEls.get(MAP);
  if (!el) return;
  el.classList.toggle('cur', S.sel === MAP);
  const { ring } = S.state;
  const text = !ring ? 'リングはありません' : waiting() ? '破線の円まで、リングが縮みます' : ring.shrinking ? 'リングが縮んでいます' : ring.t >= 0 ? `リングは ${Math.ceil(ring.t)} 秒後に縮みます` : 'リングは、もう縮みません';
  setText(el.querySelector('.sbar span'), text);
}

export function updateTiles() {
  if (S.tab !== 'watch' || !S.state) return;
  const st = S.state;
  const now = performance.now();
  updateCamTile();
  updateMapTile();
  for (const p of shown()) {
    const el = tileEls.get(p.id);
    if (!el) continue;
    const before = waiting();
    const set = (cls, is) => el.classList.toggle(cls, is);
    set('waiting', before);
    set('down', before || !p.alive);
    set('fight', st.phase === 'live' && p.alive && now - (S.action.get(p.id) || -1e9) < 1500);
    set('cur', p.id === S.sel);
    set('scoped', p.alive && p.ads && inHands(p) === 'sr' && st.phase === 'live');
    set('aim', p.alive && !!p.ads);
    setText(el.querySelector('.ttl span'), label(p));
    setText(el.querySelector('.ttl em'), p.alive || p.tank != null ? Object.values(doing(p)).join(' ').trim() : '');
    setBar(el.querySelector('.xpbar'), life(p));
    setText(el.querySelector('.hpn'), String(life(p)));
    setText(el.querySelector('.kd'), `${p.kills} / ${p.deaths}`);
    const ping = el.querySelector('.ping');
    setText(ping, p.bot ? SKILLS[(p.level || 3) - 1] : p.ping != null && !p.ai ? `${p.ping} ms` : '');
    ping.className = `ping ${pingClass(p.ping)}`;
    const over = el.querySelector('.over');
    const text = before ? '待機中' : st.phase === 'results' ? '試合終了' : p.alive ? '' : !st.settings.respawn && p.out ? '敗退' : `${Math.ceil(p.respawn)} 秒後に復活`;
    over.hidden = !text;
    setText(over, text);
  }
}

// ---------------------------------------------------------------- the camera

/// The camera: 'auto', 'free' or 'off'.
export function setCam(mode) {
  const was = S.cam.mode;
  S.cam.mode = mode;
  if (mode === 'free' && was !== 'free' && S.cam.last) S.cam.free = { ...S.cam.last };
  if (mode === 'auto' && S.cam.director && S.cam.last) {
    S.cam.director.reset();
    S.cam.director.start(S.cam.last);
  }
  if (mode !== 'free') S.cam.held.clear();
  keep('cam', mode === 'off' ? 'off' : 'auto');
  layoutTiles(true);
}

/// High over where the camera is, looking down.
export function birdsEye() {
  const f = S.cam.free;
  const ground = S.world ? S.world.height(f.x, f.z) : 0;
  f.y = ground + 150;
  f.pitch = -1.45;
}

/// Moves the hand camera: forward, sideways (m), up (m).
function moveFree(fwd, side, up) {
  const f = S.cam.free;
  f.x += -Math.sin(f.yaw) * fwd + Math.cos(f.yaw) * side;
  f.z += -Math.cos(f.yaw) * fwd - Math.sin(f.yaw) * side;
  f.y += up;
  const half = S.map ? S.map.half : 200;
  f.x = clamp(f.x, -half - 50, half + 50);
  f.z = clamp(f.z, -half - 50, half + 50);
  const ground = S.world ? S.world.height(f.x, f.z) : 0;
  f.y = clamp(f.y, ground + 1.2, 400);
}

/// The camera this frame.
function camPose(now, dt, aspect) {
  const c = S.cam;
  if (c.mode === 'free') {
    const f = c.free;
    const ground = S.world ? S.world.height(f.x, f.z) : 0;
    // Faster the higher it is.
    const speed = Math.max(12, (f.y - ground) * 0.7) * dt;
    const held = new Set(c.held.values());
    const way = (a, b) => (held.has(a) ? 1 : 0) - (held.has(b) ? 1 : 0);
    moveFree(way('fwd', 'back') * speed, way('right', 'left') * speed, way('up', 'down') * speed);
    f.yaw = wrapAngle(f.yaw + way('turnl', 'turnr') * 1.6 * dt);
    f.pitch = clamp(f.pitch + way('tiltu', 'tiltd') * 1.0 * dt, -1.5, 1.2);
    c.out = null;
    c.last = { ...f, fov: 70 };
    return c.last;
  }
  if (!c.director || c.director.world !== S.world) c.director = new Director(S.world);
  const alive = waiting()
    ? []
    : players()
        .filter((p) => p.alive && S.view.has(p.id))
        .map((p) => ({ ...p, ...S.view.get(p.id) }));
  const out = c.director.update(now / 1000, dt, alive, aspect);
  if (out) {
    c.out = out;
    c.last = out.cam;
    return out.cam;
  }
  // Nobody to show: a slow turn high over the middle of the field.
  c.out = null;
  const a = (now / 1000) * 0.05;
  c.last = { x: Math.sin(a) * 150, y: 95, z: Math.cos(a) * 150, yaw: a, pitch: -0.5, fov: 60 };
  return c.last;
}

// ---------------------------------------------------------------- 3D

/// What a player sees: eye position, direction and field of view.
function eyeOf(p, v) {
  if (p.tank != null && S.state) {
    const t = S.state.tanks.find((q) => q.id === p.tank);
    if (t) return { x: t.x, y: t.y + TANK.eye, z: t.z, yaw: t.aim, pitch: t.pitch, fov: p.zoom === 2 ? TANK.scope : p.zoom === 1 ? TANK.ads : 80 };
  }
  const g = GUNS[p.gun] || GUNS.ar;
  const fov = p.zoom === 2 ? g.scope : p.zoom === 1 ? g.ads : 80;
  return { x: v.x, y: v.y + eyeHeight(p.sneak), z: v.z, yaw: v.yaw, pitch: v.pitch, fov };
}

/// The host's map is here (or another one is).
export async function takeMap(map) {
  S.map = map;
  S.world = new World(map);
  S.cam.director = null;
  field = null;
  if (!renderer) {
    try {
      const { Renderer } = await import('./render.js');
      const settings = { get: (k) => ({ nameplates: true, hpbars: true, cardboard: true, uianim: false })[k] };
      renderer = new Renderer($('gl'), settings);
      dressWorld();
    } catch (e) {
      note(`視点を映せません (WebGL): ${e.message || e}`, true);
      return;
    }
  }
  renderer.buildMap(S.map);
  renderer.setPickups(S.pickups);
}

/// The theme of this page on what is seen of the match: the map, and (if
/// wanted) the 3D views.
export function wearTheme(t) {
  theme = t;
  field = null;
  wallColour = null;
  dressWorld();
}

function dressWorld() {
  if (!renderer) return;
  const world = (own.world && theme && theme.world) || null;
  renderer.setLook(world);
  for (const slot of Object.keys(TEXTURE_SLOTS)) {
    const t = world && world.textures && world.textures[slot];
    // Skies end in the colour of the haze at the horizon.
    const opts = t && slot === 'sky' ? { horizon: world.fog, ...t.opts } : t && t.opts;
    renderer.setTexture(slot, t ? paint(t.paint, opts) : null, t ? t.size || TEXTURE_SLOTS[slot].size : null, t ? { pixel: !!t.pixel, tint: !!t.tint } : undefined);
  }
}

/// What happens in the match, for the pictures. Returns nothing.
export function watchMessage(m) {
  const now = performance.now();
  switch (m.t) {
    case 'pickups':
      S.pickups = m.list;
      if (renderer) renderer.setPickups(m.list);
      break;
    case 'shot':
      S.action.set(m.id, now);
      S.muzzle.set(m.id, now);
      if (S.cam.director) S.cam.director.note('shot', m.id);
      if (renderer) renderer.tracer(m.from, m.to, false, m.vel, S.specs && S.specs.gravity);
      break;
    case 'shell':
      S.action.set(m.id, now);
      if (renderer) renderer.shell(m.from, m.to, m.vel, S.specs && S.specs.gravity);
      break;
    case 'explode':
      if (renderer) renderer.explosion(m.pos);
      break;
    case 'hit':
      S.action.set(m.attacker, now);
      S.action.set(m.victim, now);
      // As in the player's own view: a mark when they hit, red edges when
      // they are hit.
      if (S.cam.director && m.victim) S.cam.director.note('hit', m.attacker, m.victim);
      if (m.victim && m.attacker !== m.victim) {
        flashTile(m.attacker, m.head ? 'hithead' : 'hit', 160);
        flashTile(m.victim, 'hurt', 350);
      }
      break;
    case 'kill':
      if (S.cam.director) S.cam.director.note('kill', m.killer, m.victim);
      break;
    default:
      break;
  }
}

/// A new state: where everyone is drawn starts from the first position seen
/// (and from a respawn).
export function watchState(st, prev) {
  const before = new Map((prev ? prev.players : []).map((p) => [p.id, p]));
  const now = new Set(st.players.map((p) => p.id));
  for (const p of st.players) {
    const was = before.get(p.id);
    if (!S.view.has(p.id) || (was && !was.alive && p.alive)) S.view.set(p.id, { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch });
  }
  for (const id of [...S.view.keys()]) if (!now.has(id)) S.view.delete(id);
  if (renderer) {
    renderer.setGrenades(st.grenades);
    renderer.setRing(st.ring);
  }
  layoutTiles(false);
}

let last = performance.now();
let ticked = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const st = S.state;
  if (!st || $('desk').hidden) return;
  // Ease each drawn position toward the latest (20 updates a second).
  const k = 1 - Math.exp(-dt * 16);
  for (const p of st.players) {
    const v = S.view.get(p.id);
    if (!v) continue;
    if (Math.hypot(p.x - v.x, p.z - v.z) > 8) Object.assign(v, { x: p.x, y: p.y, z: p.z });
    v.x += (p.x - v.x) * k;
    v.y += (p.y - v.y) * k;
    v.z += (p.z - v.z) * k;
    v.yaw = wrapAngle(v.yaw + wrapAngle(p.yaw - v.yaw) * k);
    v.pitch += (p.pitch - v.pitch) * k;
  }
  if (S.tab !== 'watch') return;
  // Pages turn by themselves when cycling.
  if (own.cycle > 0 && S.solo == null && pageCount() > 1 && now >= S.cycleAt) {
    if (S.cycleAt) turnPage(1);
    S.cycleAt = now + own.cycle * 1000;
  }
  if (renderer && S.map) drawTiles(dt);
  const map = tileEls.get(MAP);
  if (map) drawMap(map.querySelector('canvas'));
  if (now - ticked > 200) {
    ticked = now;
    updateTiles();
  }
}

/// What is behind the tiles, as the page has it.
let wallColour = null;
function wall() {
  if (wallColour == null) {
    const [r, g, b] = (getComputedStyle($('screens')).backgroundColor.match(/\d+/g) || [58, 110, 165]).map(Number);
    wallColour = (r << 16) | (g << 8) | b;
  }
  return wallColour;
}

function drawTiles(dt) {
  const st = S.state;
  const drawn = new Set();
  for (const p of st.players) {
    if (!p.spectator) drawn.add(p.id);
    const v = S.view.get(p.id);
    if (!v || p.spectator) {
      renderer.hidePlayer(p.id);
      continue;
    }
    renderer.setPlayer(p.id, { ...p, ...v, hp: p.hp }, label(p));
  }
  for (const id of [...renderer.players.keys()]) if (!drawn.has(id)) renderer.removePlayer(id);
  renderer.setTanks(st.tanks, S.specs && S.specs.tank_hp, null, (t) => (t.driver != null ? `戦車 ${nameOf(t.driver)}` : '戦車'));
  renderer.updateEffects(dt);
  const r = renderer.renderer;
  r.setScissorTest(false);
  r.setClearColor(wall(), 1);
  r.clear();
  const base = $('gl').getBoundingClientRect();
  const place = (id) => {
    const el = tileEls.get(id);
    if (!el) return null;
    const q = el.querySelector('.pic').getBoundingClientRect();
    return q.width >= 8 && q.height >= 8 ? { x: q.left - base.left, y: q.top - base.top, w: q.width, h: q.height } : null;
  };
  const camAt = place(CAM);
  if (camAt) renderer.renderInset({ cam: camPose(performance.now(), dt, camAt.w / camAt.h), rect: camAt, hide: null });
  if (waiting()) return;
  for (const p of shown()) {
    const v = S.view.get(p.id);
    const rect = v && place(p.id);
    if (!rect) continue;
    // Their gun in their hands, flashing and kicking when they fire.
    const since = performance.now() - (S.muzzle.get(p.id) || -1e9);
    const scope = p.ads && inHands(p) === 'sr';
    const vm = { held: inHands(p), ads: p.ads ? 1 : 0, kick: Math.max(0, 0.06 - since * 0.0006), flash: since < 50, hide: !p.alive || p.tank != null || scope };
    renderer.renderInset({ cam: eyeOf(p, v), rect, hide: p.id, vm });
  }
}

// ---------------------------------------------------------------- the map

const PLAYER_HUES = [0.0, 0.58, 0.12, 0.33, 0.8, 0.5, 0.05, 0.68, 0.22, 0.9];
/// Narrower than this, the map has no room for names (px).
const NAMES_FROM = 300;

/// The field (ground and buildings), drawn once for each size.
let field = null;
function fieldImage(size, col) {
  if (field && field.width === size) return field;
  field = document.createElement('canvas');
  field.width = field.height = size;
  paintField(field.getContext('2d'), S.map, size, col);
  return field;
}

let shaded = 0;
function drawMap(canvas) {
  const st = S.state;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!S.map || !w || !h) return;
  const col = mapColors(theme);
  const now = performance.now();
  // Few colours take a pass over every pixel: ten times a second will do.
  if (col.shades) {
    if (now - shaded < 100) return;
    shaded = now;
  }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  const W = Math.min(w, h);
  const ox = (w - W) / 2;
  const oy = (h - W) / 2;
  const { half } = S.map;
  const k = W / (half * 2);
  const at = (v) => (v + half) * k;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, ox * dpr, oy * dpr);
  ctx.beginPath();
  ctx.rect(0, 0, W, W);
  ctx.save();
  ctx.clip();
  ctx.drawImage(fieldImage(Math.round(W * dpr), col), 0, 0, W, W);
  if (st.ring) paintRing(ctx, st.ring, k, at, [0, 0, W, W], col);
  const u = clamp(W / 560, 0.7, 1.6);
  ctx.lineWidth = 1.5 * u;
  ctx.strokeStyle = '#000';
  for (const t of st.tanks) {
    ctx.save();
    ctx.translate(at(t.x), at(t.z));
    ctx.rotate(-t.yaw);
    ctx.fillStyle = t.driver != null ? col.driven : col.tank;
    ctx.fillRect(-5 * u, -6.5 * u, 10 * u, 13 * u);
    ctx.strokeRect(-5 * u, -6.5 * u, 10 * u, 13 * u);
    ctx.restore();
  }
  // Waiting: nobody is on the field yet.
  const there = waiting() ? [] : players().filter((p) => S.view.has(p.id));
  for (const p of there) drawPlayer(ctx, p, S.view.get(p.id), at, u, col, now);
  if (W >= NAMES_FROM) for (const p of there) if (p.alive) nameTag(ctx, p, S.view.get(p.id), at, u);
  ctx.restore();
  if (col.shades) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    inShades(ctx, canvas.width, canvas.height, col.shades, Math.max(1, Math.round(dpr)) * 2);
  }
  canvas._at = { ox, oy, k, half };
}

function drawPlayer(ctx, p, v, at, u, col, now) {
  const x = at(v.x);
  const y = at(v.z);
  if (!p.alive) {
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.lineWidth = 2 * u;
    ctx.beginPath();
    ctx.moveTo(x - 4 * u, y - 4 * u);
    ctx.lineTo(x + 4 * u, y + 4 * u);
    ctx.moveTo(x + 4 * u, y - 4 * u);
    ctx.lineTo(x - 4 * u, y + 4 * u);
    ctx.stroke();
    return;
  }
  const picked = p.id === S.sel;
  const hue = (PLAYER_HUES[p.id % PLAYER_HUES.length] * 360).toFixed(0);
  // Where each one looks: a wedge as wide as their view.
  const eye = eyeOf(p, v);
  const wide = ((eye.fov / 2) * Math.PI) / 180;
  const dir = -eye.yaw - Math.PI / 2;
  ctx.fillStyle = picked ? col.wedge : col.player ? 'rgba(0, 0, 0, 0.12)' : `hsla(${hue}, 70%, 55%, 0.22)`;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.arc(x, y, (p.zoom ? 60 : 36) * u, dir - wide, dir + wide);
  ctx.closePath();
  ctx.fill();
  const firing = now - (S.action.get(p.id) || -1e9) < 1500;
  ctx.fillStyle = picked ? col.view : col.player || `hsl(${hue}, 65%, 50%)`;
  ctx.strokeStyle = firing ? col.shot : '#000';
  ctx.lineWidth = (firing ? 3 : 1.5) * u;
  ctx.beginPath();
  ctx.arc(x, y, (picked ? 6 : 4.5) * u, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

function nameTag(ctx, p, v, at, u) {
  ctx.font = `600 ${Math.round(12 * u)}px ${(theme && theme.world && theme.world.labels && theme.world.labels.font) || 'system-ui, sans-serif'}`;
  ctx.lineWidth = 3 * u;
  ctx.strokeStyle = '#000';
  ctx.fillStyle = '#fff';
  const text = `${p.name} ${life(p)}`;
  ctx.strokeText(text, at(v.x) + 7 * u, at(v.z) - 6 * u);
  ctx.fillText(text, at(v.x) + 7 * u, at(v.z) - 6 * u);
}

/// The player nearest to a click on the map, if one is there.
function whoIsAt(canvas, e) {
  const m = canvas._at;
  if (!m) return null;
  const box = canvas.getBoundingClientRect();
  const wx = (e.clientX - box.left - m.ox) / m.k - m.half;
  const wz = (e.clientY - box.top - m.oy) / m.k - m.half;
  let best = null;
  for (const p of players()) {
    const v = S.view.get(p.id);
    const d = v ? Math.hypot(v.x - wx, v.z - wz) : Infinity;
    if (d < 14 && (!best || d < best.d)) best = { id: p.id, d };
  }
  return best && best.id;
}

// ---------------------------------------------------------------- start

export function startWatch() {
  S.cam.mode = own.cam;
  $('t-cycle').innerHTML = CYCLES.map((s) => `<option value="${s}">${s ? `${s} 秒ごと` : '手で'}</option>`).join('');
  bindTools();
  // (The canvas covers the screens, not the window.)
  new ResizeObserver(() => {
    if (renderer) renderer.resize();
    layoutTiles(true);
  }).observe($('screens'));
  frames(frame);
}

export const watchTitle = () => (S.solo === CAM ? 'カメラ' : S.solo === MAP ? 'マップ' : S.solo != null ? `${nameOf(S.solo)} の視点` : '');
