import test from 'node:test';
import assert from 'node:assert/strict';
import { project, place, windowSize, wire, freeArea, bodyBox, Callout, Callouts } from '../../web/js/callout.js';

const near = (a, b, d = 0.01) => assert.ok(Math.abs(a - b) <= d, `${a} ≈ ${b}`);
const box = (left, top, right, bottom) => ({ left, top, right, bottom });
const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const of = (q, w, h) => box(q.x, q.y, q.x + w, q.y + h);

test('a point of the world on the screen', () => {
  const cam = { x: 0, y: 2, z: 0, yaw: 0, pitch: 0, fov: 90 };
  // Straight ahead (yaw 0 looks along −z): the middle.
  let at = project(cam, { x: 0, y: 2, z: -10 }, 800, 600);
  near(at.x, 400);
  near(at.y, 300);
  near(at.scale, 30);
  // 90° over the height: a point as far up as ahead is at the top edge.
  at = project(cam, { x: 5, y: 12, z: -10 }, 800, 600);
  near(at.x, 550);
  near(at.y, 0);
  // Turned to the left, what is on the left is ahead.
  near(project({ ...cam, yaw: Math.PI / 2 }, { x: -10, y: 2, z: 0 }, 800, 600).x, 400);
  // Straight down, as from the sky: up the screen is where yaw looks.
  at = project({ ...cam, y: 102, pitch: -Math.PI / 2 }, { x: 20, y: 2, z: -10 }, 800, 600);
  near(at.x, 460);
  near(at.y, 270);
  assert.equal(project(cam, { x: 0, y: 2, z: 10 }, 800, 600), null, 'behind');
  // The fisheye (over 120°) shows what a flat view cannot: 90° to the side.
  const side = project({ ...cam, fov: 270 }, { x: 10, y: 2, z: -0.01 }, 800, 600);
  assert.ok(side && side.x > 500 && side.x < 700, `${side && side.x}`);
});

test('the window goes beside the player, clear of them and of the boxes', () => {
  for (const [W, H] of [[430, 716], [834, 1070], [1194, 756], [1440, 766]]) {
    const area = box(0, 0, W, H);
    const { w, h } = windowSize(W, H);
    const at = { x: W / 2, y: H / 2, scale: 40 };
    const q = place({ at, area, boxes: [], w, h, side: 1 });
    assert.equal(q.side, 1);
    assert.ok(q.x > at.x + 0.45 * at.scale && q.y < at.y, `${W}: on the right, not lower`);
    assert.equal(place({ at, area, boxes: [], w, h, side: -1 }).side, -1, 'it stays on its side');
    // Something up there on the right: elsewhere.
    const boxes = [box(W / 2 + 10, 0, W, H / 2)];
    const r = place({ at, area, boxes, w, h, side: 1 });
    assert.ok(r && !meets(of(r, w, h), boxes[0]), `${W}: beside the box`);
  }
  // A phone on its side: between the boxes along the top and the notices.
  const wide = box(0, 0, 852, 316);
  const size = windowSize(852, 316);
  assert.ok(place({ at: { x: 420, y: 190, scale: 28 }, area: wide, boxes: [box(12, 100, 272, 220), box(64, 66, 788, 95), box(464, 180, 664, 310), box(680, 210, 844, 310)], ...size }));
  // Boxes all over: none.
  assert.equal(place({ at: { x: 200, y: 200 }, area: box(0, 0, 400, 400), boxes: [box(0, 0, 400, 400)], w: 130, h: 73 }), null);
});

test('it stands still while the player moves a little, is pushed and pulled along, and gets out of the way of a box', () => {
  const c = new Callout();
  const area = box(0, 0, 1200, 760);
  const step = (at, boxes = [], n = 60) => {
    let r = null;
    for (let i = 0; i < n; i++) r = c.update(1 / 60, { at, area, boxes });
    return r;
  };
  const first = step({ x: 500, y: 400, scale: 30 });
  assert.ok(first.x > 500, 'beside them, to the right');
  assert.deepEqual(step({ x: 506, y: 392, scale: 30 }), first, 'a few steps: it stands still');
  assert.deepEqual(step({ x: 440, y: 410, scale: 30 }), first, 'and off a little');
  // They come up to it: it goes before them, never by leaps and never under them.
  let last = first;
  for (let x = 440; x < 760; x += 5) {
    const at = { x, y: 400, scale: 30 };
    const q = c.update(1 / 60, { at, area, boxes: [] });
    assert.ok(Math.abs(q.x - last.x) <= 6 && Math.abs(q.y - last.y) <= 6, `${q.x - last.x} px in a frame`);
    assert.ok(!meets(of(q, q.w, q.h), bodyBox(at)));
    last = q;
  }
  assert.ok(last.x > first.x + 100, 'pushed along');
  for (let x = 760; x > 300; x -= 5) last = c.update(1 / 60, { at: { x, y: 400, scale: 30 }, area, boxes: [] });
  last = step({ x: 300, y: 400, scale: 30 });
  assert.ok(last.x < 750, 'and pulled along');
  const card = of(last, last.w, last.h);
  const away = step({ x: 300, y: 400, scale: 30 }, [card]);
  assert.ok(!meets(of(away, away.w, away.h), card), 'clear of the new box');
  // The player not in sight (on the way to the next one): it is still there.
  assert.ok(step(null));
  // Something over all of it: gone at once.
  assert.equal(c.update(1 / 60, { at: null, area, boxes: [area] }), null);
  assert.equal(step(null, [area]), null);
});

test('who has a window: the two it is about, then who joins in; and they keep it', () => {
  const area = box(0, 0, 1440, 760);
  const all = new Callouts();
  const at = { 1: { x: 690, y: 600, scale: 48 }, 2: { x: 700, y: 300, scale: 9 }, 3: { x: 380, y: 290, scale: 8 }, 4: { x: 1250, y: 200, scale: 7 }, 5: { x: 1180, y: 480, scale: 7 }, 6: { x: 180, y: 560, scale: 10 } };
  const run = (ids, secs, how = {}) => {
    let r = [];
    for (let i = 0; i < secs * 60; i++) r = all.update(1 / 60, { people: ids.map((id) => ({ id, at: at[id], hot: how.hot?.includes(id) })), n: 4, area, boxes: [], ...how });
    return r.map((q) => q.id);
  };
  assert.deepEqual(run([1, 2, 3, 4, 5, 6], 1 / 60), [1, 2], 'the two at once');
  assert.deepEqual(run([1, 2, 3, 4, 5, 6], 0.2), [1, 2, 3], 'then one after the other');
  assert.deepEqual(run([1, 2, 3, 4, 5, 6], 2), [1, 2, 3, 4], 'as many as there may be');
  // The order of the others changes all the time: theirs stay.
  assert.deepEqual(run([1, 2, 6, 5, 4, 3], 6), [1, 2, 3, 4]);
  // One who gets into the fight: in place of one who is not.
  const now = run([1, 2, 6, 5, 4, 3], 1, { hot: [6] });
  assert.ok(now.includes(6) && now.length === 4, `${now}`);
  // Another enemy: theirs at once.
  assert.deepEqual(run([1, 5, 2, 6, 4, 3], 0.1).slice(0, 2), [1, 5]);
  // Fallen: gone at once. Fewer at a time: the two stay.
  assert.ok(!run([1, 5, 2, 4, 3], 1 / 60).includes(6));
  assert.deepEqual(run([1, 5, 2, 4, 3], 1, { n: 2 }), [1, 5]);
  assert.deepEqual(run([1, 5, 2, 4, 3], 1, { n: 1 }), [1]);
  // On the way to them: only theirs, though they are not in sight.
  at[1] = null;
  assert.deepEqual(run([1], 0.1, { sure: 1, away: true }), [1]);
});

test('someone who rushes over the picture gets no window; out of it for a moment one keeps it', () => {
  const area = box(0, 0, 1440, 760);
  const all = new Callouts();
  const me = { id: 1, at: { x: 690, y: 600, scale: 48 } };
  const run = (at, frames) => {
    let r;
    for (let i = 0; i < frames; i++) r = all.update(1 / 60, { people: [me, { id: 2, at: at(i) }], sure: 1, n: 4, area, boxes: [] });
    return r.some((q) => q.id === 2);
  };
  assert.ok(!run((i) => ({ x: 100 + i * 40, y: 250, scale: 8 }), 30), '2400 px a second');
  assert.ok(run(() => ({ x: 1000, y: 250, scale: 8 }), 60), 'calm again');
  assert.ok(run(() => null, 20), 'a third of a second');
  assert.ok(!run(() => null, 20));
});

test('their body is never under it, wherever they go', () => {
  const area = box(0, 0, 430, 716);
  const c = new Callout();
  const scale = 69;
  let shown = 0;
  let prev = null;
  for (let i = 0; i < 1200; i++) {
    const at = { x: 215 + Math.sin(i / 97) * 150, y: 400 + Math.sin(i / 61) * 90, scale };
    const q = c.update(1 / 60, { at, area, boxes: [box(0, 0, 430, 200), box(235, 420, 430, 610)] });
    if (!q) continue;
    shown++;
    const body = box(at.x - 0.35 * scale, at.y - 0.7 * scale, at.x + 0.35 * scale, at.y + 1.1 * scale);
    // (A step of the player is a pixel or two: the window follows within that.)
    const r = of(q, q.w, q.h);
    const over = Math.min(r.right - body.left, body.right - r.left, r.bottom - body.top, body.bottom - r.top);
    assert.ok(over < 6, `${over.toFixed(1)} px over them at ${i} (${prev && prev.x} → ${q.x})`);
    prev = q;
  }
  assert.ok(shown > 1000, `${shown} of 1200 frames`);
});

test('the free part of the picture', () => {
  const area = box(0, 0, 430, 716);
  assert.deepEqual(freeArea(area, []), area);
  // A phone: boxes along the top, notices low on the right, keys at the bottom.
  const boxes = [box(12, 8, 265, 42), box(12, 57, 418, 93), box(12, 99, 272, 214), box(235, 398, 420, 610), box(10, 660, 58, 710), box(280, 625, 420, 710)];
  assert.deepEqual(freeArea(area, boxes), box(0, 214, 235, 660));
  // A wide screen gives away little.
  const wide = freeArea(box(0, 0, 1440, 766), [box(12, 10, 272, 120), box(400, 50, 1040, 78), box(1230, 510, 1430, 760)]);
  assert.deepEqual(wide, box(0, 120, 1230, 766));
});

test('the line goes aslant from beside the player, then level into the side of the window', () => {
  const win = { x: 300, y: 100, w: 160, h: 90 };
  // Far enough off: 45° up to the middle of its side.
  assert.deepEqual(wire({ x: 150, y: 220 }, win, 10), [[160, 220], [235, 145], [300, 145]]);
  // On its other side.
  assert.deepEqual(wire({ x: 610, y: 220 }, win, 10), [[600, 220], [525, 145], [460, 145]]);
  // Nearer: as high as that goes, and the last bit is level all the same.
  const near2 = wire({ x: 240, y: 230 }, win, 10);
  assert.equal(near2.length, 3);
  assert.ok(near2[1][1] === near2[2][1] && near2[2][0] - near2[1][0] >= 13.9 && near2[2][1] < 190, `${near2}`);
  // Level with it: straight.
  assert.deepEqual(wire({ x: 150, y: 145 }, win, 10), [[160, 145], [160, 145], [300, 145]]);
  assert.equal(wire({ x: 290, y: 145 }, win, 10), null, 'right beside it');
});

test('no room for the first one: rather a smaller one, until there is again', () => {
  // (An upright phone: the notices on the right, the enemy up ahead.)
  const area = box(0, 0, 430, 717);
  const at = { x: 130, y: 485, scale: 60 };
  const boxes = [box(12, 57, 418, 97), box(12, 103, 272, 224), box(220, 398, 420, 616)];
  const bodies = [box(196, 303, 256, 383)];
  const full = windowSize(430, 717);
  assert.equal(place({ at, area, boxes, bodies, ...full }), null);
  const c = new Callout();
  let r = c.update(1 / 60, { at, area, boxes, bodies });
  assert.ok(r && r.w < full.w);
  for (const b of [...boxes, ...bodies, bodyBox(at)]) assert.ok(!meets(of(r, r.w, r.h), b));
  // The notices are gone: a moment later it is as large as ever.
  r = c.update(1 / 60, { at, area, boxes: boxes.slice(0, 2), bodies });
  assert.ok(r.w < full.w);
  for (let i = 0; i < 150; i++) r = c.update(1 / 60, { at, area, boxes: boxes.slice(0, 2), bodies });
  assert.equal(r.w, full.w);
  assert.ok(!meets(of(r, r.w, r.h), bodies[0]) && !meets(of(r, r.w, r.h), bodyBox(at)));
});

test('many at once: none on another, on a player with one, or on a box', () => {
  const area = box(0, 0, 1440, 760);
  const boxes = [box(12, 12, 260, 130), box(360, 45, 1080, 78), box(1230, 500, 1430, 750)];
  const all = [
    { x: 690, y: 600, scale: 48 },
    { x: 700, y: 300, scale: 9 },
    { x: 480, y: 290, scale: 8 },
    { x: 910, y: 235, scale: 7 },
    { x: 1050, y: 240, scale: 7 },
    { x: 300, y: 330, scale: 10 },
  ];
  const windows = [];
  const lines = [];
  all.forEach((at, i) => {
    const s = windowSize(1440, 760, i);
    const q = place({ at, area, boxes: [...boxes, ...windows], bodies: all.filter((o, j) => j !== i && (j < 2 || j < i)).map((o) => bodyBox(o)), lines, clean: i > 0, ...s });
    if (!q) return;
    const r = of(q, s.w, s.h);
    for (const b of [...boxes, ...windows, ...all.filter((o, j) => j < 2 || j <= i).map((o) => bodyBox(o))]) assert.ok(!meets(r, b), `window ${i}`);
    windows.push(r);
    lines.push(wire(at, { ...q, ...s }, 9));
  });
  assert.ok(windows.length >= 5, `${windows.length} of 6`);
});

test('two at once: each beside its player, off the other body, and the lines cross nothing', () => {
  const at = { x: 500, y: 480, scale: 60 };
  const foe = { x: 640, y: 300, scale: 9 };
  const area = box(0, 0, 1194, 756);
  const { w, h } = windowSize(1194, 756);
  const first = place({ at, area, boxes: [], bodies: [bodyBox(foe)], w, h });
  const one = of(first, w, h);
  assert.ok(!meets(one, bodyBox(foe)) && !meets(one, bodyBox(at)));
  const s = windowSize(1194, 756, 1);
  assert.ok(s.w < w, 'the other is smaller');
  const second = place({ at: foe, area, boxes: [one], bodies: [bodyBox(at)], clean: true, ...s });
  const two = of(second, s.w, s.h);
  assert.ok(!meets(two, one) && !meets(two, bodyBox(at)) && !meets(two, bodyBox(foe)));
  // Along both lines, point by point.
  const over = (line, b) => line.slice(1).some(([x2, y2], i) => Array.from({ length: 50 }, (_, k) => [line[i][0] + ((x2 - line[i][0]) * k) / 49, line[i][1] + ((y2 - line[i][1]) * k) / 49]).some(([x, y]) => x > b.left && x < b.right && y > b.top && y < b.bottom));
  assert.ok(!over(wire(at, { ...first, w, h }, 10), bodyBox(foe)));
  assert.ok(!over(wire(foe, { ...second, ...s }, 10), one));
  // A read-out right over them all the way across: only from beyond it, so none.
  const bar = box(0, 200, 1194, 262);
  assert.equal(place({ at: foe, area: box(0, 0, 1194, 300), boxes: [bar], clean: true, ...s }), null);
  assert.ok(place({ at: foe, area: box(0, 0, 1194, 300), boxes: [bar], ...s }), 'the first is shown all the same');
});
