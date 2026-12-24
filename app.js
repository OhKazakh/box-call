import { createRun, callBox, step, standings, rejoinPlace, finished, bestPlan } from './engine.js'
import { createTrack } from './track.js'
import { renderResult } from './result.js'

const $ = id => document.getElementById(id)
const RACE_MS = 90000
const NAMES = { SOFT: 'Soft', MEDIUM: 'Medium', HARD: 'Hard' }
const still = matchMedia('(prefers-reduced-motion: reduce)')

let races, today, picked, code          // the pick screen
let race, run, track, log               // the race being run; log = tyre used on each lap
let playing = false, frac = 0, last = 0, speed = 1
let pausedAt = -1e9, warned             // time of the last automatic pause; stint already warned about

function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...kids)
  return node
}
const surname = c => { const n = race.drivers[c]?.name ?? c; return n.slice(n.indexOf(' ') + 1) }
const disc = t => el('span', { className: `disc ${t}`, textContent: t[0], ariaHidden: 'true' })
const sec = s => s.toFixed(1)
const signed = s => (s < 0 ? '−' : '+') + sec(Math.abs(s))
const isNeutral = lap => race.neutral.includes(lap)

function show(id) {
  for (const s of ['pick', 'race', 'result']) $(s).hidden = s !== id
  $('leave').hidden = id !== 'race'
  $('status').textContent = ''
  $('retry').hidden = true
  scrollTo(0, 0)
}

function fail(text, again) {
  $('status').textContent = text
  $('retry').hidden = false
  $('retry').onclick = () => { $('retry').hidden = true; again() }
  $('retry').focus()
}

async function getJSON(path) {
  const r = await fetch(path)
  if (!r.ok) throw new Error(`${path}: ${r.status}`)
  return r.json()
}
const files = new Map()
function getRace(id) {
  if (!files.has(id)) {
    const p = getJSON(`data/${id}.json`)
    p.catch(() => files.delete(id))     // so Try again really tries again
    files.set(id, p)
  }
  return files.get(id)
}

// ---- pick a race and a driver

async function boot() {
  $('status').textContent = 'Loading the races…'
  try {
    races = await getJSON('data/races.json')
    if (!races.length) throw new Error('no races')
  } catch (e) {
    console.error(e)
    return fail('The race list did not load. Check your connection.', boot)
  }
  const now = new Date()
  const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 864e5)
  today = races[day % races.length]
  const years = races.reduce((o, r) => ((o[r.year] ??= []).push(r), o), {})
  $('races').replaceChildren(...Object.keys(years).sort((a, b) => b - a).map(y =>
    el('div', { className: 'year' }, el('h3', { textContent: y }), el('ul', {}, ...years[y].map(r =>
      el('li', {}, Object.assign(el('button', { textContent: r.name, onclick: () => { choose(r); $('pick-name').focus() } }), { value: r.id })))))))
  show('pick')
  choose(today)
}

const playable = r => r.drivers.toSorted((a, b) => a.grid - b.grid)
const from = d => `starts P${d.grid}`

function choose(r) {
  picked = r
  $('status').textContent = ''          // an old load error is not about this race
  $('retry').hidden = true
  $('pick-tag').textContent = r === today ? "Today's race" : 'Your race'
  $('pick-name').textContent = `${r.name} ${r.year}`
  for (const b of $('races').querySelectorAll('button')) b.setAttribute('aria-pressed', b.value === String(r.id))
  const list = playable(r)
  // midfield starters have the most to gain from a good call
  const mid = list.filter(d => d.grid >= 4 && d.grid <= 12)
  code = (mid.length ? mid : list)[r.laps % (mid.length || list.length)].code
  $('drivers').replaceChildren(...list.map(d => {
    const input = el('input', { type: 'radio', name: 'driver', value: d.code, checked: d.code === code, onchange: () => { code = d.code; label() } })
    const row = el('label', {}, input, el('span', { className: 'who' }, el('b', { textContent: d.name }), el('small', { textContent: `${d.team}, ${from(d)}` })))
    row.style.setProperty('--team', d.color)
    return row
  }))
  label()
  preview(r)
}

function label() {
  const d = picked.drivers.find(x => x.code === code)
  $('pick-facts').textContent = `${picked.laps} laps with ${d.name}, who ${from(d)}.`
  if (!$('start').disabled) $('start').textContent = `Start with ${d.name}`
}

async function preview(r) {
  const svg = $('outline')
  svg.style.visibility = 'hidden'
  svg.setAttribute('aria-label', `Outline of the ${r.name} circuit`)
  try {
    const { track } = await getRace(r.id)
    if (picked !== r) return
    const xs = track.map(p => p[0]), ys = track.map(p => p[1])
    const x = Math.min(...xs), y = Math.min(...ys)
    svg.setAttribute('viewBox', `${x - .03} ${y - .03} ${Math.max(...xs) - x + .06} ${Math.max(...ys) - y + .06}`)
    svg.firstElementChild.setAttribute('points', track.join(' '))
    svg.style.visibility = ''
  } catch (e) { console.error(e) }      // only decoration here; Start reports the failure
}

// ---- the race

async function start() {
  const want = picked, driver = code
  const changed = () => picked !== want || code !== driver
  $('start').disabled = true
  $('start').textContent = 'Loading the race…'
  try {
    const loaded = await getRace(want.id)
    if (changed()) return               // they picked something else meanwhile
    race = loaded
    run = createRun(race, driver)
  } catch (e) {
    console.error(e)
    if (changed()) return
    return fail('That race did not load. Check your connection.', start)
  } finally {
    $('start').disabled = false
    label()
  }
  log = []
  frac = 0
  warned = -1
  say('')
  tell('')
  show('race')
  $('race-name').textContent = `${race.name} ${race.year}`
  $('laps').textContent = `/${race.laps}`
  $('who').textContent = surname(run.code)
  $('alert').replaceChildren()
  $('map').setAttribute('aria-label', `Map of the circuit with every car. The live order table has the same information.`)
  $('bar').replaceChildren(...Array.from({ length: race.laps }, () => el('i')))
  $('tyres').replaceChildren(...Object.keys(NAMES).map(t => {
    return el('button', { value: t, onclick: () => box(t) },
      disc(t), el('span', {}, NAMES[t], el('small', { textContent: tyreNote(t) })))
  }))
  track?.destroy()
  track = createTrack($('map'), race, run.code)
  track.resize()
  render()
  $('race-name').focus()
  setPlaying(true)
}

// Taken from this race's wear, since the tyres are not always in the usual order.
function tyreNote(t) {
  if (!race.compounds.includes(t)) return 'Not available in this race'
  const fresh = c => race.wear[c][0]
  const fade = c => race.wear[c][Math.min(20, race.wear[c].length - 1)] - fresh(c)
  const most = (f, sign) => race.compounds.every(c => c === t || (f(t) - f(c)) * sign > .02)
  const words = [most(fresh, -1) ? 'fastest' : most(fresh, 1) && 'slowest', most(fade, 1) ? 'wears quickest' : most(fade, -1) && 'lasts longest']
    .filter(Boolean).join(', ') || 'in between'
  return words[0].toUpperCase() + words.slice(1)
}

// A press meant as Pause must not undo an automatic pause that just beat it.
function toggle() {
  if (performance.now() - pausedAt >= 400) setPlaying(!playing)
}

function setPlaying(on) {
  playing = on
  $('play').textContent = on ? 'Pause' : 'Carry on'
  if (on) {
    $('alert').replaceChildren()
    last = performance.now()
    requestAnimationFrame(frame)
  }
}

function frame(now) {
  if (!playing) return
  // a hidden tab stops frames; the cap keeps it from skipping laps on return
  frac += Math.min(now - last, 100) * speed * race.laps / RACE_MS
  last = now
  if (frac >= 1) {
    frac -= 1
    endLap()
    if (!playing) return
  }
  if (!still.matches) draw()
  requestAnimationFrame(frame)
}

const draw = () => track.draw(run.lap + frac, standings(run, run.lap))

function endLap() {
  const order = () => standings(run, run.lap).map(r => r.code)
  const before = order(), was = before.indexOf(run.code) + 1
  log.push(run.tyre)
  const { boxed, loss } = step(run)
  if (finished(run)) return debrief()
  const place = render(), after = order()
  // rivals just passed because they stopped; a stop can show in the times a lap late
  const passed = before.slice(0, was - 1).filter(c => after.indexOf(c) >= place && race.drivers[c].stops.some(s => s.lap >= run.lap - 1 && s.lap <= run.lap))
  if (boxed) say(`Lap ${run.lap}: stopped for ${NAMES[boxed].toLowerCase()}s. It cost ${Math.round(loss)} s: P${was} to P${place}.`)
  else if (wornBy() >= 1 && warned !== run.stops.length && wornBy() * lapsLeft() > race.pitLoss) {
    warned = run.stops.length
    say(`Lap ${run.lap}: your tyres are going off. Stop soon?`)
  } else if (run.stops.length && place < was && passed.length) say(`Lap ${run.lap}: up to P${place}. ${passed.map(surname).join(', ')} stopped.`)
  else if (run.lap % 10 === 0) tell(`Lap ${run.lap} of ${race.laps}. You are P${place}.`)
  // in the last few laps there is nothing left to decide
  if (isNeutral(run.lap + 1) && !isNeutral(run.lap) && lapsLeft() >= 5) {
    frac = 0
    setPlaying(false)
    pausedAt = performance.now()
    draw()
    $('alert').replaceChildren(el('strong', { textContent: 'Safety car. The race is paused.' }),
      ` A stop now costs about ${Math.round(race.pitLossNeutral)} seconds, not ${Math.round(race.pitLoss)}. Pick a tyre or stay out, then carry on.`)
  }
}

// a car one lap down is flagged a lap early
const lapsLeft = () => race.drivers[run.code].base.length - run.lap
const lastLap = () => lapsLeft() <= 1
// seconds a lap lost against a new tyre of the same type
function wornBy() {
  const wear = race.wear[run.tyre]
  return wear[Math.min(run.age, wear.length - 1)] - wear[0]
}
const say = text => { $('say').textContent = text }      // on screen and spoken
const tell = text => { $('tell').textContent = text }    // spoken only: the screen already shows it

function box(t) {
  if (!run || $('race').hidden || (t && !race.compounds.includes(t))) return
  callBox(run, t)
  render()
  tell(run.box || lastLap() ? $('rejoin').textContent : 'No stop booked.')
}

function render() {
  const rows = standings(run, run.lap)
  const lap = Math.min(run.lap + 1, race.laps)
  const me = rows.find(r => r.player), place = rows.indexOf(me) + 1
  $('lap').textContent = lap
  $('pos').textContent = `P${place}`
  $('flag').hidden = !isNeutral(lap)

  ;[...$('bar').children].forEach((c, i) => {
    c.className = i < log.length ? log[i] : i === lap - 1 ? `now ${run.tyre}` : ''
    if (i < lap && isNeutral(i + 1)) c.classList.add('slow')
    if (i === lap - 1 && run.box) c.classList.add('box')
    c.textContent = i === 0 ? log[0]?.[0] ?? run.tyre[0] : run.stops.find(s => s.lap === i)?.to[0] ?? ''
  })
  const first = race.drivers[run.code].tyre[0]
  $('stints').textContent = [`Started on ${NAMES[first].toLowerCase()}s.`, ...run.stops.map(s => `Stopped on lap ${s.lap} for ${NAMES[s.to].toLowerCase()}s.`)].join(' ')

  const lost = wornBy()
  $('mine').replaceChildren(disc(run.tyre), el('span', {}, el('b', { textContent: `${NAMES[run.tyre]}, ${run.age ? `${run.age} ${run.age === 1 ? 'lap' : 'laps'} old` : 'new'}` }),
    el('small', { textContent: lost >= .05 ? `${sec(lost)} s a lap slower than a new one` : 'No time lost to wear yet' })))

  const out = rejoinPlace(run, run.box ?? race.compounds.find(t => t !== run.tyre) ?? run.tyre)
  const around = out.ahead ? `behind ${surname(out.ahead)}` : 'in the lead'
  if (lastLap()) $('rejoin').textContent = 'Last lap. It is too late to stop.'
  else $('rejoin').replaceChildren(run.box ? `${NAMES[run.box]} booked for the end of this lap. You come out ` : 'If you stop now you come out ',
    el('b', { textContent: `P${out.place} ${around}` }),
    out.ahead && out.gapAhead != null ? `, ${sec(Math.abs(out.gapAhead))} s back.` : '.',
    isNeutral(lap) ? ` Safety car: a stop costs about ${Math.round(race.pitLossNeutral)} s, not ${Math.round(race.pitLoss)}.` : ` A stop costs about ${Math.round(race.pitLoss)} s.`)

  for (const b of $('tyres').children) {
    b.setAttribute('aria-pressed', b.value === run.box)
    b.disabled = lastLap() || !race.compounds.includes(b.value)
  }
  $('cancel').disabled = !run.box
  $('skip').hidden = run.used.size < 2
  $('rule').textContent = run.used.size > 1 ? 'Two types of tyre used, so your race will count.' : 'You must use two types of tyre before the flag. One stop is the minimum.'

  const gap = s => run.lap ? signed(s) : '–'      // nobody has been timed on lap 1
  $('rows').replaceChildren(...rows.map((r, i) => {
    const d = race.drivers[r.code]
    const name = el('td', {}, el('span', { className: 'name', textContent: surname(r.code) }))
    name.style.setProperty('--team', d.color)
    const row = el('tr', { className: r.player ? 'me' : r.out ? 'gone' : '' }, el('td', { textContent: r.out ? '' : i + 1 }), name)
    if (r.out) row.append(el('td', { className: 'lead' }), el('td', { textContent: 'Out' }), el('td'))
    else row.append(
      el('td', { className: 'lead', textContent: i ? gap(r.gap) : 'Leader' }),
      el('td', { textContent: r.player ? 'You' : gap(r.gap - me.gap) }),
      el('td', {}, disc(r.tyre), el('span', { className: 'sr', textContent: NAMES[r.tyre] }), ` ${r.age}`))
    return row
  }))
  draw()
  return place
}

function stop() {
  playing = false
  track?.destroy()
  track = null
}

function debrief() {
  stop()
  show('result')
  $('debrief').replaceChildren()
  $('status').textContent = 'Chequered flag. Working out the best plan there was…'
  setTimeout(() => {                    // let the line above paint first
    try {
      renderResult($('debrief'), race, run, bestPlan(race, run.code), { onAgain: start, onPick: toPick })
      $('status').textContent = ''
      $('debrief').querySelector('h1').focus({ preventScroll: true })
    } catch (e) {
      console.error(e)
      fail('The debrief did not load.', debrief)
    }
  }, 50)
}

function toPick() {
  stop()
  show('pick')
  $('pick').querySelector('h1').focus()
}

$('start').onclick = start
$('leave').onclick = toPick
$('play').onclick = toggle
$('skip').onclick = () => { while (!finished(run)) step(run); debrief() }
$('cancel').onclick = () => { box(null); $('play').focus() }
const setSpeed = n => { speed = n; document.querySelector(`[name=speed][value="${n}"]`).checked = true }
document.querySelector('.speed').onchange = e => setSpeed(+e.target.value)

addEventListener('keydown', e => {
  if ($('race').hidden || !$('keys').checked || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
  const k = e.key.toLowerCase()
  const t = Object.keys(NAMES).find(n => n[0].toLowerCase() === k)
  if (t) box(t)
  else if (k === 'c') box(null)
  else if (k === 'p') {
    toggle()
    tell(playing ? 'Running.' : `Paused, lap ${$('lap').textContent}, ${$('pos').textContent}. ${$('rejoin').textContent}`)
  } else if ('124'.includes(k)) {
    setSpeed(+k)
    tell(`Speed ${k}x.`)
  }
})
new ResizeObserver(() => { if (track && !$('race').hidden) track.resize() }).observe($('map'))

boot()
