import test from 'node:test';
import assert from 'node:assert/strict';
import { keyCalls, keyCallText, renderResult, shareText, stints } from '../result.js';
import { bestPlan } from '../engine.js';

const LAPS = 20;
const cum = Array.from({ length: LAPS }, (_, i) => 90 * (i + 1));
const driver = {
  name: '<b>Max</b>', team: 'T', color: '#123456', grid: 1, finish: 1, status: 'Finished', playable: true,
  cum, base: Array(LAPS).fill(90), tyre: Array(LAPS).fill('MEDIUM'), age: cum.map((_, i) => i),
  stops: [{ lap: 12, to: 'HARD', age: 0 }],
};
const race = {
  id: 'x', year: 2025, round: 1, name: 'Test & Co Grand Prix', laps: LAPS, pitLoss: 20, pitLossNeutral: 10,
  neutral: [10], compounds: ['MEDIUM', 'HARD'], track: [[0, 0], [1, 1]],
  wear: { MEDIUM: cum.map((_, i) => i * 0.1), HARD: cum.map((_, i) => 0.5 + i * 0.05) },
  drivers: { VER: driver },
};
// Fake engine: best is one stop on lap 10; each lap away costs 1 s, each extra stop 20 s.
const sim = (_, __, { start, stops }) => ({
  total: 1800 + stops.reduce((t, s) => t + Math.abs(s.lap - 10) + (s.to === 'HARD' ? 0 : 3), 0) + 20 * (stops.length - 1),
  legal: new Set([start, ...stops.map(s => s.to)]).size > 1,
});
const plan = (...stops) => ({ start: 'MEDIUM', stops: stops.map(([lap, to]) => ({ lap, to })) });
const best = { plan: plan([10, 'HARD']), total: 1800, place: 1 };

test('stints cover every lap', () => {
  assert.deepEqual(stints(plan([5, 'HARD'], [12, 'MEDIUM']), LAPS), [
    { tyre: 'MEDIUM', laps: 5 }, { tyre: 'HARD', laps: 7 }, { tyre: 'MEDIUM', laps: 8 }]);
});

test('a badly timed stop is named with its best lap, and the safety car', () => {
  const { lost } = keyCalls(race, 'VER', plan([4, 'HARD']), sim);
  assert.deepEqual([lost.kind, lost.value, lost.seconds], ['lap', 10, 6]);
  assert.match(keyCallText(race, 'VER', plan([4, 'HARD']), best, sim), /lap 4 cost you 6\.0 s.*was 10, when the safety car/);
});

test('a needless stop is the costly one', () => {
  const { lost } = keyCalls(race, 'VER', plan([10, 'HARD'], [15, 'HARD']), sim);
  assert.deepEqual([lost.kind, lost.stop.lap, lost.seconds], ['remove', 15, 25]);
});

test('beating the team on timing is credited, and an illegal swap is ignored', () => {
  const { won, lost } = keyCalls(race, 'VER', plan([10, 'HARD']), sim);
  assert.equal(lost, null);
  assert.deepEqual([won.kind, won.value, won.seconds], ['lap', 12, 2]);
});

test('a missing stop is named, and a gap no single change explains points to the best plan', () => {
  const two = (_, __, { stops }) => ({ total: stops.length > 1 ? 1810 : 1830, legal: true });
  assert.match(keyCallText(race, 'VER', plan([10, 'HARD']), best, two), /^One more stop, on lap 1 for mediums, would have saved you 20\.0 s\.$/);
  const flat = () => ({ total: 1845, legal: true });
  assert.match(keyCallText(race, 'VER', plan([10, 'HARD']), best, flat), /best plan was 45\.0 s quicker, stopping on lap 10 for hards/);
});

test('no stops', () => assert.match(keyCallText(race, 'VER', plan(), { ...best, total: 1700 }, sim), /never stopped.*1 time and/));

const run = {
  race, code: 'VER', lap: LAPS, tyre: 'HARD', age: 9, box: null, used: new Set(['MEDIUM', 'HARD']),
  stops: [{ lap: 10, to: 'HARD', age: 0 }], cum: cum.map(t => t - 1),
};

test('share text is short and gives away no laps', () => {
  const lines = shareText(race, run, best).split('\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[0], 'Box Call: 2025 Test & Co Grand Prix, VER');
  assert.match(lines[2], /^\d+\/100$/);
  assert.equal(lines[3], '🟨'.repeat(5) + '⬜'.repeat(5));
  assert.doesNotMatch(lines.join(), /lap/i);
});

test('the page escapes data and has no broken numbers', () => {
  const stub = { focus() {}, addEventListener() {} };
  const el = { clientWidth: 340, innerHTML: '', querySelector: () => stub };
  renderResult(el, race, run, best, {});
  assert.match(el.innerHTML, /&#60;b&#62;Max/);
  assert.doesNotMatch(el.innerHTML, /<b>Max|NaN|undefined|Infinity/);
});

test('with the real engine, the best plan has no better single change', () => {
  const { plan: top } = bestPlan(race, 'VER');
  assert.ok((keyCalls(race, 'VER', top).lost?.seconds ?? 0) < 0.001);
});
