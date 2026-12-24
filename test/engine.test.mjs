import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { bestPlan, callBox, createRun, finished, rejoinPlace, score, simulate, standings, step } from '../engine.js';

const LAPS = 20;
const NEUTRAL = [8, 9];
const wear = {
  MEDIUM: Array.from({ length: LAPS }, (_, n) => 0.3 * n),
  HARD: Array.from({ length: LAPS }, (_, n) => 0.5 + 0.1 * n),
};

// Builds a driver whose cum is right by construction.
function driver(grid, pace, stops, laps = LAPS, status = 'Finished') {
  const d = { name: `D${grid}`, grid, status, cum: [], base: [], tyre: [], age: [], stops };
  let tyre = 'MEDIUM', age = 0, t = 0;
  for (let lap = 1; lap <= laps; lap++) {
    const stop = stops.find((s) => s.lap === lap);
    d.base.push(pace); d.tyre.push(tyre); d.age.push(age);
    t += pace + wear[tyre][age] + (stop ? (NEUTRAL.includes(lap) ? 10 : 20) : 0);
    d.cum.push(t);
    age++;
    if (stop) { tyre = stop.to; age = stop.age; }
  }
  return d;
}

const hard = (lap, age = 0) => [{ lap, to: 'HARD', age }];
const fixture = () => ({
  laps: LAPS, pitLoss: 20, pitLossNeutral: 10, neutral: NEUTRAL, compounds: ['MEDIUM', 'HARD'], wear,
  drivers: {
    AAA: driver(2, 90, hard(12)),
    BBB: driver(1, 90.5, hard(8, 3)),       // a used set, under the safety car
    LAP: driver(3, 96, hard(10), LAPS - 1, 'Lapped'), // one lap down
    OUT: driver(4, 89, [], 5, 'Retired'),              // led, then retired
  },
});
const play = (race, code, calls = {}) => {
  const run = createRun(race, code);
  while (!finished(run)) {
    if (calls[run.lap + 1]) callBox(run, calls[run.lap + 1]);
    step(run);
  }
  return run;
};
const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);

test('real stops give the real race back', () => {
  const race = fixture();
  for (const [code, place] of [['BBB', 1], ['AAA', 2], ['LAP', 3], ['OUT', 4]]) {
    const d = race.drivers[code];
    const sim = simulate(race, code, d);
    d.cum.forEach((t, i) => near(sim.cum[i], t));
    assert.equal(sim.place, place, code);
  }
});

test('standings: grid, then laps, with retired and lapped cars told apart', () => {
  const race = fixture();
  const run = createRun(race, 'AAA');
  assert.deepEqual(standings(run, 0).map((r) => r.code), ['BBB', 'AAA', 'LAP', 'OUT']);
  while (run.lap < 4) step(run);
  assert.equal(standings(run)[0].code, 'OUT');
  while (run.lap < 6) step(run);
  const at6 = standings(run);
  assert.deepEqual(at6.map((r) => r.out), [false, false, false, true]);
  assert.equal(at6[3].gap, null);
  while (!finished(run)) { if (run.lap === 11) callBox(run, 'HARD'); step(run); }
  const end = standings(run);
  assert.deepEqual(end.map((r) => [r.code, r.out]), [['BBB', false], ['AAA', false], ['LAP', false], ['OUT', true]]);
  assert.ok(end[2].gap > 0);
  near(end[1].interval, end[1].cum - end[0].cum);
  assert.deepEqual(standings(run, 12).find((r) => r.player), { ...standings(run, 12).find((r) => r.player), tyre: 'HARD', age: 0 });
  assert.equal(standings(run, 11).find((r) => r.player).tyre, 'MEDIUM');
});

test('a player who falls a lap behind is placed behind cars a lap down', () => {
  const race = fixture();
  race.pitLoss = 100;
  const run = play(race, 'AAA', { 2: 'HARD', 4: 'MEDIUM', 6: 'HARD' });
  assert.equal(standings(run, LAPS).findIndex((r) => r.player) + 1, 3);
});

test('a disqualified car leaves the order at the flag', () => {
  const race = fixture();
  race.drivers.BBB.status = 'Disqualified';
  const run = play(race, 'AAA', { 12: 'HARD' });
  assert.equal(standings(run, LAPS - 1)[0].code, 'BBB');
  assert.deepEqual([standings(run)[0].code, standings(run).find((r) => r.code === 'BBB').out], ['AAA', true]);
});

test('a stop on a neutral lap costs less', () => {
  const run = createRun(fixture(), 'AAA');
  const events = [];
  while (!finished(run)) { if ([7, 8].includes(run.lap + 1)) callBox(run, 'HARD'); events.push(step(run)); }
  assert.deepEqual(events.slice(5, 9).map((e) => [e.loss, e.neutral]), [[0, false], [20, false], [10, true], [0, true]]);
});

test('first lap can stop, last lap cannot, and nothing happens after the flag', () => {
  const race = fixture();
  const first = createRun(race, 'AAA');
  callBox(first, 'HARD');
  assert.equal(step(first).boxed, 'HARD');
  assert.deepEqual([first.tyre, first.age, first.stops], ['HARD', 0, hard(1)]);
  for (const code of ['AAA', 'LAP']) {
    const run = createRun(race, code);
    while (run.lap < race.drivers[code].base.length - 1) step(run);
    assert.equal(callBox(run, 'HARD'), null);
    assert.equal(step(run).loss, 0);
    assert.equal(run.used.size, 1);
    assert.equal(step(run), null);
    assert.equal(rejoinPlace(run, 'HARD').place, standings(run).findIndex((r) => r.player) + 1);
  }
});

test('a cancelled stop and an unknown tyre change nothing', () => {
  const run = createRun(fixture(), 'AAA');
  callBox(run, 'HARD');
  callBox(run, null);
  assert.equal(step(run).boxed, null);
  callBox(run, 'WET');
  assert.equal(step(run).boxed, null);
  assert.deepEqual([run.stops, run.used.size, run.age], [[], 1, 2]);
});

test('rejoinPlace says what really happens and leaves the run alone', () => {
  const run = createRun(fixture(), 'AAA');
  while (run.lap < 7) step(run);
  const said = rejoinPlace(run, 'HARD');
  assert.deepEqual([run.lap, run.stops.length, run.box, run.cum.length], [7, 0, null, 7]);
  callBox(run, 'HARD');
  step(run);
  const rows = standings(run);
  const i = rows.findIndex((r) => r.player);
  assert.equal(said.place, i + 1);
  assert.equal(said.ahead, rows[i - 1]?.code ?? null);
  assert.equal(said.gapAhead, i ? rows[i].interval : null);
  assert.equal(said.behind, rows[i + 1].code);
  assert.equal(said.gapBehind, rows[i + 1].interval);
});

test('bestPlan matches a search of every one and two stop plan', () => {
  const race = fixture();
  race.pitLoss = 6;
  race.pitLossNeutral = 3;
  const best = bestPlan(race, 'AAA');
  let slow = Infinity;
  const tryPlan = (stops) => {
    const s = simulate(race, 'AAA', { stops });
    if (s.legal) slow = Math.min(slow, s.total);
  };
  // No stint in a plan is under five laps.
  for (const a of race.compounds) for (let i = 5; i <= LAPS - 5; i++) {
    tryPlan([{ lap: i, to: a }]);
    for (const b of race.compounds) for (let j = i + 5; j <= LAPS - 5; j++) tryPlan([{ lap: i, to: a }, { lap: j, to: b }]);
  }
  assert.ok(best.plan.stops.length < 3);
  near(best.total, slow);
  assert.ok(simulate(race, 'AAA', best.plan).legal);
});

test('nobody is overtaken in a safety car queue unless they stop', () => {
  const race = fixture();
  race.neutral = [8, 9, 10];
  race.drivers = { AAA: driver(2, 92, hard(3)), BBB: driver(1, 91, hard(15)) };
  // The real AAA stopped early and caught the queue on lap 9. The player has not stopped, so is closer already.
  const d = race.drivers.AAA;
  d.base[8] -= 20;
  d.cum = simulate(race, 'AAA', { stops: [] }).cum.map((t) => t + 1000); // out of the way while it is replayed
  d.cum = simulate(race, 'AAA', d).cum;
  const queue = race.drivers.BBB.cum;
  const { cum } = play(race, 'AAA');
  assert.ok(cum[7] > queue[7] && d.cum[8] > queue[8]);
  near(cum[8], queue[8] + 0.2);
  race.drivers.BBB.stops = hard(9);
  assert.ok(play(race, 'AAA').cum[8] < queue[8]);
});

test('only the real stop pays for the real trouble in the pits', () => {
  const race = fixture();
  const clean = simulate(race, 'AAA', { stops: hard(12) }).total;
  near(simulate(race, 'AAA', { stops: [{ ...hard(12)[0], extra: 7 }] }).total, clean + 7);
  near(play(race, 'AAA', { 12: 'HARD' }).cum.at(-1), clean);
});

test('one compound only: the best plan is empty and nothing scores', () => {
  const race = fixture();
  race.compounds = ['MEDIUM'];
  const best = bestPlan(race, 'AAA');
  assert.deepEqual(best.plan, { start: 'MEDIUM', stops: [] });
  const s = score(play(race, 'AAA'), best);
  assert.deepEqual([s.legal, s.points], [false, 0]);
});

test('points: 100 for the best plan, 50 for the real race, 0 for far worse or illegal', () => {
  const race = fixture();
  race.drivers.AAA = driver(2, 90, hard(18));
  const best = bestPlan(race, 'AAA');
  const calls = Object.fromEntries(best.plan.stops.map((s) => [s.lap, s.to]));
  assert.equal(score(play(race, 'AAA', calls), best).points, 100);
  const real = score(play(race, 'AAA', { 18: 'HARD' }), best);
  assert.equal(real.points, 50);
  assert.equal(real.place, real.realPlace);
  assert.equal(score(play(race, 'AAA', { 1: 'HARD', 2: 'MEDIUM', 3: 'HARD', 4: 'MEDIUM', 5: 'HARD' }), best).points, 0);
  assert.equal(score(play(race, 'AAA'), best).points, 0);
});

const dir = new URL('../data/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'races.json');
// Time penalties are added after the flag, so they are listed but do not fail the place check.
test('race files: real stops give the real times and place', { skip: !files.length && 'no data yet' }, (t) => {
  const wrong = [], halfway = [];
  for (const file of files) {
    const race = JSON.parse(readFileSync(new URL(file, dir)));
    const road = Object.entries(race.drivers).filter(([, d]) => d.playable)
      .sort(([, a], [, b]) => (a.status === 'Lapped') - (b.status === 'Lapped') || a.cum.at(-1) - b.cum.at(-1)).map(([c]) => c);
    for (const [code, d] of Object.entries(race.drivers)) {
      const sim = simulate(race, code, d);
      const off = Math.max(...d.cum.map((t, i) => Math.abs(t - sim.cum[i])));
      if (!(off <= 0.05)) wrong.push(`${file} ${code}: ${off.toFixed(3)} s out`);
      if (d.playable) {
        if (sim.place !== road.indexOf(code) + 1) wrong.push(`${file} ${code}: placed ${sim.place}, on the road ${road.indexOf(code) + 1}`);
        if (sim.place !== d.finish) t.diagnostic(`${file} ${code}: ${sim.place} on the road, ${d.finish} in the results`);
        const began = performance.now();
        const best = bestPlan(race, code);
        if (performance.now() - began > 300) wrong.push(`${file} ${code}: best plan took too long`);
        if (!(best.total > 0)) wrong.push(`${file} ${code}: no best plan`);
        // One stop at half distance for the softest other tyre must not be a recipe for every race.
        const run = play(race, code, { [Math.round(d.base.length / 2)]: race.compounds.find((c) => c !== d.tyre[0]) });
        halfway.push(score(run, best).points);
      }
    }
  }
  assert.deepEqual(wrong, []);
  const median = halfway.sort((a, b) => a - b)[halfway.length >> 1];
  t.diagnostic(`half-distance stop for the softest tyre: median ${median} points`);
  assert.ok(median <= 65, `half-distance stop scores ${median}`);
});
