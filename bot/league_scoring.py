"""Pure scoring rules for the monthly health league (no I/O).

Days are numbered 1..n inside a season. `checks` maps day number -> set of habit
keys that were done (active check-ins only). `freezes` is a set of day numbers.
"""

HABIT_POINTS = 10
STREAK_BONUS_MAX = 5
PERFECT_DAY_BONUS = 10
LAST_WEEK_MULTIPLIER = 2
DUEL_WIN = 30
DUEL_DRAW = 15
DUEL_BYE = 15
WEEKS = 4


def n_weeks(n_days=None):
    """A full month has 4 duel weeks; a short (trial) season has fewer."""
    if n_days is None:
        return WEEKS
    return max(1, min(WEEKS, -(-n_days // 7)))


def week_of(day_no, n_days=None):
    """Weeks are fixed blocks: 1-7, 8-14, 15-21, then the last week runs to the end."""
    return min(n_weeks(n_days), (day_no - 1) // 7 + 1)


def week_range(week, n_days):
    if week < n_weeks(n_days):
        return week * 7 - 6, week * 7
    return week * 7 - 6, n_days


def streak_len(checks, freezes, habit, day_no):
    """Consecutive days ending at day_no with the habit done. Freeze days are skipped."""
    length = 0
    day = day_no
    while day >= 1:
        if habit in checks.get(day, ()):
            length += 1
        elif day in freezes:
            pass
        else:
            break
        day -= 1
    return length


def day_points(checks, freezes, habits, day_no, n_days=None):
    done = [h for h in habits if h in checks.get(day_no, ())]
    points = 0
    for habit in done:
        points += HABIT_POINTS + min(STREAK_BONUS_MAX, streak_len(checks, freezes, habit, day_no) - 1)
    if habits and len(done) == len(habits):
        points += PERFECT_DAY_BONUS
    if week_of(day_no, n_days) == n_weeks(n_days):
        points *= LAST_WEEK_MULTIPLIER
    return points


def week_points(checks, freezes, habits, week, n_days, upto_day):
    first, last = week_range(week, n_days)
    return sum(day_points(checks, freezes, habits, d, n_days) for d in range(first, min(last, upto_day) + 1))


def duel_bonus(user_id, duels):
    """duels: iterable of closed duel dicts {a_id, b_id, winner_id}."""
    bonus = 0
    for duel in duels:
        if user_id not in (duel["a_id"], duel["b_id"]):
            continue
        if duel["b_id"] is None:
            bonus += DUEL_BYE
        elif duel["winner_id"] is None:
            bonus += DUEL_DRAW
        elif duel["winner_id"] == user_id:
            bonus += DUEL_WIN
    return bonus


def total_points(checks, freezes, habits, upto_day, user_id, closed_duels, n_days=None):
    days = sum(day_points(checks, freezes, habits, d, n_days) for d in range(1, upto_day + 1))
    return days + duel_bonus(user_id, closed_duels)


def best_streak(checks, freezes, habits, today):
    """Current best streak; if nothing is checked today yet, yesterday's streak still counts."""
    if not habits:
        return 0
    day = today if checks.get(today) else today - 1
    if day < 1:
        return 0
    return max(streak_len(checks, freezes, h, day) for h in habits)


def standings(players, habits, upto_day, closed_duels, n_days=None):
    """players: {user_id: (checks, freezes)} -> list of {user_id, points} best first.

    Ties keep a stable order by user id; callers decide what a tie means.
    """
    rows = [
        {"user_id": uid, "points": total_points(c, f, habits, upto_day, uid, closed_duels, n_days)}
        for uid, (c, f) in players.items()
    ]
    rows.sort(key=lambda r: (-r["points"], r["user_id"]))
    return rows


def top_tied(rows):
    if not rows:
        return []
    best = rows[0]["points"]
    return [r["user_id"] for r in rows if r["points"] == best]


def bottom_tied(rows):
    if len(rows) < 2:
        return []
    worst = rows[-1]["points"]
    return [r["user_id"] for r in rows if r["points"] == worst]


def last_place_outcome(rows):
    """Rules: one last player buys; two tied flip a coin; three or more tied split the bill."""
    bottom = bottom_tied(rows)
    if len(bottom) == 1:
        return {"kind": "single", "ids": bottom}
    if len(bottom) == 2:
        return {"kind": "coin", "ids": bottom}
    if len(bottom) >= 3:
        return {"kind": "split", "ids": bottom}
    return {"kind": "none", "ids": []}
