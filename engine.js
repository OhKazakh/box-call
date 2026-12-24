// Race engine: pure functions over a race file, no DOM. build/export.py writes the race files.
// The others replay their real race and never react to the player.

const MAX_STOPS = 3;
const MIN_STINT = 5; // laps, in bestPlan only: nobody plans a shorter one
const QUEUE_GAP = 0.2;
const pitLoss = (race, lap) => (race.neutral.includes(lap) ? race.pitLossNeutral : race.pitLoss);
// Past the end of a wear table the last value holds.
const wearAt = (race, tyre, age) => race.wear[tyre][Math.min(age, race.wear[tyre].length - 1)];
// A car one lap down is flagged after fewer laps, so its own data sets its distance.
const distance = (run) => run.race.drivers[run.code].base.length;

// Anything else is a retirement or a disqualification.
const classified = (d) => /^(Finished|Lapped|\+)/.test(d.status);

// When the first car home (other than `except`) took the flag.
const flagTime = (race, except) => Math.min(...Object.entries(race.drivers)
  .filter(([code, d]) => code !== except && classified(d) && d.cum.length >= race.laps)
  .map(([, d]) => d.cum[race.laps - 1]));

export function createRun(race, code) {
  const d = race.drivers[code];
  return {
    race, code, lap: 0, tyre: d.tyre[0], age: d.age[0],
    stops: [], cum: [], used: new Set([d.tyre[0]]), box: null, boxAge: 0, boxExtra: 0,
  };
}

// Returns the booked compound, or null. No stop on the last lap: there is no lap left to use the tyre.
// extra: seconds a real stop lost beyond the typical one, so replaying it gives the real race back.
export function callBox(run, compound, age = 0, extra = 0) {
  const ok = compound && run.race.wear[compound] && run.lap < distance(run) - 1;
  run.box = ok ? compound : null;
  run.boxAge = ok ? age : 0;
  run.boxExtra = ok ? extra : 0;
  return run.box;
}

export const finished = (run) => run.lap >= distance(run);

// Nobody overtakes in a safety car queue: the earliest the player can end `lap`, given their time a lap earlier.
function queueLimit({ race, code }, lap, before) {
  if (!race.neutral.includes(lap) || !race.neutral.includes(lap - 1)) return 0;
  const real = race.drivers[code].cum;
  let limit = 0;
  for (const [other, d] of Object.entries(race.drivers)) {
    const [was, now] = [d.cum[lap - 2], d.cum[lap - 1]];
    // A car on the last lap before it retires may be crawling.
    if (other === code || !(was < before) || !now || (d.cum.length === lap && !classified(d))) continue;
    if (d.stops.some((s) => s.lap === lap || s.lap === lap - 1)) continue;
    const gap = real[lap - 1] - now;
    if (gap < 0 && real[lap - 2] > was) continue; // the real driver got past here too
    limit = Math.max(limit, now + (gap < 0 ? QUEUE_GAP : Math.min(gap, QUEUE_GAP)));
  }
  return limit;
}

// Event: {lap, time, cum, neutral, boxed: compound | null, loss}, or null after the flag.
export function step(run) {
  if (finished(run)) return null;
  const { race, box: boxed, boxAge, boxExtra } = run;
  const lap = run.lap + 1;
  const loss = boxed ? pitLoss(race, lap) + boxExtra : 0;
  const before = run.cum.at(-1) ?? 0;
  const free = before + race.drivers[run.code].base[lap - 1] + wearAt(race, run.tyre, run.age) + loss;
  const cum = Math.max(free, queueLimit(run, lap, before));
  const time = cum - before;
  run.cum.push(cum);
  run.lap = lap;
  run.age++;
  if (boxed) {
    run.tyre = boxed;
    run.age = boxAge;
    run.used.add(boxed);
    run.stops.push({ lap, to: boxed, age: boxAge });
    callBox(run, null);
  }
  return { lap, time, cum, neutral: race.neutral.includes(lap), boxed, loss };
}

// The player's tyre when leaving `lap`.
function playerTyre(run, lap) {
  const d = run.race.drivers[run.code];
  const stop = run.stops.findLast((s) => s.lap <= lap);
  return stop ? { tyre: stop.to, age: stop.age + lap - stop.lap } : { tyre: d.tyre[0], age: d.age[0] + lap };
}

// Order after `lap` laps (0 = the grid). Cars that are out go last, then most laps, then least time.
// tyre and age are what the car leaves that lap on. A car that is out has gap and interval null.
export function standings(run, lap = run.lap) {
  const { race } = run;
  const flag = flagTime(race);
  const rivalFlag = flagTime(race, run.code);

  const cars = Object.entries(race.drivers).map(([code, d]) => {
    const player = code === run.code;
    const times = player ? run.cum : d.cum;
    // A lapped car is flagged at its first crossing after the winner finishes.
    const flagged = times.findIndex((t) => t >= (player ? rivalFlag : flag));
    const done = Math.min(lap, flagged < 0 ? times.length : flagged + 1);
    const next = Math.min(done, d.tyre.length - 1);
    return {
      code, player, times, done, grid: d.grid || Infinity, cum: done ? times[done - 1] : 0,
      // From its last timed lap: the timing often shows one more lap than a retired car really drove.
      out: !player && !classified(d) && lap >= times.length,
      ...(player ? playerTyre(run, done) : { tyre: d.tyre[next], age: d.age[next] }),
    };
  }).sort((a, b) => a.out - b.out || b.done - a.done || a.cum - b.cum || (a.grid < b.grid ? -1 : a.grid > b.grid ? 1 : 0));

  // Measured where both cars have been, so a lapped car still gets a gap in seconds.
  const behind = (car, other) => (car.out ? null : car.done ? car.cum - other.times[car.done - 1] : 0);
  return cars.map((car, i) => ({
    code: car.code, cum: car.cum, gap: behind(car, cars[0]), interval: behind(car, cars[Math.max(i - 1, 0)]),
    tyre: car.tyre, age: car.age, out: car.out, player: car.player,
  }));
}

// Where the player would be at the end of this lap if they stopped on it.
export function rejoinPlace(run, compound) {
  const next = { ...run, stops: [...run.stops], cum: [...run.cum], used: new Set(run.used) };
  callBox(next, compound);
  step(next);
  const rows = standings(next);
  const i = rows.findIndex((r) => r.player);
  const ahead = rows[i - 1];
  const behind = rows[i + 1]?.out ? undefined : rows[i + 1];
  return {
    place: i + 1, ahead: ahead?.code ?? null, behind: behind?.code ?? null,
    gapAhead: ahead ? rows[i].interval : null, gapBehind: behind?.interval ?? null,
  };
}

const finalPlace = (run) => standings(run, run.race.laps).findIndex((r) => r.player) + 1;

// Starts on the driver's real tyre. A stop may carry `age` for a used set; without it the tyre is new.
export function simulate(race, code, plan) {
  const run = createRun(race, code);
  while (!finished(run)) {
    const stop = plan.stops.find((s) => s.lap === run.lap + 1);
    if (stop) callBox(run, stop.to, stop.age, stop.extra);
    step(run);
  }
  return { cum: run.cum, total: run.cum.at(-1), place: finalPlace(run), legal: run.used.size >= 2 };
}

// Quickest legal plan with one to three stops on new tyres. If none is legal, the no-stop run.
// Wear and stops add up, so the cheapest way home from each first stop is quick to find. The safety car queue
// does not add up, so those plans are then driven, and the quickest is improved one stop at a time.
// shortcut: a plan that needs two stops moved at once can be missed; search every plan if that ever matters.
export function bestPlan(race, code) {
  const d = race.drivers[code];
  const laps = d.base.length;
  const start = d.tyre[0];
  // sums[n] = time lost to wear over the first n laps of a stint
  const prefix = (tyre, age) => {
    const sums = [0];
    for (let n = 0; n < laps; n++) sums.push(sums[n] + wearAt(race, tyre, age + n));
    return sums;
  };
  const fresh = Object.fromEntries(race.compounds.map((c) => [c, prefix(c, 0)]));
  const memo = new Map();

  // Cheapest way home after stopping on lap `from`, with `left` more stops allowed.
  function home(from, left, legal) {
    const key = (from * MAX_STOPS + left) * 2 + legal;
    if (memo.has(key)) return memo.get(key);
    let best = { cost: Infinity, stops: [] };
    for (const to of race.compounds) {
      const ok = legal || to !== start;
      const consider = (cost, rest) => {
        if (cost < best.cost) best = { cost, stops: [{ lap: from, to }, ...rest] };
      };
      if (ok) consider(fresh[to][laps - from], []);
      for (let lap = from + MIN_STINT; left && lap <= laps - MIN_STINT; lap++) {
        const rest = home(lap, left - 1, ok);
        consider(fresh[to][lap - from] + pitLoss(race, lap) + rest.cost, rest.stops);
      }
    }
    memo.set(key, best);
    return best;
  }

  let best = null;
  const drive = (stops) => {
    const plan = { start, stops };
    const { total, place, legal } = simulate(race, code, plan);
    if (!best || (legal && total < best.total - 1e-6)) best = { plan, total, place };
  };
  for (let lap = MIN_STINT; lap <= laps - MIN_STINT; lap++) {
    for (let left = 0; left < MAX_STOPS; left++) {
      const { stops } = home(lap, left, false);
      if (stops.length) drive(stops);
    }
  }
  if (!best) drive([]);
  for (let was = null; race.neutral.length && was !== best;) {
    was = best;
    const { stops } = was.plan;
    stops.forEach((_, i) => {
      const from = (stops[i - 1]?.lap ?? 0) + MIN_STINT;
      const until = (stops[i + 1]?.lap ?? laps) - MIN_STINT;
      for (let lap = from; lap <= until; lap++) {
        for (const to of race.compounds) drive(stops.with(i, { lap, to }));
      }
    });
  }
  return best;
}

// realPlace is the order on the road, so it compares with `place`; stewards' penalties are not in it.
export function score(run, best) {
  const { race, code } = run;
  const real = race.drivers[code];
  const time = run.cum.at(-1) ?? 0;
  const realTime = real.cum.at(-1);
  const legal = run.used.size >= 2;
  // 100 at the best time, 50 at the real one, 0 at twice that loss.
  // The floor stops a near-perfect real race from making every second cost a fortune.
  const half = Math.max(realTime - best.total, race.pitLoss / 4);
  const points = legal && finished(run)
    ? Math.round(Math.max(0, Math.min(100, 100 - (50 * (time - best.total)) / half))) : 0;
  return {
    place: finalPlace(run), realPlace: finalPlace({ ...run, cum: real.cum, stops: real.stops }), bestPlace: best.place,
    time, realTime, bestTime: best.total, points, legal,
  };
}
