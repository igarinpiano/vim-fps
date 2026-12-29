import test from 'node:test';
import assert from 'node:assert/strict';
import { project, place, windowSize, wire, Callout } from '../../web/js/callout.js';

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

test('the window goes up and aside, clear of the player and of the boxes', () => {
  for (const [W, H] of [[430, 716], [834, 1070], [1194, 756], [1440, 766]]) {
    const area = box(0, 0, W, H);
    const { w, h } = windowSize(W, H);
    const at = { x: W / 2, y: H / 2, scale: 40 };
    const q = place({ at, area, boxes: [], w, h, side: 1 });
    assert.equal(q.side, 1);
    assert.ok(q.x > at.x && q.y + h < at.y, `${W}: up on the right`);
    assert.equal(place({ at, area, boxes: [], w, h, side: -1 }).side, -1, 'it stays on its side');
    // Something up there on the right: elsewhere.
    const boxes = [box(W / 2 + 10, 0, W, H / 2)];
    const r = place({ at, area, boxes, w, h, side: 1 });
    assert.ok(r && !meets(of(r, w, h), boxes[0]), `${W}: beside the box`);
  }
  // Boxes all over: none.
  assert.equal(place({ at: { x: 200, y: 200 }, area: box(0, 0, 400, 400), boxes: [box(0, 0, 400, 400)], w: 130, h: 73 }), null);
});

test('it stays while the player moves a little, goes along when they go far, and out of the way of a box', () => {
  const c = new Callout();
  const area = box(0, 0, 1200, 760);
  const step = (at, boxes = [], n = 60) => {
    let r = null;
    for (let i = 0; i < n; i++) r = c.update(1 / 60, { at, area, boxes });
    return r;
  };
  const first = step({ x: 600, y: 400, scale: 30 });
  assert.deepEqual(step({ x: 612, y: 392, scale: 30 }), first, 'a few steps: it stands still');
  const next = step({ x: 420, y: 470, scale: 30 });
  assert.ok(next.x < first.x - 100 && next.y > first.y + 30, 'far: it follows');
  // Smoothly.
  const one = c.update(1 / 60, { at: { x: 800, y: 470, scale: 30 }, area, boxes: [] });
  assert.ok(Math.abs(one.x - next.x) < 60, `${one.x - next.x} px in a frame`);
  const now = step({ x: 800, y: 470, scale: 30 });
  const card = of(now, now.w, now.h);
  const away = step({ x: 800, y: 470, scale: 30 }, [card]);
  assert.ok(!meets(of(away, away.w, away.h), card), 'clear of the new box');
  // The player not in sight (on the way to the next one): it is still there.
  assert.ok(step(null));
  // No room at all: gone, after a moment.
  assert.ok(c.update(1 / 60, { at: null, area, boxes: [area] }));
  assert.equal(step(null, [area]), null);
});

test('the line goes from beside the player to the nearest corner', () => {
  const win = { x: 300, y: 100, w: 160, h: 90 };
  const l = wire({ x: 200, y: 300 }, win, 10);
  assert.deepEqual([l.x2, l.y2], [300, 190], 'the lower left corner');
  near(Math.hypot(l.x1 - 200, l.y1 - 300), 10, 1e-6);
  assert.deepEqual([wire({ x: 600, y: 300 }, win, 10).x2, wire({ x: 600, y: 40 }, win, 10).y2], [460, 100]);
  assert.equal(wire({ x: 299, y: 191 }, win, 10), null, 'right at the corner');
});
