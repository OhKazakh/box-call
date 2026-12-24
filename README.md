# Box Call

A browser game where you make the pit stop calls for one driver in a real Grand Prix. You choose when to stop and which
tyre goes on. Everyone else drives the race they really drove. At the flag you see how you did against the real team and
against the best plan the model could find. A race takes about 90 seconds.

Play it at https://ohkazakh.github.io/box-call/

This is an unofficial fan project, not affiliated with Formula 1.

## Run it

    python3 -m http.server

Open http://localhost:8000. Opening `index.html` straight from disk does not work, because browsers block the game's files that way.
There is nothing to install or build. It is a static site, so any web host can serve it.

## Test it

    node --test

`test/play.test.mjs` plays whole races through the real page code, using a small stand-in for the browser (`test/dom.mjs`).
It does not check layout or drawing.

## Rebuild the data

You need a copy of the Formula Analyst app with its saved races, and Python with that app's requirements installed.

    python -B build/export.py APP_DIR                    # write data/
    python -B build/export.py APP_DIR --scan 2024 2025   # measure those seasons, write nothing

The races are listed in `CHOSEN` at the top of the script: 23 dry races from 2019 to 2026 where one stop and two stops
are close. It stops with an error if a chosen race fails its checks.

## Where the data comes from

Lap times, tyres, pit stops and circuit outlines come from the races saved by Formula Analyst, which collects them from
[FastF1](https://github.com/theOehrly/Fast-F1), [OpenF1](https://openf1.org) and the
[Jolpica F1 API](https://github.com/jolpica/jolpica-f1). Each lap is split into tyre wear, pit stop time and the rest. Putting the real stops back gives the real race
times.

## What the model leaves out

- **Traffic and reactions.** You never get stuck behind a car, except in a safety car queue, and rivals never change their plan because of you.
- **Certain tyre wear.** Wear is an estimate: one race's data blended with what is usual at that circuit. The sharp loss on very old tyres is a judgement, not a measurement.
- **Slow stops.** Every stop costs the same typical time, or a lower one under a safety car. Where too few safety car stops could be timed, it is 60% of the normal cost.
- **Virtual safety cars as a separate thing.** They count as safety cars.
- **Penalties after the flag.** "Real team" is the order on the road, so it can differ from the official result.
- **Used tyres.** You start on the set your driver really started on, but every set you stop for is new, though a team may really have fitted a used set.
- **Rain and red flags.** No race here had them.
