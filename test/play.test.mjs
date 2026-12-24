import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bestPlan, simulate } from '../engine.js';
import { openPage } from './dom.mjs';

const load = id => JSON.parse(readFileSync(new URL(`../data/${id}.json`, import.meta.url), 'utf8'));
const races = load('races');
const wait = async (ready, what) => {
  for (let i = 0; i < 200; i++) { if (ready()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail(`waited too long for ${what}`);
};
const { page, $, net, press, tick, copied } = openPage();
const clean = where => assert.doesNotMatch(page.textContent, /undefined|NaN|null|Infinity|\[object/, where);

// Drives to the flag through the page, booking `plan` as a player would. Returns the safety car pauses.
async function drive(race, plan) {
  let pauses = 0, expected = null, seen = -1;
  await wait(() => !$('race').hidden, 'the race screen');
  press('4');
  for (let n = 0; $('result').hidden; n++) {
    assert.ok(n < 5000, 'the race never ends');
    const lap = +$('lap').textContent;
    if (lap !== seen) {
      seen = lap;
      clean(`lap ${lap}`);
      assert.equal($('rows').children.length, Object.keys(race.drivers).length);
      if (expected) assert.equal($('pos').textContent, expected, `lap ${lap}: rejoin place`);
      expected = null;
      const stop = plan.find(s => s.lap === lap);
      if (stop) {
        press(stop.to[0]);
        expected = $('rejoin').querySelector('b').textContent.split(' ')[0];
      }
    }
    if ($('play').textContent === 'Carry on') {
      pauses++;
      press('p');
      assert.equal($('play').textContent, 'Carry on', 'a press right after the automatic pause is ignored');
      tick(400);
      press('p');
    }
    tick();
  }
  await wait(() => $('debrief').querySelector('h1'), 'the debrief');
  clean('debrief');
  return pauses;
}

test('a failed load can be tried again', async () => {
  net.down = true;
  const log = console.error;
  console.error = () => {};
  await import('../app.js');
  await wait(() => !$('retry').hidden, 'the retry button');
  net.down = false;
  console.error = log;
  $('retry').click();
  await wait(() => !$('pick').hidden, 'the pick screen');
  assert.equal($('races').querySelectorAll('button').length, races.length);
  clean('pick screen');
});

// One plain race, one with a safety car, one with a driver who was lapped.
const lapped = races.flatMap(r => { const d = load(r.id).drivers; return r.drivers.filter(x => d[x.code].cum.length < r.laps).map(x => [r, x.code]); })[0];
const games = [
  [races.find(r => !r.neutral), 0], [races.find(r => r.neutral), 5], [races.at(-1), 9],
].map(([r, i]) => [r, r.drivers[i].code]).concat([lapped]);

for (const [entry, code] of games) {
  test(`${entry.id} ${code}: pick, race, debrief`, async () => {
    const race = load(entry.id), d = race.drivers[code], laps = d.base.length;
    const other = race.compounds.find(t => t !== d.tyre[0]);
    const plan = [{ lap: Math.round(laps / 3), to: other }, { lap: Math.round(laps * 2 / 3), to: race.compounds.at(-1) }];
    $('races').querySelectorAll('button').find(b => b.value === entry.id).click();
    const radio = $('drivers').querySelectorAll('input').find(i => i.value === code);
    radio.onchange();
    $('start').click();
    const pauses = await drive(race, plan);
    assert.equal(pauses, race.neutral.filter(l => l > 1 && l <= laps && laps - l >= 4 && !race.neutral.includes(l - 1)).length, 'one pause per safety car, none in the last laps');

    const mine = simulate(race, code, { start: d.tyre[0], stops: plan }), best = bestPlan(race, code);
    const stats = $('debrief').querySelectorAll('dd').map(n => n.textContent);
    assert.match($('debrief').querySelector('h1').textContent, new RegExp(`^You finished P${mine.place}, `));
    assert.equal(document.activeElement, $('debrief').querySelector('h1'));
    assert.equal(stats[2], `P${best.place}`);

    await $('debrief').querySelector('[data-do=copy]').click();
    assert.match(copied.at(-1), new RegExp(`${code}\\nP${mine.place}, `));
    await $('debrief').querySelector('[data-do=save]').click();
    assert.equal($('debrief').querySelector('[role=status]').textContent, 'Image saved.');

    // Again, never stopping: it must start clean and score nothing.
    $('debrief').querySelector('[data-do=again]').click();
    await wait(() => !$('race').hidden, 'the second race');
    assert.equal($('lap').textContent, '1');
    await drive(race, []);
    assert.equal($('debrief').querySelectorAll('dd')[0].textContent, '0/100');
    assert.match($('debrief').textContent, /does not count/);
    $('debrief').querySelector('[data-do=pick]').click();
    assert.equal($('pick').hidden, false);
  });
}

test('a second press keeps the stop, the stop is explained, and skipping reaches the flag', async () => {
  $('races').querySelectorAll('button')[0].click();
  $('start').click();
  await wait(() => !$('race').hidden, 'the race screen');
  const other = $('tyres').children.find(b => !b.disabled && b.value[0] !== $('bar').children[0].textContent);
  other.click();
  other.click();
  assert.equal($('cancel').disabled, false);
  assert.match($('rejoin').textContent, /booked.*stop costs about \d+ s/);
  while ($('lap').textContent === '1') tick();
  assert.match($('say').textContent, /^Lap 1: stopped for \w+s\. It cost \d+ s: P\d+ to P\d+\.$/);
  $('skip').click();
  await wait(() => $('debrief').querySelector('h1'), 'the debrief');
  $('debrief').querySelector('[data-do=pick]').click();
});

test('picking another race during a load does not start the old one', async () => {
  const [a, b] = $('races').querySelectorAll('button');
  a.click();
  $('start').click();
  b.click();
  await wait(() => !$('start').disabled, 'the load');
  assert.equal($('race').hidden, true);
  assert.match($('start').textContent, /^Start with /);
});

test('every race file matches the list, and every playable real race was legal', () => {
  for (const r of races) {
    const race = load(r.id);
    assert.deepEqual([race.name, race.laps, race.neutral.length], [r.name, r.laps, r.neutral], r.id);
    assert.deepEqual(r.drivers.map(d => d.code), Object.keys(race.drivers).filter(c => race.drivers[c].playable), r.id);
    for (const { code } of r.drivers) assert.ok(new Set([race.drivers[code].tyre[0], ...race.drivers[code].stops.map(s => s.to)]).size > 1, `${r.id} ${code}`);
  }
});
