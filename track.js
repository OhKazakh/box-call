// Circuit map: the outline, the start line and one dot per car.

// Closed outline measured by length; at(laps) gives the point and the unit normal. Whole laps wrap.
export function buildPath(points) {
  const n = points.length, dist = [0];
  for (let i = 0; i < n; i++) {
    const [ax, ay] = points[i], [bx, by] = points[(i + 1) % n];
    dist.push(dist[i] + Math.hypot(bx - ax, by - ay));
  }
  return function at(laps) {
    const d = (laps - Math.floor(laps)) * dist[n];
    let lo = 0, hi = n;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (dist[mid] <= d) lo = mid; else hi = mid;
    }
    const [ax, ay] = points[lo], [bx, by] = points[(lo + 1) % n];
    const len = dist[lo + 1] - dist[lo] || 1, f = (d - dist[lo]) / len;
    return { x: ax + (bx - ax) * f, y: ay + (by - ay) * f, nx: (ay - by) / len, ny: (bx - ax) / len };
  };
}

// Largest centred fit that keeps the circuit's proportions.
export function fit(points, width, height, pad) {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  const w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  const s = Math.max(0, Math.min((width - 2 * pad) / (w || 1), (height - 2 * pad) / (h || 1)));
  const ox = (width - w * s) / 2, oy = (height - h * s) / 2;
  return points.map(([x, y]) => [ox + (x - x0) * s, oy + (y - y0) * s]);
}

// 0 on track, 1 fully in the pit lane, for a car stopping at the end of lap `box`.
export function pitShift(pos, box) {
  const d = pos - box;
  return Math.max(0, Math.min(1, (d + 0.05) / 0.02, (0.06 - d) / 0.02));
}

// Turns standings into positions in laps. New gaps are eased in over a lap so no car jumps.
export function createMover(race, player) {
  const lapTime = Math.min(...Object.values(race.drivers)
    .filter(d => d.cum.length === race.laps).map(d => d.cum.at(-1) / race.laps));
  const cars = new Map();
  return function move(lapFloat, standings, ease = true) {
    const shown = [];
    standings.forEach((s, i) => {
      if (s.out) return void cars.delete(s.code);
      const gap = s.gap || i * 0.2; // level on time before the start: line up in grid order
      let c = cars.get(s.code);
      if (!c) cars.set(s.code, c = { from: gap, to: gap, at: lapFloat, tyre: s.tyre, age: s.age, box: null });
      const eased = () => c.from + (c.to - c.from) * (ease ? Math.max(0, Math.min(1, lapFloat - c.at)) : 1);
      if (gap !== c.to) Object.assign(c, { from: eased(), to: gap, at: lapFloat });
      const pos = lapFloat - eased() / lapTime;
      if (s.tyre !== c.tyre || s.age < c.age) c.box = Math.ceil(pos - 0.05);
      c.tyre = s.tyre;
      c.age = s.age;
      // Rivals' stops are in the race data; the player's show up as a tyre change.
      const boxes = s.code === player ? [c.box ?? -1] : race.drivers[s.code].stops.map(p => p.lap);
      shown.push({ code: s.code, pos, pit: Math.max(0, ...boxes.map(b => pitShift(pos, b))) });
    });
    return shown;
  };
}

const PAD = 34; // room for the player's label and the pit offset
const media = query => globalThis.matchMedia?.(query);

export function createTrack(canvas, race, player) {
  const ctx = canvas.getContext('2d');
  const move = createMover(race, player);
  const still = media('(prefers-reduced-motion: reduce)'), dark = media('(prefers-color-scheme: dark)');
  let width, height, at, outline, last;

  canvas.setAttribute('role', 'img');
  if (!canvas.hasAttribute('aria-label')) canvas.setAttribute('aria-label', `Map of the circuit with the cars, ${player} marked`);

  function resize() {
    const dpr = globalThis.devicePixelRatio || 1;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const points = fit(race.track, width, height, PAD);
    at = buildPath(points);
    outline = new Path2D();
    for (const [x, y] of points) outline.lineTo(x, y);
    outline.closePath();
    if (last) draw(...last);
  }

  // standings are those after the last completed lap, Math.floor(lapFloat).
  function draw(lapFloat, standings) {
    last = [lapFloat, standings];
    const css = getComputedStyle(canvas);
    const ink = css.getPropertyValue('--ink').trim() || css.color;
    const paper = css.getPropertyValue('--bg').trim() || getComputedStyle(document.body).backgroundColor;
    const road = css.getPropertyValue('--track').trim();
    ctx.clearRect(0, 0, width, height);
    ctx.lineJoin = 'round';

    ctx.lineWidth = 7;
    ctx.strokeStyle = road || ink;
    ctx.globalAlpha = road ? 1 : 0.45;
    ctx.stroke(outline);
    ctx.globalAlpha = 1;

    const s = at(0);
    ctx.lineWidth = 3;
    ctx.strokeStyle = ink;
    ctx.beginPath();
    ctx.moveTo(s.x - s.nx * 9, s.y - s.ny * 9);
    ctx.lineTo(s.x + s.nx * 9, s.y + s.ny * 9);
    ctx.stroke();

    const cars = move(still?.matches ? Math.floor(lapFloat) : lapFloat, standings, !still?.matches);
    // Leader over the rest, player over everyone.
    cars.reverse().sort((a, b) => (a.code === player) - (b.code === player));
    for (const { code, pos, pit } of cars) {
      const mine = code === player, p = at(pos);
      const x = p.x + p.nx * pit * 15, y = p.y + p.ny * pit * 15;
      ctx.beginPath();
      ctx.arc(x, y, mine ? 10 : 6, 0, 2 * Math.PI);
      ctx.fillStyle = race.drivers[code].color;
      ctx.fill();
      ctx.lineWidth = mine ? 3 : 1.5;
      ctx.strokeStyle = ink; // many team colours vanish against the page without it
      ctx.stroke();
      if (!mine) continue;
      ctx.font = '700 14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = paper;
      ctx.strokeText(code, x, y - 16);
      ctx.fillStyle = ink;
      ctx.fillText(code, x, y - 16);
    }
  }

  const redraw = () => last && draw(...last);
  dark?.addEventListener('change', redraw);
  resize();
  return { draw, resize, destroy: () => dark?.removeEventListener('change', redraw) };
}
