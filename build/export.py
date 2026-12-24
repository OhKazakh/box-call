"""Turn saved races from the Formula Analyst app into Box Call's data files.

    python -B build/export.py APP_DIR --scan 2024 2025   # measure those seasons' races, write nothing
    python -B build/export.py APP_DIR          # write the races in CHOSEN and print why each is there
"""

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

APP = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(APP))
from src import degradation, races, what_if  # noqa: E402

CURVES = degradation.load_curves(APP / "data")
OUT = Path(__file__).resolve().parent.parent / "data"
DRY = ["SOFT", "MEDIUM", "HARD"]
CLIFF = 0.015  # s per lap squared past the age few cars reached; a judgement, nothing measures it
TRUST = 300  # laps on a tyre before this race's own fit counts for half
NEW = {"SOFT": -0.4, "MEDIUM": 0.0, "HARD": 0.2}  # s a lap when new, about the middle of all the fits
REACH = {"SOFT": 0.3, "MEDIUM": 0.45, "HARD": 0.6}  # share of the race before the cliff, at least
SAFETY_CAR = 0.6  # of a green-flag stop, the middle of races with enough stops to measure it
BELIEVABLE = (0.45, 0.75)  # a measured share outside this is a few odd stops, not the circuit
SOFTER = {"SOFT": 1.5, "HARD": 1 / 1.2}  # wear against the medium: at least, and at most; a judgement
SLOW_STOP = 2.0  # s over the typical cost; less than this is ordinary scatter in lap times
MIN_WEAR = 0.01  # s a lap; a fitted rate below this is noise, tyres don't stay new
CLOSE = 16.0  # s between the best one-stop and two-stop plans for both to be worth trying
MAX_POINTS = 260
CHOSEN = [
    "2019-02", "2019-10", "2021-14", "2022-09", "2022-14", "2022-22", "2023-04",
    "2023-02", "2023-05", "2023-07", "2023-10", "2024-05", "2024-07", "2024-15", "2024-16",
    "2024-18", "2024-20", "2024-24", "2025-03", "2025-19", "2025-20", "2026-03", "2026-18",
]


class Unfit(ValueError):
    pass


def wear_tables(laps, key, total):
    """Seconds lost to a new medium by age: a blend of this race's fit and what is usual, then a cliff."""
    model = what_if.fit(what_if.clean_laps(laps))
    raced = [c for c in DRY if (laps["Compound"] == c).any()]
    if len(raced) < 2 or model.laps.get("MEDIUM", 0) < what_if.MIN_COMPOUND_LAPS:
        raise Unfit("needs a well-used medium and one other tyre")
    usual = degradation.loss_after(CURVES[CURVES["Race"] == key])
    if missing := [c for c in raced if c not in usual]:
        raise Unfit(f"no learned wear for {missing}")
    offset, rate = [], []
    for c in raced:
        trust = model.laps.get(c, 0) / (model.laps.get(c, 0) + TRUST)
        # TyreLife counts a new tyre's first lap as 1, the game counts it as 0.
        fitted = model.tyre(c, 1) - model.tyre("MEDIUM", 1) if trust else 0
        offset.append(trust * fitted + (1 - trust) * NEW[c])
        rate.append(trust * model.wear.get(c, 0) + (1 - trust) * usual[c] / degradation.HORIZON)
    # A softer tyre starts faster and wears sooner. A fit that says otherwise is noise.
    # The medium is always well used here, so the others are held against it.
    offset = np.maximum.accumulate(offset)
    medium = raced.index("MEDIUM")
    offset -= offset[medium]
    base = max(rate[medium], MIN_WEAR)
    held = {"SOFT": max, "MEDIUM": max, "HARD": min}
    rate = [held[c](r, base * SOFTER.get(c, 1)) for c, r in zip(raced, rate, strict=True)]
    rate = np.maximum(rate, MIN_WEAR / 2)
    ages = np.arange(total + int(laps["TyreLife"].max()) + 1)
    tables = {}
    for c, new, slope in zip(raced, offset, rate, strict=True):
        ends = laps[laps["Compound"] == c].groupby(["Driver", "Stint"])["TyreLife"].max()
        # Nobody showed what happens past the longest real stint, so the cliff starts there at the latest.
        limit = min(ends.max(), max(ends.quantile(0.9), REACH[c] * total))
        table = new + slope * ages + CLIFF * np.clip(ages - limit, 0, None) ** 2
        tables[c] = table.round(3).tolist()
    return tables


def best_by_stops(wear, total, loss, start, most=2 if "--scan" in sys.argv else 3):
    """Fewest seconds of wear and stops for 0..most stops, and the plan, from one start tyre."""
    used = {c: np.concatenate([[0], np.cumsum(wear[c])]) for c in wear}
    state = {(0, start, frozenset([start])): (0.0, ())}  # lap the set went on, tyre, tyres used
    out = []
    for stops in range(most + 1):
        ends = [
            (t + used[c][total - lap], plan)
            for (lap, c, seen), (t, plan) in state.items()
            if len(seen) > 1 or stops == 0
        ]
        out.append(min(ends) if ends else (np.inf, ()))
        after = {}
        for (lap, c, seen), (t, plan) in state.items():
            for stop in range(lap + 5, total - 4):
                cost = t + used[c][stop - lap] + loss[stop]
                for to in wear:
                    key = (stop, to, seen | {to})
                    if key not in after or cost < after[key][0]:
                        after[key] = (cost, (*plan, (stop, to)))
        state = after
    return out


def driver_laps(own, total):
    """Race time, tyre and age for laps 1..last, with holes in the timing filled."""
    own = own.dropna(subset=["LapNumber"]).set_index("LapNumber").sort_index()
    timed = own["Time"].dropna()
    if timed.empty:
        return None
    last = min(int(timed.index.max()), total)
    own = own.reindex(range(1, last + 1))
    time = own["Time"].dt.total_seconds()
    holes = int(time.isna().sum())
    if pd.isna(time.iloc[0]):
        time.iloc[0] = own["LapStartTime"].dt.total_seconds().iloc[1] if last > 1 else np.nan
    time = time.interpolate()
    stint = own["Stint"].ffill().bfill()
    tyre, age, stops = [], [], []
    for index, (_, rows) in enumerate(own.groupby(stint, sort=False)):
        named = rows["Compound"][rows["Compound"].isin(DRY)]
        known = rows["TyreLife"].dropna()
        if named.empty:
            raise Unfit("a stint with no known tyre")
        first = 0 if known.empty else int(known.iloc[0] - 1 - rows.index.get_loc(known.index[0]))
        first = max(first, 0)
        if index:
            stops.append({"lap": len(tyre), "to": named.mode()[0], "age": first})
        tyre += [named.mode()[0]] * len(rows)
        age += range(first, first + len(rows))
    return time.to_numpy(), tyre, age, stops, holes


def outline(track):
    # One scale for both axes, y turned over because a canvas counts down the screen.
    points = track[["X", "Y"]].to_numpy(dtype=float) * [1, -1]
    points = points[:: int(np.ceil(len(points) / MAX_POINTS))]
    low, size = points.min(axis=0), np.ptp(points, axis=0).max()
    pad = (1 - np.ptp(points, axis=0) / size) / 2
    return ((points - low) / size + pad).round(4).tolist()


def export(path, results):
    race = races.read_race(path)
    if why := what_if.refusal(race):
        raise Unfit(why.split(".")[0])
    if race.laps["Compound"].isin(["INTERMEDIATE", "WET"]).any():
        raise Unfit("wet tyres used")
    if race.track.empty:
        raise Unfit("no track outline")
    total, laps = race.total_laps, race.laps
    neutral = sorted(lap for lap in what_if.neutral_laps(laps) if lap <= total)
    key = f"{race.year}-{race.round_number:02d}"
    wear = wear_tables(laps, key, total)
    # The game prices a stop by the lap the car comes in on.
    costs = what_if.stop_costs(laps)
    costs = costs.assign(Neutral=costs["Lap"].isin(neutral))
    green, slow = (what_if.typical_cost(costs, n) for n in (False, True))
    if green is None:
        raise Unfit("no green-flag stops")
    if slow is None or not BELIEVABLE[0] <= slow / green <= BELIEVABLE[1]:
        slow = SAFETY_CAR * green
    pit = {False: round(green, 3), True: round(slow, 3)}

    first = laps[laps["LapNumber"] == 1]
    start = first["LapStartTime"].min().total_seconds()
    field = laps[laps["PitInTime"].isna() & laps["PitOutTime"].isna()]
    typical = field.groupby("LapNumber")["LapTimeSeconds"].median()
    drivers, holes = {}, 0
    for row in results.sort_values("Position").itertuples():
        read = driver_laps(laps[laps["Driver"] == row.Driver], total)
        if read is None:
            continue  # never completed a lap
        time, tyre, age, stops, missing = read
        cum = np.round(time - start, 3)
        lost = np.zeros(len(cum))
        for stop in stops:
            lost[stop["lap"] - 1] = pit[stop["lap"] in neutral]
        worn = np.array([wear[c][a] for c, a in zip(tyre, age, strict=True)])
        base = np.diff(cum, prepend=0) - worn - lost
        ins = {s["lap"] for s in stops}
        for lap in ins:
            if lap + 1 in ins or lap >= len(base):
                continue
            # A real stop is timed across two laps. Book it all on the in-lap, as the game does.
            both = base[lap - 1] + base[lap]
            near = [
                base[n - 1] for n in range(max(lap - 5, 2), min(lap + 6, len(base)) + 1)
                if not {n, n - 1} & ins and n not in neutral
            ]
            if len(near) >= 3 and not {lap, lap + 1} & set(neutral):
                # A slow stop, repair or penalty belongs to the real stop, not to the lap.
                extra = round(both - 2 * float(np.median(near)), 3)
                if extra > SLOW_STOP:
                    next(s for s in stops if s["lap"] == lap)["extra"] = extra
                    lost[lap - 1] += extra
                    both -= extra
            a, b = typical.get(lap, 1.0), typical.get(lap + 1, 1.0)
            if not a > 0 or not b > 0:
                a = b = 1.0
            base[lap - 1], base[lap] = both * a / (a + b), both * b / (a + b)
        base = base.round(3)
        cum = np.cumsum(base + worn + lost).round(3)
        done = row.Status in ("Finished", "Lapped") and len(cum) >= total - 1
        if done:
            holes += missing
        drivers[row.Driver] = {
            "name": row.Name, "team": row.Team,
            "color": race.driver_styles.get(row.Driver, {}).get("color", "#888888"),
            "grid": int(row.Grid) or len(results),  # 0 is a pit lane start: behind everyone
            "finish": int(row.Position), "status": row.Status, "playable": bool(done),
            "cum": cum.tolist(), "base": base.tolist(), "tyre": tyre, "age": age, "stops": stops,
            "_end": float(time[-1] - start),
        }
    game = {
        "id": key, "year": race.year,
        "round": race.round_number, "name": race.event, "laps": total,
        "pitLoss": pit[False], "pitLossNeutral": pit[True], "neutral": neutral,
        "compounds": list(wear), "wear": wear, "track": outline(race.track), "drivers": drivers,
    }
    return game, measure(game, holes)


def measure(game, holes):
    total, drivers = game["laps"], game["drivers"]
    play = [d for d in drivers.values() if d["playable"]]
    loss = {n: game["pitLossNeutral" if n in game["neutral"] else "pitLoss"] for n in range(total + 1)}
    green = dict.fromkeys(loss, game["pitLoss"])
    start = pd.Series([d["tyre"][0] for d in play]).mode()[0]
    times = best_by_stops(game["wear"], total, green, start)
    seen = best_by_stops(game["wear"], total, loss, start)
    winner = play[0]
    real = sum(game["wear"][c][a] for c, a in zip(winner["tyre"], winner["age"], strict=True))
    real += sum(loss[s["lap"]] for s in winner["stops"])
    own = best_by_stops(game["wear"], total, loss, winner["tyre"][0])
    line = sorted((d for d in play if len(d["cum"]) == total), key=lambda d: d["cum"][-1])
    order = [d["finish"] for d in line]
    raced = game["compounds"]
    offs = [game["wear"][c][0] for c in raced]
    rates = [game["wear"][c][1] - game["wear"][c][0] for c in raced]
    legal = [t for t, _ in times[1:]]
    return {
        "id": game["id"], "name": game["name"], "laps": total, "sc": len(game["neutral"]),
        "play": len(play), "pit": game["pitLoss"], "pitSC": game["pitLossNeutral"],
        "ratio": round(game["pitLossNeutral"] / game["pitLoss"], 2),
        "soft25": min(raced, key=lambda c: sum(game["wear"][c][:25])) == "SOFT",
        "new": "/".join(f"{v:.2f}" for v in offs), "rate": "/".join(f"{v:.3f}" for v in rates),
        "one_two": round(legal[1] - legal[0], 1),  # below 0: two stops are quicker
        "best": int(np.argmin(legal)) + 1, "zero": round(times[0][0] - min(legal), 1),
        "plan": " ".join(f"{t[0]}{lap}" for lap, t in min(seen[1:])[1]),
        "real": pd.Series([len(d["stops"]) for d in play]).median(),
        "gain": round(real - min(t for t, _ in own[1:]), 1),  # winner's real plan against the best
        "swaps": sum(a != b for a, b in zip(order, sorted(order), strict=True)),
        "holes": holes,
        "lap1": round(play[0]["base"][0] - np.median(play[0]["base"][1:6]), 1),
    }


def why(row):
    quicker, other = ("one stop", "two") if row["one_two"] > 0 else ("two stops", "one")
    reason = f"{quicker} beats {other} by {abs(row['one_two']):.0f} s"
    if row["sc"]:
        reason += f"; {row['sc']} safety car laps, a stop then costs {row['pit'] - row['pitSC']:.0f} s less"
    return reason


def replay(game, driver):
    """The game's sum, from the plan alone: the tyres in the file must follow from the stops."""
    tyre, age, clock, out = driver["tyre"][0], driver["age"][0], 0.0, []
    stops = {s["lap"]: s for s in driver["stops"]}
    for lap, base in enumerate(driver["base"], 1):
        clock += base + game["wear"][tyre][age]
        age += 1
        if stop := stops.get(lap):
            clock += game["pitLossNeutral" if lap in game["neutral"] else "pitLoss"]
            clock += stop.get("extra", 0)
            tyre, age = stop["to"], stop["age"]
        out.append(clock)
    return out


def check(game):
    for code, d in game["drivers"].items():
        assert len({len(d[k]) for k in ("cum", "base", "tyre", "age")}) == 1, code
        assert np.isfinite(d["cum"]).all() and (np.diff(d["cum"], prepend=0) > 0).all(), code
        assert np.abs(np.subtract(replay(game, d), d["cum"])).max() < 0.002, code
        assert abs(d["cum"][-1] - d["_end"]) < 0.002, code
        # One dry tyre all race is against the rules, so the recorded tyres must be wrong.
        assert not d["playable"] or len({d["tyre"][0], *(s["to"] for s in d["stops"])}) > 1, code
    for table in game["wear"].values():
        assert len(table) >= game["laps"] and (np.diff(table) > 0).all()
    assert max(map(max, game["track"])) <= 1 and min(map(min, game["track"])) >= 0


def main():
    scan = "--scan" in sys.argv
    seasons = {int(year) for year in sys.argv[3:]}
    index, rows, refused = [], [], {}
    for year, number, _, path in races.saved_races(APP / "data").itertuples(index=False):
        key = f"{year}-{number:02d}"
        if year not in seasons if scan else key not in CHOSEN:
            continue
        results = pd.read_parquet(APP / "data" / str(year) / "results.parquet")
        results = results[(results["Round"] == number) & (results["Session"] == races.RACE)]
        try:
            game, row = export(path, results)
            check(game)
        except (Unfit, AssertionError) as error:
            if not scan:
                raise
            refused[key] = f"{type(error).__name__}: {error}"
            continue
        if not scan:
            assert abs(row["one_two"]) <= CLOSE, f"{key}: only one sensible number of stops"
            assert row["zero"] > 0, f"{key}: never stopping would win"
            row["why"] = why(row)
        rows.append(row)
        if scan:
            continue
        for d in game["drivers"].values():
            del d["_end"]
        text = json.dumps(game, separators=(",", ":"), ensure_ascii=False)
        assert len(text.encode()) < 150_000, key
        (OUT / f"{key}.json").write_text(text)
        listed = {k: game[k] for k in ("id", "year", "round", "name", "laps")}
        listed["neutral"] = len(game["neutral"])
        listed["drivers"] = [
            {"code": c, **{k: d[k] for k in ("name", "team", "color", "grid", "finish")}}
            for c, d in game["drivers"].items() if d["playable"]
        ]
        index.append(listed)
    print(pd.DataFrame(rows).to_string(index=False))
    if scan:
        print(pd.Series(refused).to_string())
    else:
        assert len(index) == len(CHOSEN), "a chosen race is missing"
        assert sum(r["soft25"] for r in rows) <= len(rows) / 2, "softs are the best tyre over 25 laps in most races"
        (OUT / "races.json").write_text(json.dumps(index, separators=(",", ":"), ensure_ascii=False))


if __name__ == "__main__":
    main()
