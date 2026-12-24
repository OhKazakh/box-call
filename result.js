import { score, simulate } from './engine.js';
import { fit } from './track.js';

const TYRES = {
  SOFT: { letter: 'S', name: 'softs', color: '#f0443a', square: '🟥' },
  MEDIUM: { letter: 'M', name: 'mediums', color: '#f2c230', square: '🟨' },
  HARD: { letter: 'H', name: 'hards', color: '#f4f4f1', square: '⬜' },
};
const tyre = t => TYRES[t] ?? {}; // keyCallText builds every sentence, even those with no tyre

const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const secs = s => `${Math.abs(s).toFixed(1)} s`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// negative diff = you were quicker
const versus = (diff, who) =>
  Math.abs(diff) < 0.05 ? `Level with ${who}` : `${secs(diff)} ${diff < 0 ? 'quicker' : 'slower'} than ${who}`;

const playerPlan = run => ({ start: run.race.drivers[run.code].tyre[0], stops: run.stops });
const teamPlan = (race, code) => ({ start: race.drivers[code].tyre[0], stops: race.drivers[code].stops });

export function stints(plan, laps) {
  const ends = [...plan.stops.map(s => s.lap), laps];
  return [plan.start, ...plan.stops.map(s => s.to)]
    .map((to, i) => ({ tyre: to, laps: ends[i] - (ends[i - 1] ?? 0) }))
    .filter(s => s.laps > 0);
}

// The one change to the stops (move, drop, re-tyre or add one) that would have saved the most, and the stop that gained the most.
export function keyCalls(race, code, plan, sim = simulate) {
  const { stops } = plan;
  const laps = race.drivers[code].cum.length;
  const total = sim(race, code, plan).total;
  let lost = null, won = null;
  stops.forEach((stop, i) => {
    const from = stops[i - 1]?.lap ?? 0, to = stops[i + 1]?.lap ?? laps;
    const teamLap = race.drivers[code].stops.map(s => s.lap)
      .filter(l => l > from && l < to && l !== stop.lap)
      .sort((a, b) => Math.abs(a - stop.lap) - Math.abs(b - stop.lap))[0];
    const consider = (kind, value, replacement) => {
      const r = sim(race, code, { ...plan, stops: [...stops.slice(0, i), ...replacement, ...stops.slice(i + 1)] });
      if (!r.legal) return;
      const saved = total - r.total;
      if (saved > (lost?.seconds ?? 0)) lost = { kind, value, stop, seconds: saved };
      if ((kind === 'remove' || value === teamLap) && -saved > (won?.seconds ?? 0))
        won = { kind, value, stop, seconds: -saved };
    };
    consider('remove', null, []);
    for (let lap = from + 1; lap < to; lap++) if (lap !== stop.lap) consider('lap', lap, [{ ...stop, lap }]);
    for (const c of race.compounds) if (c !== stop.to) consider('tyre', c, [{ ...stop, to: c }]);
  });
  // three stops is as many as the best plan may have
  if (stops.length < 3) for (let lap = 1; lap < laps; lap++) if (!stops.some(s => s.lap === lap)) for (const to of race.compounds) {
    const r = sim(race, code, { ...plan, stops: [...stops, { lap, to }].sort((a, b) => a.lap - b.lap) });
    if (r.legal && total - r.total > (lost?.seconds ?? 0)) lost = { kind: 'add', value: lap, stop: { lap, to }, seconds: total - r.total };
  }
  return { lost, won };
}

export function keyCallText(race, code, plan, best, sim = simulate) {
  const behind = sim(race, code, plan).total - best.total;
  if (!plan.stops.length) {
    return behind > 0 && best.plan.stops.length
      ? `You never stopped. The best plan stopped ${plural(best.plan.stops.length, 'time')} and was ${secs(behind)} quicker.`
      : 'You never stopped.';
  }
  const { lost, won } = keyCalls(race, code, plan, sim);
  const lines = [];
  if (lost?.seconds >= 1) {
    const { kind, value, stop, seconds } = lost;
    const slow = race.neutral.includes(value) ? ', when the safety car made stops cheaper' : '';
    lines.push([seconds, {
      remove: `Your lap ${stop.lap} stop for ${tyre(stop.to).name} cost you ${secs(seconds)}: staying out would have been quicker.`,
      lap: `Stopping on lap ${stop.lap} cost you ${secs(seconds)}: the best lap for that stop was ${value}${slow}.`,
      tyre: `Taking ${tyre(stop.to).name} on lap ${stop.lap} cost you ${secs(seconds)}: ${tyre(value).name} would have been quicker.`,
      add: `One more stop, on lap ${stop.lap} for ${tyre(stop.to).name}${slow}, would have saved you ${secs(seconds)}.`,
    }[kind]]);
  }
  if (won?.seconds >= 1) {
    const { kind, value, stop, seconds } = won;
    lines.push([seconds, kind === 'remove'
      ? `Your lap ${stop.lap} stop for ${tyre(stop.to).name} gained you ${secs(seconds)} over staying out.`
      : `Stopping on lap ${stop.lap} gained you ${secs(seconds)} over stopping on lap ${value}, as the team did.`]);
  }
  lines.sort((a, b) => b[0] - a[0]);
  if (behind >= 1 && (lost?.seconds ?? 0) < behind / 2)
    lines.push([0, `No single change makes up most of the gap. The best plan was ${secs(behind)} quicker, stopping on ${
      best.plan.stops.map(s => `lap ${s.lap} for ${tyre(s.to).name}`).join(' and ')}.`]);
  return lines.map(l => l[1]).join(' ') || 'No change to your stops would have saved you a second.';
}

const placeText = s => {
  const up = s.realPlace - s.place;
  return up ? `${plural(Math.abs(up), 'place')} ${up > 0 ? 'better' : 'worse'} than the real team` : 'same place as the real team';
};

// Leaves out stop laps and the best plan so a friend can still play the race.
export function shareText(race, run, best) {
  const s = score(run, best);
  const laps = run.cum.length;
  const squares = stints(playerPlan(run), laps)
    .map(st => tyre(st.tyre).square.repeat(Math.max(1, Math.round(st.laps / laps * 10)))).join('');
  return [
    `Box Call: ${race.year} ${race.name}, ${run.code}`,
    s.legal ? `P${s.place}, ${placeText(s)}` : 'Not a legal race: only one tyre type used',
    `${Math.round(s.points)}/100`,
    squares,
  ].join('\n');
}

function barHtml(label, plan, laps, raceLaps) {
  const segments = stints(plan, laps).map(s =>
    `<span style="width:${s.laps / raceLaps * 100}%;background:${tyre(s.tyre).color}">${esc(tyre(s.tyre).letter)}</span>`).join('');
  const words = plan.stops.map(s => `lap ${s.lap} for ${tyre(s.to).name}`).join(', ');
  return `<div class="bc-plan"><b>${esc(label)}</b>
    <div class="bc-bar" aria-hidden="true">${segments}</div>
    <small>Started on ${esc(tyre(plan.start).name)}. ${words ? `Stopped ${esc(words)}.` : 'No stops.'}</small></div>`;
}

function chartHtml(race, run, bestCum, width) {
  const team = race.drivers[run.code].cum;
  const gaps = cum => cum.slice(0, team.length).map((t, i) => team[i] - t); // up = ahead of the team
  const you = gaps(run.cum), top = gaps(bestCum);
  const lo = Math.min(-1, ...you, ...top), hi = Math.max(1, ...you, ...top);
  const W = width, H = 220, L = 44, R = 8, T = 8, B = 24;
  const x = lap => L + (lap - 1) / Math.max(1, race.laps - 1) * (W - L - R);
  const y = g => T + (hi - g) / (hi - lo) * (H - T - B);
  const line = g => g.map((v, i) => `${x(i + 1).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find(s => (hi - lo) / s <= 6) ?? 1000;
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  const lapWidth = (W - L - R) / Math.max(1, race.laps - 1);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gap to the real team, lap by lap. You finished ${
    esc(versus(-you.at(-1), 'the team').toLowerCase())}.">
    ${race.neutral.map(l => `<rect x="${x(l) - lapWidth / 2}" y="${T}" width="${lapWidth}" height="${H - T - B}" fill="currentColor" opacity=".12"/>`).join('')}
    ${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="currentColor" opacity="${v ? 0.15 : 0.7}"/>
      <text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v > 0 ? '+' : ''}${v}</text>`).join('')}
    <text x="${L}" y="${H - 6}">Lap 1</text><text x="${W - R}" y="${H - 6}" text-anchor="end">Lap ${race.laps}</text>
    <polyline points="${line(top)}" fill="none" stroke="#2fa36b" style="stroke:light-dark(#1b7a4c,#2fa36b)" stroke-width="2" stroke-dasharray="6 4"/>
    <polyline points="${line(you)}" fill="none" stroke="currentColor" stroke-width="3"/>
  </svg>`;
}

const CSS = `
.bc-result{display:grid;gap:1.25rem}.bc-result h1,.bc-result h2,.bc-result p{margin:0}.bc-result p{max-width:40rem}
.bc-stats{display:flex;align-items:end;flex-wrap:wrap;gap:.75rem 2rem;margin:0}.bc-stats dt{font-size:.85rem;opacity:.75}
.bc-stats dd{margin:0;font:700 1.5rem/1 var(--head)}.bc-stats .bc-score dd{font-size:4rem}
.bc-plan{margin-top:.75rem}.bc-plan small{opacity:.8}
.bc-bar{display:flex;height:1.75rem;margin:.25rem 0;background:rgba(128,128,128,.25);outline:1px solid rgba(128,128,128,.6)}
.bc-bar span{box-sizing:border-box;border-right:2px solid #111;color:#111;font-weight:700;line-height:1.75rem;text-align:center;overflow:hidden}
.bc-bar span:last-child{border:0}
.bc-result svg{display:block;width:100%;height:auto;margin:.5rem 0}.bc-result svg text{font-size:12px;fill:currentColor}
.bc-actions{display:flex;flex-wrap:wrap;gap:.5rem}.bc-actions button{min-height:44px}
.bc-result textarea{width:100%;box-sizing:border-box}`;

export function renderResult(element, race, run, best, { onAgain, onPick }) {
  const s = score(run, best);
  const d = race.drivers[run.code];
  const plan = playerPlan(run);
  const bestCum = simulate(race, run.code, best.plan).cum;
  const width = Math.min(900, Math.max(300, element.clientWidth || 640));
  element.innerHTML = `<style>${CSS}</style><section class="bc-result">
    <div><p>${esc(race.year)} ${esc(race.name)}, ${esc(d.name)}</p>
      <h1 tabindex="-1">You finished P${s.place}, ${placeText(s)}</h1>
      ${s.legal ? '' : '<p><strong>This does not count: a dry race needs at least two different tyre types.</strong></p>'}
      ${d.finish && s.realPlace !== d.finish ? `<p>The official result was P${esc(d.finish)}. Places here are the order on the road.</p>` : ''}</div>
    <dl class="bc-stats">
      <div class="bc-score"><dt>Score</dt><dd>${Math.round(s.points)}/100</dd></div>
      <div><dt>Real team</dt><dd>P${s.realPlace}</dd></div>
      <div><dt>Best plan</dt><dd>P${s.bestPlace}</dd></div>
    </dl>
    <p>50 is what the real team did, 100 is the best plan.${s.bestPlace >= s.realPlace ? ' No plan gained a place here, so the score is about time.' : ''}</p>
    <p>${versus(s.time - s.realTime, 'the real team')}. ${versus(s.time - s.bestTime, 'the best plan')}.</p>
    <div class="bc-actions">
      <button type="button" data-do="again">Play again</button>
      <button type="button" data-do="pick">Pick another race</button>
      <button type="button" data-do="copy">Copy result</button>
      <button type="button" data-do="save">Save image</button></div>
    <p role="status"></p>
    <div><h2>The call that mattered</h2><p>${esc(keyCallText(race, run.code, plan, best))}</p></div>
    <div><h2>Tyres</h2>
      ${barHtml('You', plan, run.cum.length, race.laps)}
      ${barHtml('Real team', teamPlan(race, run.code), d.cum.length, race.laps)}
      ${barHtml('Best plan', best.plan, bestCum.length, race.laps)}</div>
    <div><h2>Gap to the real team, in seconds</h2>
      ${chartHtml(race, run, bestCum, width)}
      <small>Thick line: you. Dashed green: the best plan. Zero: the real team. Higher is ahead.${
        race.neutral.length ? ' Shaded: safety car or virtual safety car.' : ''}</small></div>
    <small>Times come from a tyre model, and the other cars never react to you. Unofficial fan project.</small>
  </section>`;

  const status = element.querySelector('[role=status]');
  const on = (name, fn) => element.querySelector(`[data-do=${name}]`).addEventListener('click', fn);
  on('again', () => onAgain());
  on('pick', () => onPick());
  on('copy', async () => {
    const text = shareText(race, run, best);
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = 'Copied.';
    } catch { // clipboard blocked: let them copy by hand
      status.innerHTML = `Copy this:<textarea rows="4" readonly aria-label="Your result">${esc(text)}</textarea>`;
      status.querySelector('textarea').select();
    }
  });
  on('save', async () => {
    try {
      const url = URL.createObjectURL(await shareImage(race, run, best));
      const a = document.createElement('a');
      a.href = url;
      a.download = `box-call-${race.id}-${run.code}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      status.textContent = 'Image saved.';
    } catch {
      status.textContent = 'The image could not be made.';
    }
  });
}

// Like the text, the image leaves out the best plan and the team's stops.
export async function shareImage(race, run, best) {
  const s = score(run, best);
  const d = race.drivers[run.code];
  const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 630 });
  const c = canvas.getContext('2d');
  const font = getComputedStyle(document.documentElement).getPropertyValue('--head').trim() || 'sans-serif';
  const text = (value, x, y, size, color = '#ffffff', weight = 400, max = 1080) => {
    c.font = `${weight} ${size}px ${font}`;
    c.fillStyle = color;
    c.fillText(value, x, y, max);
  };
  c.fillStyle = '#14191b';
  c.fillRect(0, 0, 1200, 630);
  text('Box Call', 60, 80, 30, '#b8c0cc', 700);
  text(`${race.year} ${race.name}, ${d.name}`, 60, 130, 38);
  text(`P${s.place}`, 60, 330, 200, '#ffffff', 700, 560);
  text(`${Math.round(s.points)}/100, ${s.legal ? placeText(s) : 'only one tyre type used, so it does not count'}`, 60, 385, 34, '#ffffff', 400, 580);
  const road = new Path2D();
  for (const [x, y] of fit(race.track, 480, 260, 10)) road.lineTo(x + 660, y + 150);
  road.closePath();
  Object.assign(c, { strokeStyle: '#ffffff', lineWidth: 8, lineJoin: 'round' });
  c.stroke(road);
  text('Your tyres', 60, 440, 26, '#b8c0cc');
  let x = 60;
  for (const st of stints(playerPlan(run), run.cum.length)) {
    const w = st.laps / race.laps * 1080;
    c.fillStyle = tyre(st.tyre).color;
    c.fillRect(x, 455, Math.max(1, w - 3), 60);
    c.textAlign = 'center';
    text(tyre(st.tyre).letter, x + w / 2, 497, 34, '#111111', 700, Math.max(1, w - 4));
    c.textAlign = 'left';
    x += w;
  }
  text(`${versus(s.time - s.realTime, 'the real team')}. ${versus(s.time - s.bestTime, 'the best plan')}.`, 60, 562, 28);
  text('Unofficial fan project', 60, 602, 20, '#b8c0cc');
  return new Promise((resolve, reject) =>
    canvas.toBlob(b => b ? resolve(b) : reject(new Error('No image')), 'image/png'));
}
