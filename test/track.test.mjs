import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPath, fit, pitShift, createMover, createTrack } from '../track.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ''} ${a} vs ${b}`);
const square = [[0, 0], [1, 0], [1, 1], [0, 1]];
const cum = (lap, n) => Array.from({ length: n }, (_, i) => lap * (i + 1));
const race = {
  laps: 10, track: square,
  drivers: {
    AAA: { color: '#a00', cum: cum(100, 10), stops: [] },
    BBB: { color: '#0b0', cum: cum(101, 10), stops: [{ lap: 3, to: 'HARD', age: 0 }] },
    CCC: { color: '#00c', cum: cum(102, 4), stops: [] },
  },
};
const car = (code, gap, more) => ({ code, gap, tyre: 'SOFT', age: 5, out: false, ...more });

test('positions follow the outline by length and wrap', () => {
  const at = buildPath(square);
  for (const [f, x, y] of [[0, 0, 0], [0.125, 0.5, 0], [0.5, 1, 1], [0.875, 0, 0.5], [7.125, 0.5, 0], [-0.125, 0, 0.5]]) {
    near(at(f).x, x, f); near(at(f).y, y, f);
  }
  const a = at(2.999999), b = at(3);
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-4, 'no jump over the line');
  near(Math.hypot(at(0.3).nx, at(0.3).ny), 1);
});

test('uneven and repeated points do not change the speed', () => {
  const at = buildPath([[0, 0], [0.1, 0], [0.1, 0], [1, 0], [1, 1], [0, 1], [0, 0]]);
  let prev = at(0);
  for (let i = 1; i <= 400; i++) {
    const p = at(i / 400);
    near(Math.hypot(p.x - prev.x, p.y - prev.y), 0.01);
    prev = p;
  }
});

test('fit keeps proportions, centres, and stays inside at any size', () => {
  const wide = [[0, 0], [1, 0], [1, 0.5], [0, 0.5]];
  assert.deepEqual(fit(wide, 220, 220, 10), [[10, 60], [210, 60], [210, 160], [10, 160]]);
  for (const [w, h] of [[320, 180], [90, 500], [20, 20], [0, 0]])
    for (const [x, y] of fit(wide, w, h, 10)) assert.ok(x >= 0 && x <= w && y >= 0 && y <= h, `${w}x${h}: ${x},${y}`);
});

test('gaps in seconds become distance, and new gaps ease in', () => {
  const move = createMover(race, 'AAA');
  let [a, b] = move(2, [car('AAA', 0), car('BBB', 10)]);
  near(a.pos, 2); near(b.pos, 1.9);
  const next = [car('AAA', 0), car('BBB', 20)];
  near(move(3, next)[1].pos, 2.9, 'no jump');
  near(move(3.5, next)[1].pos, 3.35);
  near(move(4, next)[1].pos, 3.8);
});

test('retired cars vanish and level cars line up on the grid', () => {
  const move = createMover(race, 'AAA');
  const grid = move(0, [car('AAA', 0), car('BBB', 0), car('CCC', 0)]).map(c => c.pos);
  assert.ok(grid[0] > grid[1] && grid[1] > grid[2]);
  assert.deepEqual(move(5, [car('AAA', 0), car('CCC', null, { out: true })]).map(c => c.code), ['AAA']);
});

test('stopping cars leave the track around the line only', () => {
  assert.equal(pitShift(3, 3), 1);
  assert.equal(pitShift(2.9, 3), 0);
  assert.equal(pitShift(3.1, 3), 0);
  const move = createMover(race, 'AAA');
  near(move(3, [car('AAA', 0), car('BBB', 1)])[1].pit, 1, 'rival, from the data');
  const fresh = [car('AAA', 0, { tyre: 'HARD', age: 0 }), car('BBB', 1)];
  near(move(4, fresh)[0].pit, 1, 'player, from the tyre change');
  near(move(4.5, fresh)[0].pit, 0);
  near(move(5, [car('AAA', 0, { tyre: 'HARD', age: 1 }), car('BBB', 1)])[0].pit, 0);
});

test('canvas: sharp after resize, a dot per running car, still under reduced motion', () => {
  const arcs = [], texts = [];
  let reduced = false;
  const ctx = new Proxy({}, { get: (_, k) => k === 'arc' ? (...a) => arcs.push(a) : k === 'fillText' ? (...a) => texts.push(a) : () => {}, set: () => true });
  const canvas = { clientWidth: 300, clientHeight: 200, getContext: () => ctx, setAttribute() {}, hasAttribute: () => false };
  globalThis.devicePixelRatio = 2;
  globalThis.Path2D = class { lineTo() {} closePath() {} };
  globalThis.document = {};
  globalThis.getComputedStyle = () => ({ color: '#222', getPropertyValue: () => '' });
  globalThis.matchMedia = q => ({ get matches() { return q.includes('motion') && reduced; }, addEventListener() {}, removeEventListener() {} });

  const track = createTrack(canvas, race, 'AAA');
  assert.deepEqual([canvas.width, canvas.height], [600, 400]);
  track.draw(1.25, [car('AAA', 0), car('BBB', 10), car('CCC', 0, { out: true })]);
  assert.equal(arcs.length, 2);
  assert.ok(arcs[1][2] > arcs[0][2] * 1.5, 'player last and bigger');
  assert.equal(texts[0][0], 'AAA');

  canvas.clientWidth = 150;
  track.resize();
  assert.equal(canvas.width, 300);
  assert.equal(arcs.length, 4, 'redrawn');
  assert.ok(arcs[3][0] <= 150);

  reduced = true;
  arcs.length = 0;
  for (const lap of [2, 2.4, 2.9, 3]) track.draw(lap, [car('AAA', 0), car('BBB', 10)]);
  assert.deepEqual(arcs[2], arcs[0]);
  assert.deepEqual(arcs[4], arcs[0]);
  track.destroy();
});
