import test from 'node:test';
import assert from 'node:assert/strict';
import { Director } from '../../web/js/director.js';
import { World, rayBox } from '../../web/js/world.js';
import { project } from '../../web/js/callout.js';

// A flat, empty field, but for what is asked for: boxes { kind, min, max } and
// trees [x, z, radius, bottom of the crown].
const world = (solids = [], trees = []) => new World({ half: 100, grid: 2, cell: 200, heights: [0, 0, 0, 0], solids, trees });
const box = (kind, x0, x1, y0, y1, z0, z1) => ({ kind, min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });

function seq(...v) {
  let i = 0;
  return () => v[i++ % v.length];
}

const P = (id, x, z, extra = {}) => ({ id, x, y: 0, z, yaw: 0, pitch: 0, sneak: false, ads: false, alive: true, ...extra });

/// Where on the camera's forward axis a point lies (m ahead, and the angle off it).
function seen(cam, p) {
  const f = { x: -Math.sin(cam.yaw) * Math.cos(cam.pitch), y: Math.sin(cam.pitch), z: -Math.cos(cam.yaw) * Math.cos(cam.pitch) };
  const d = { x: p.x - cam.x, y: p.y + 1.2 - cam.y, z: p.z - cam.z };
  const len = Math.hypot(d.x, d.y, d.z);
  const ahead = d.x * f.x + d.y * f.y + d.z * f.z;
  return { ahead, angle: Math.acos(Math.max(-1, Math.min(1, ahead / len))), dist: len };
}

function run(d, players, from, to, step = 1 / 60) {
  let r = null;
  for (let t = from; t < to; t += step) r = d.update(t, step, players);
  return r;
}

test('nobody to show: no camera', () => {
  const d = new Director(world());
  assert.equal(d.update(0, 1 / 60, []), null);
});

test('one player: a third-person view from diagonally above, looking at them', () => {
  const d = new Director(world(), seq(0.5));
  const a = P(1, 10, -20);
  const r = run(d, [a], 0, 3);
  assert.equal(r.subject, 1);
  const s = seen(r.cam, a);
  assert.ok(r.cam.y > 2, 'above the player');
  assert.ok(s.dist > 3 && s.dist < 25, `not first person (${s.dist} m away)`);
  assert.ok(s.angle < 0.45, 'the player is in the picture');
  assert.ok(r.cam.pitch < 0, 'looking down at them');
});

test('circling: the camera goes around the player', () => {
  const d = new Director(world(), seq(0.5));
  const a = P(1, 0, 0);
  d.shot = 'chase'; // so the shot picked first is the circling one
  const at = [];
  for (let t = 0; t < 6; t += 1 / 60) {
    const r = d.update(t, 1 / 60, [a]);
    if (r.shot === 'orbit') at.push(Math.atan2(r.cam.x, r.cam.z));
  }
  assert.ok(at.length > 60);
  const turned = Math.abs(at[at.length - 1] - at[0]);
  assert.ok(turned > 0.5, `went around (${turned} rad)`);
});

test('a duel shows the player near and the enemy in the distance', () => {
  const d = new Director(world(), seq(0));
  const a = P(1, 0, 0);
  const b = P(2, 0, -40);
  d.update(0, 1 / 60, [a, b]);
  d.note('hit', 1, 2);
  d.force(1);
  d.shot = 'orbit'; // so the next shot picked (first of the pool) is the duel
  const r = run(d, [a, b], 1 / 60, 5);
  assert.equal(r.shot, 'duel');
  assert.equal(r.subject, 1);
  assert.equal(r.rival, 2);
  const near = seen(r.cam, a);
  const far = seen(r.cam, b);
  assert.ok(near.ahead > 0 && far.ahead > 0, 'both in front of the camera');
  assert.ok(far.dist > near.dist * 3, 'the enemy is the far one');
  assert.ok(near.angle < 0.6 && far.angle < 0.3, 'both in the picture');
});

test('the action elsewhere takes the camera, flying there smoothly', () => {
  const d = new Director(world(), seq(0.5));
  const a = P(1, -60, 0);
  const b = P(2, 60, 0);
  const c = P(3, 60, 30);
  d.update(0, 1 / 60, [a]);
  d.subject = 1;
  let r = run(d, [a, b, c], 1 / 60, 4);
  assert.equal(r.subject, 1);
  for (let i = 0; i < 4; i++) d.note('hit', 2, 3);
  let prev = r.cam;
  let jump = 0;
  let turn = 0;
  for (let t = 4; t < 9; t += 1 / 60) {
    r = d.update(t, 1 / 60, [a, b, c]);
    jump = Math.max(jump, Math.hypot(r.cam.x - prev.x, r.cam.y - prev.y, r.cam.z - prev.z));
    let dy = Math.abs(r.cam.yaw - prev.yaw);
    if (dy > Math.PI) dy = Math.PI * 2 - dy;
    turn = Math.max(turn, dy);
    prev = r.cam;
  }
  assert.ok([2, 3].includes(r.subject), 'went to the fight');
  assert.ok(Math.abs(r.cam.x - 60) < 30, 'and arrived');
  assert.ok(jump < 2.5, `no jump cut (${jump} m in a frame)`);
  assert.ok(turn < 0.2, `no whip pan (${turn} rad in a frame)`);
});

test('the one followed falls: after a moment the camera goes to the killer', () => {
  const d = new Director(world(), seq(0.5));
  const a = P(1, 0, 0);
  const b = P(2, 20, 0);
  d.update(0, 1 / 60, [a]);
  run(d, [a, b], 1 / 60, 1);
  assert.equal(d.subject, 1);
  d.note('kill', 2, 1);
  let r = d.update(1.1, 1 / 60, [b]);
  assert.ok(r && r.subject == null, 'stays on the scene first');
  r = run(d, [b], 1.1, 4);
  assert.equal(r.subject, 2);
});

test('n / :follow: the camera is told whom to show', () => {
  const d = new Director(world(), seq(0.5));
  const a = P(1, 0, 0);
  const b = P(2, 50, 0);
  run(d, [a, b], 0, 1);
  const other = d.subject === 1 ? 2 : 1;
  d.force(other);
  const r = run(d, [a, b], 1, 1.1);
  assert.equal(r.subject, other);
});

test('another player has another enemy, at once', () => {
  // (1 and 2 stand by each other, 3 and 4 far from them.)
  const all = [P(1, 0, 0), P(2, 10, 0), P(3, 80, 80), P(4, 80, 90)];
  for (const still of [false, true]) {
    const d = new Director(world(), seq(0.5));
    d.force(1);
    assert.equal(run(d, all, 0, 1).rival, 2);
    d.still = still;
    for (const [id, enemy] of [[2, 1], [3, 4], [4, 3], [1, 2]]) {
      d.force(id);
      const r = d.update(1, 1 / 60, all);
      assert.deepEqual([r.subject, r.rival], [id, enemy]);
    }
  }
});

test(':follow, one to stay with: through a fall, and to where they come back', () => {
  const d = new Director(world(), seq(0.5));
  const a = P(1, 0, 0);
  const b = P(2, 20, 0);
  const c = P(3, -60, 60);
  d.keep(1);
  run(d, [a, b, c], 0, 1);
  assert.equal(d.subject, 1);
  // However hot it is elsewhere, and however long: always them.
  const shots = new Set();
  for (let t = 1; t < 60; t += 1 / 60) {
    if (Math.round(t * 60) % 30 === 0) d.note('hit', 2, 3);
    assert.equal(d.update(t, 1 / 60, [a, b, c]).subject, 1);
    shots.add(d.shot);
  }
  assert.ok(shots.size > 1, 'from different sides, though');
  // They fall: the camera waits there, whoever got them.
  d.note('kill', 2, 1);
  let r = run(d, [b, c], 60, 63);
  assert.equal(r.subject, null);
  assert.ok(Math.hypot(r.cam.x, r.cam.z) < 25, 'where they fell');
  // Back, far off: it flies there, and has them in sight on the way.
  const again = P(1, 80, -70);
  const from = { ...r.cam };
  r = d.update(63, 1 / 60, [again, b, c]);
  assert.ok(r.subject === 1 && r.flying);
  assert.ok(Math.hypot(r.cam.x - from.x, r.cam.z - from.z) < 3, 'no cut');
  r = run(d, [again, b, c], 63 + 1 / 60, 64.2);
  assert.ok(r.flying && seen(r.cam, again).angle < 0.6, `${seen(r.cam, again).angle}`);
  r = run(d, [again, b, c], 64.2, 69);
  assert.ok(!r.flying && seen(r.cam, again).dist < 25);
  // No longer: as before, to whoever got them.
  d.keep(null);
  d.note('kill', 3, 1);
  assert.equal(run(d, [b, c], 69, 72).subject, 3);
});

test('one to stay with where nobody comes back: the others until the next round', () => {
  const d = new Director(world(), seq(0.5));
  const [a, b] = [P(1, 0, 0), P(2, 20, 0)];
  d.keep(1, false);
  run(d, [a, b], 0, 1);
  d.note('kill', 2, 1);
  assert.equal(run(d, [b], 1, 4).subject, 2);
  assert.equal(run(d, [P(1, -40, 10), b], 4, 4.1).subject, 1);
});

test('a wall in the way: the camera goes where it sees the player', () => {
  const w = world([box('wall', 3, 3.3, 0, 5, -100, 100)]);
  const d = new Director(w, seq(0.5));
  const a = P(1, 0, 0);
  for (let t = 0; t < 30; t += 1 / 30) {
    const r = d.update(t, 1 / 30, [a]);
    if (!r.flying && t > 2) {
      const want = d.frame(a, null).pos;
      assert.ok(w.lineOfSight({ x: 0, y: 1.75, z: 0 }, want), `sees the player (t=${t.toFixed(1)}, ${r.shot})`);
    }
  }
});

/// How much of the picture (9 × 9 places of it) meets a box or the crown of a
/// tree nearer than `max` metres.
function filled(w, cam, aspect, max) {
  const v = Math.tan((cam.fov * Math.PI) / 360);
  let n = 0;
  for (let i = -4; i <= 4; i++) {
    for (let j = -4; j <= 4; j++) {
      const yaw = cam.yaw - Math.atan((i / 4.5) * v * aspect);
      const pitch = cam.pitch + Math.atan((j / 4.5) * v);
      const d = { x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) };
      const solid = w.solids.some((s) => rayBox(cam, d, s.min, s.max, max) !== null);
      let leaves = false;
      for (let k = 0; k < max && !leaves; k += 0.2) leaves = w.map.trees.some(([x, z, r, y]) => Math.hypot(cam.x + d.x * k - x, cam.z + d.z * k - z) < r * (1 - (cam.y + d.y * k - y) / 5) && cam.y + d.y * k > y && cam.y + d.y * k < y + 5);
      if (solid || leaves) n++;
    }
  }
  return n / 81;
}

test('someone in a house: the camera goes in rather than show its roof', () => {
  // Walls with a doorway, and a roof 3.4 m up.
  const house = [box('wall', -6, 6, 0, 3.4, -5.3, -5), box('wall', -6, 6, 0, 3.4, 5, 5.3), box('wall', -6.3, -6, 0, 3.4, -5, 5), box('wall', 6, 6.3, 0, 3.4, -5, -1), box('wall', 6, 6.3, 0, 3.4, 1, 5), box('roof', -6.5, 6.5, 3.4, 3.7, -5.5, 5.5)];
  const w = world(house);
  const a = P(1, 1, 0);
  for (const shot of ['orbit', 'chase', 'crane']) {
    const d = new Director(w, seq(0.5));
    d.update(0, 1 / 60, [a]);
    d.shot = shot;
    d.cutAt = Infinity;
    const r = run(d, [a], 1 / 60, 6, 1 / 60);
    assert.equal(r.shot, shot);
    assert.ok(r.cam.y < 3.4, `${shot}: under the roof (${r.cam.y})`);
    assert.ok(w.lineOfSight({ x: 1, y: 1.75, z: 0 }, r.cam), `${shot}: sees them`);
    assert.ok(seen(r.cam, a).angle < 0.6, `${shot}: in the picture`);
  }
});

test('nothing right in front of the camera fills the picture', () => {
  // (The player is seen past each of these from the first place there is:
  // that alone is not enough.)
  const near = [box('wall', -2.4, -1.6, 0, 5, 0.5, 6.5), box('wall', 1.6, 2.4, 0, 5, 0.5, 6.5)];
  const trees = [[-3, 3.4, 2.8, 1], [3, 3.4, 2.8, 1]];
  for (const w of [world(near), world([], trees)]) {
    const d = new Director(w, seq(0.5));
    const a = P(1, 0, 0);
    d.update(0, 1 / 60, [a]);
    d.shot = 'chase';
    d.cutAt = Infinity;
    const r = run(d, [a], 1 / 60, 6);
    const dist = Math.hypot(r.cam.x, r.cam.y - 1.2, r.cam.z);
    assert.ok(filled(w, r.cam, 16 / 9, dist * 0.7) < 0.2, `${filled(w, r.cam, 16 / 9, dist * 0.7)} of the picture`);
  }
});

test('the player stays in the picture, held upright too', () => {
  for (const aspect of [0.6, 16 / 9]) {
    for (const shot of ['orbit', 'chase', 'duel', 'crane']) {
      const d = new Director(world(), seq(0.5));
      const a = P(1, 0, 0);
      const b = P(2, 30, -32);
      const all = [a, b];
      d.update(0, 1 / 60, all, aspect);
      d.subject = 1;
      d.shot = shot;
      d.cutAt = Infinity;
      d.heat.set(1, 12);
      let r = null;
      for (let t = 1 / 60; t < 4; t += 1 / 60) r = d.update(t, 1 / 60, all, aspect);
      assert.equal(r.subject, 1);
      const v = (r.cam.fov * Math.PI) / 360;
      const { yaw, pitch } = { yaw: Math.atan2(r.cam.x - 0, r.cam.z - 0), pitch: Math.atan2(1.2 - r.cam.y, Math.hypot(r.cam.x, r.cam.z)) };
      const across = Math.abs(Math.atan2(Math.sin(yaw - r.cam.yaw), Math.cos(yaw - r.cam.yaw)));
      assert.ok(across < Math.atan(Math.tan(v) * aspect) * 0.75, `${shot} at ${aspect}: ${across} to the side`);
      assert.ok(Math.abs(pitch - r.cam.pitch) < v * 0.75, `${shot} at ${aspect}: ${pitch - r.cam.pitch} up or down`);
    }
  }
});

test('and in the part of it that nothing lies over', () => {
  // A phone: the boxes along the top, and the notices on the right.
  const free = { left: -1, right: 0.09, top: -0.24, bottom: 0.75 };
  for (const shot of ['orbit', 'chase', 'duel', 'crane']) {
    const d = new Director(world(), seq(0.5));
    const all = [P(1, 0, 0), P(2, 30, -32)];
    d.update(0, 1 / 60, all, 0.6, free);
    d.subject = 1;
    d.shot = shot;
    d.cutAt = Infinity;
    d.heat.set(1, 12);
    let r = null;
    for (let t = 1 / 60; t < 5; t += 1 / 60) r = d.update(t, 1 / 60, all, 0.6, free);
    assert.equal(r.subject, 1);
    // Their body: both sides, the head and the feet.
    const W = 430;
    const H = 717;
    for (const [side, y] of [[0.35, 1.1], [-0.35, 1.1], [0, 1.9], [0, 0]]) {
      const at = project(r.cam, { x: side * Math.cos(r.cam.yaw), y, z: -side * Math.sin(r.cam.yaw) }, W, H);
      const u = (at.x / W) * 2 - 1;
      const v = (at.y / H) * 2 - 1;
      assert.ok(u > free.left && u < free.right + 0.03 && v > free.top - 0.03 && v < free.bottom, `${shot}: ${u.toFixed(2)}, ${v.toFixed(2)}`);
    }
  }
});

test('a fight: both of them are in the picture, upright too, with nothing over them', () => {
  const screens = [
    [0.6, { left: -1, right: 0.09, top: 0.02, bottom: 0.75 }, { left: -1, right: 1, top: -0.24, bottom: 0.11 }],
    [16 / 9, { left: -1, right: 0.7, top: -0.68, bottom: 1 }, { left: -1, right: 1, top: -0.68, bottom: 0.33 }],
  ];
  for (const [aspect, free, beyond] of screens) {
    for (const [x, z] of [[0, -18], [40, 10], [-55, 60]]) {
      // (Someone nearer, who has no part in it.)
      const all = [P(1, 0, 0), P(2, x, z), P(3, 6, 9)];
      const d = new Director(world(), seq(0.99));
      for (let t = 0; t < 7; t += 1 / 60) {
        if (Math.round(t * 60) % 60 === 0) d.note('hit', 1, 2);
        d.heat.set(1, 12);
        const r = d.update(t, 1 / 60, all, aspect, free, beyond);
        if (t < 5) continue;
        assert.deepEqual([r.subject, r.rival], [1, 2]);
        const H = 700;
        const W = H * aspect;
        const on = (p, y) => {
          const at = project(r.cam, { x: p.x, y, z: p.z }, W, H);
          return [(at.x / W) * 2 - 1, (at.y / H) * 2 - 1];
        };
        const [u, v] = on(all[0], 1.2);
        assert.ok(u > free.left && u < free.right && v > free.top && v < free.bottom, `${aspect} ${r.shot}: the subject at ${u.toFixed(2)}, ${v.toFixed(2)}`);
        const [a, b] = on(all[1], 1.2);
        assert.ok(a > beyond.left && a < beyond.right && b > beyond.top - 0.03 && b < beyond.bottom + 0.03, `${aspect} ${r.shot} ${x},${z}: the enemy at ${a.toFixed(2)}, ${b.toFixed(2)}`);
      }
    }
  }
});

test('two at the very same place: the camera shows them all the same', () => {
  // (In a house, where it goes close to them.)
  const w = world([box('wall', -4, 4, 0, 3.4, -3.3, -3), box('wall', -4, 4, 0, 3.4, 3, 3.3), box('wall', -4.3, -4, 0, 3.4, -3, 3), box('wall', 4, 4.3, 0, 3.4, -3, 3), box('roof', -4.5, 4.5, 3.4, 3.7, -3.5, 3.5)]);
  for (const aspect of [0.6, 16 / 9]) {
    for (const off of [0, 0.01, 0.3]) {
      const d = new Director(w, seq(0.99));
      const all = [P(1, 1, 0), P(2, 1 + off, 0)];
      for (let t = 0; t < 14; t += 1 / 60) {
        if (Math.round(t * 60) % 30 === 0) d.note('hit', 1, 2);
        const { cam } = d.update(t, 1 / 60, all, aspect);
        assert.ok(Object.values(cam).every(Number.isFinite), `${d.shot} at ${t.toFixed(2)}: ${JSON.stringify(cam)}`);
      }
    }
  }
  // Even if a number should go wrong one day: it does not stay so.
  const d = new Director(world(), seq(0.5));
  const a = P(1, 0, 0);
  run(d, [a], 0, 1);
  d.pos.x = NaN;
  const { cam } = d.update(1, 1 / 60, [a]);
  assert.ok(Object.values(cam).every(Number.isFinite));
});

test('it stays with one enemy for a while, and turns no faster than one can follow', () => {
  const d = new Director(world(), seq(0.99));
  const all = [P(1, 0, 0), P(2, 30, 0), P(3, -30, 0)];
  let changes = 0;
  let last = null;
  let turn = 0;
  let yaw = null;
  for (let t = 0; t < 12; t += 1 / 60) {
    // Hit by the one and the other in turn, several times a second.
    if (Math.round(t * 60) % 10 === 0) d.note('hit', Math.round(t * 6) % 2 ? 2 : 3, 1);
    d.heat.set(1, 12);
    const r = d.update(t, 1 / 60, all);
    if (r.rival !== last) changes++;
    last = r.rival;
    if (yaw !== null) turn = Math.max(turn, Math.abs(Math.atan2(Math.sin(r.cam.yaw - yaw), Math.cos(r.cam.yaw - yaw))) * 60);
    yaw = r.cam.yaw;
  }
  assert.ok(changes <= 6, `${changes} changes in 12 s`);
  assert.ok(turn < 4.1, `${turn} radians/s`);
});

test('the way to the next one goes over the houses and trees between', () => {
  const w = world([box('wall', -20, 20, 0, 14, -8, 8)], [[-30, 0, 3, 9]]);
  const d = new Director(w, seq(0.5));
  const a = P(1, -50, 0);
  const b = P(2, 50, 0);
  run(d, [a, b], 0, 1);
  d.subject = 1;
  d.force(1);
  run(d, [a, b], 1, 6);
  d.force(2);
  let low = Infinity;
  for (let t = 6; t < 10; t += 1 / 60) {
    const { cam } = d.update(t, 1 / 60, [a, b]);
    if (Math.abs(cam.x) < 20 && Math.abs(cam.z) < 8) low = Math.min(low, cam.y - 14);
    if (Math.hypot(cam.x + 30, cam.z) < 2) low = Math.min(low, cam.y - 14);
  }
  assert.ok(low > 0.5 && low < 60, `${low} m over the roof`);
});

test('starting from the view on screen: pulled back from, not cut', () => {
  const d = new Director(world(), seq(0.5));
  const a = P(1, 0, 0);
  d.start({ x: 0, y: 1.6, z: 0, yaw: 0, pitch: 0, fov: 80 });
  d.force(1);
  const first = d.update(0, 1 / 60, [a]);
  assert.ok(Math.hypot(first.cam.x, first.cam.y - 1.6, first.cam.z) < 0.5, 'begins at the eyes');
  const r = run(d, [a], 1 / 60, 3);
  assert.ok(seen(r.cam, a).dist > 3, 'ends outside');
});

test('a replay went somewhere else: whom they are up against is in the picture at once', () => {
  const all = [P(1, 0, 0), P(2, 30, -20), P(3, -60, 70)];
  const d = new Director(world(), seq(0.1, 0.9, 0.4));
  run(d, all, 0, 3);
  const { subject } = d;
  d.still = true;
  d.jump();
  const r = run(d, all, 3, 3.5);
  assert.deepEqual([r.subject, r.shot, r.flying], [subject, 'duel', false]);
  const at = project(r.cam, { ...all.find((p) => p.id === r.rival), y: 1.2 }, 1600, 900);
  assert.ok(at.x > 0 && at.x < 1600 && at.y > 0 && at.y < 900, `${at.x}, ${at.y}`);
});

test('while nothing moves, the camera is at the next one in a moment, from high up too', () => {
  const all = [P(1, 0, 0), P(2, 30, -20), P(3, -60, 70)];
  const d = new Director(world(), seq(0.1, 0.9, 0.4));
  d.still = true;
  d.start({ x: 0, y: 120, z: 0, yaw: 0, pitch: -1.57, fov: 90 });
  // (Its clock stands too.)
  const wait = (secs) => {
    let r = null;
    for (let t = 0; t < secs; t += 1 / 60) r = d.update(5, 1 / 60, all);
    return r;
  };
  let r = wait(0.8);
  assert.ok(!r.flying && r.cam.y < 15, `${r.cam.y}`);
  for (const id of [2, 3, 1]) {
    d.force(id);
    r = wait(0.8);
    assert.deepEqual([r.subject, r.shot, r.flying], [id, 'duel', false]);
    assert.ok(seen(r.cam, all[id - 1]).dist < 12);
  }
});
