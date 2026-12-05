"""«جق‌شمار»: the crew's fap counter.

Each session is timed with a stopwatch in the app (start → done), or logged afterwards if someone
forgot to start it. Every session counts toward a jar; JAR_SIZE sessions fill one jar and the
point is how many jars each person fills. The stopwatch time is its own stat (average, longest,
fastest), not part of the jar.

Days are local days in the league's time zone, so streaks and the calendar match the league.
"""
from datetime import date, datetime, timedelta, timezone

import league   # time zone and local day

JAR_SIZE = 10                # sessions per jar
MIN_SECONDS = 10             # shorter than this is an accidental tap: discarded
MAX_SECONDS = 3 * 3600       # a forgotten stopwatch is capped at 3 hours
MAX_LOG_MINUTES = 180
MAX_LOG_DAYS = 2             # a forgotten session can be logged up to 2 days back
CALENDAR_DAYS = 7 * 17       # the crew calendar: 17 weeks

SCHEMA = """
CREATE TABLE IF NOT EXISTS fap_sessions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    ended_at   TEXT,
    seconds    INTEGER,
    day        TEXT,                       -- local day it counts for (set when done)
    status     TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','cancelled')),
    logged     INTEGER NOT NULL DEFAULT 0  -- 1 = added afterwards, not timed
);
CREATE INDEX IF NOT EXISTS idx_fap_user ON fap_sessions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_fap_day ON fap_sessions(day);
"""


class FapError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def ensure_schema(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def _now():
    return datetime.now(timezone.utc)


def _iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def _parse(value):
    dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _running(conn, user_id):
    return conn.execute("SELECT * FROM fap_sessions WHERE user_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1",
                        (user_id,)).fetchone()


def start(conn, user_id, now=None):
    """Start the stopwatch; returns the running session (the same one if already running)."""
    now = now or _now()
    with conn:
        row = _running(conn, user_id)
        if row and (now - _parse(row["started_at"])).total_seconds() <= MAX_SECONDS:
            return {"id": row["id"], "startedAt": row["started_at"]}
        if row:   # left running for hours: drop it and start fresh
            conn.execute("UPDATE fap_sessions SET status = 'cancelled', ended_at = ? WHERE id = ?", (_iso(now), row["id"]))
        cur = conn.execute("INSERT INTO fap_sessions(user_id, started_at, status) VALUES (?, ?, 'running')", (user_id, _iso(now)))
        return {"id": cur.lastrowid, "startedAt": _iso(now)}


def stop(conn, user_id, now=None):
    """Finish the running session. Returns {"seconds", "count", "jars", "jarFilled"}."""
    now = now or _now()
    with conn:
        row = _running(conn, user_id)
        if not row:
            raise FapError("no stopwatch running", 409)
        seconds = int((now - _parse(row["started_at"])).total_seconds())
        too_short = seconds < MIN_SECONDS
        before = _count(conn, user_id)
        if too_short:   # committed before raising, so the stopwatch really stops
            conn.execute("UPDATE fap_sessions SET status = 'cancelled', ended_at = ? WHERE id = ?", (_iso(now), row["id"]))
        else:
            seconds = min(seconds, MAX_SECONDS)
            conn.execute("UPDATE fap_sessions SET status = 'done', ended_at = ?, seconds = ?, day = ? WHERE id = ?",
                         (_iso(now), seconds, league.local_today(now).isoformat(), row["id"]))
    if too_short:
        raise FapError("too short", 422)
    return _result(conn, user_id, before, seconds)


def cancel(conn, user_id, now=None):
    with conn:
        conn.execute("UPDATE fap_sessions SET status = 'cancelled', ended_at = ? WHERE user_id = ? AND status = 'running'",
                     (_iso(now or _now()), user_id))


def log(conn, user_id, minutes, days_ago=0, now=None):
    """Add a session afterwards (forgot the stopwatch)."""
    now = now or _now()
    if not isinstance(minutes, int) or isinstance(minutes, bool) or not 1 <= minutes <= MAX_LOG_MINUTES:
        raise FapError("minutes must be 1 to 180")
    if not isinstance(days_ago, int) or isinstance(days_ago, bool) or not 0 <= days_ago <= MAX_LOG_DAYS:
        raise FapError("can only log up to 2 days back")
    day = league.local_today(now) - timedelta(days=days_ago)
    end = now - timedelta(days=days_ago)
    with conn:
        before = _count(conn, user_id)
        conn.execute("INSERT INTO fap_sessions(user_id, started_at, ended_at, seconds, day, status, logged) "
                     "VALUES (?, ?, ?, ?, ?, 'done', 1)",
                     (user_id, _iso(end - timedelta(minutes=minutes)), _iso(end), minutes * 60, day.isoformat()))
    return _result(conn, user_id, before, minutes * 60)


def delete(conn, user_id, session_id):
    """Remove one of your own sessions (a mistake)."""
    with conn:
        cur = conn.execute("DELETE FROM fap_sessions WHERE id = ? AND user_id = ? AND status = 'done'", (session_id, user_id))
    if not cur.rowcount:
        raise FapError("session not found", 404)


def _count(conn, user_id):
    return conn.execute("SELECT COUNT(*) FROM fap_sessions WHERE user_id = ? AND status = 'done'", (user_id,)).fetchone()[0]


def _result(conn, user_id, before, seconds):
    after = _count(conn, user_id)
    return {"seconds": seconds, "count": after, "jars": after // JAR_SIZE, "jarFill": after % JAR_SIZE,
            "jarFilled": after // JAR_SIZE > before // JAR_SIZE}


def _streaks(days, today):
    """(current run of days with at least one, longest run ever, days since the last one)."""
    if not days:
        return 0, 0, None
    ordered = sorted(days)
    longest = run = 1
    for a, b in zip(ordered, ordered[1:]):
        run = run + 1 if (b - a).days == 1 else 1
        longest = max(longest, run)
    last = ordered[-1]
    current = 0
    if (today - last).days <= 1:      # today or yesterday keeps the streak alive
        d, have = last, set(ordered)
        while d in have:
            current += 1
            d -= timedelta(days=1)
    return current, longest, (today - last).days


def overview(conn, user_id, names, now=None):
    """Everything the «جق‌شمار» tab shows, for one viewer."""
    now = now or _now()
    today = league.local_today(now)
    month_start = league.period_of(today)[2]
    rows = conn.execute("SELECT id, user_id, seconds, day, logged, ended_at FROM fap_sessions WHERE status = 'done'").fetchall()
    fresh = _iso(now - timedelta(seconds=MAX_SECONDS))    # a stopwatch left on for hours isn't "live"
    running = {r["user_id"]: r["started_at"] for r in conn.execute(
        "SELECT user_id, started_at FROM fap_sessions WHERE status = 'running' AND started_at >= ?", (fresh,))}

    people = {}
    for r in rows:
        p = people.setdefault(r["user_id"], {"count": 0, "month": 0, "seconds": 0, "timed": 0, "timedSeconds": 0,
                                             "longest": 0, "fastest": None, "days": set(), "today": 0})
        d = date.fromisoformat(r["day"])
        p["count"] += 1
        p["today"] += d == today
        p["seconds"] += r["seconds"] or 0
        p["days"].add(d)
        if d >= month_start:
            p["month"] += 1
        if not r["logged"]:
            p["timed"] += 1
            p["timedSeconds"] += r["seconds"] or 0
            p["longest"] = max(p["longest"], r["seconds"] or 0)
            p["fastest"] = r["seconds"] if p["fastest"] is None else min(p["fastest"], r["seconds"])

    def card(uid, p):
        current, longest_streak, since = _streaks(p["days"], today)
        return {"userId": uid, "name": names.get(uid, "عضو پیشین"), "count": p["count"], "month": p["month"],
                "jars": p["count"] // JAR_SIZE, "jarFill": p["count"] % JAR_SIZE,
                "totalSeconds": p["seconds"], "avgSeconds": round(p["timedSeconds"] / p["timed"]) if p["timed"] else None,
                "longestSeconds": p["longest"] or None, "fastestSeconds": p["fastest"],
                "streak": current, "bestStreak": longest_streak, "daysSince": since,
                "running": uid in running, "today": p["today"]}

    board = [card(uid, p) for uid, p in people.items()]
    for uid in running:
        if uid not in people:
            board.append({"userId": uid, "name": names.get(uid, "عضو پیشین"), "count": 0, "month": 0, "jars": 0, "jarFill": 0,
                          "totalSeconds": 0, "avgSeconds": None, "longestSeconds": None, "fastestSeconds": None,
                          "streak": 0, "bestStreak": 0, "daysSince": None, "running": True, "today": 0})
    board.sort(key=lambda c: (-c["jars"], -c["jarFill"], -c["totalSeconds"]))

    # the crew calendar: per day, how many and who
    first = today - timedelta(days=CALENDAR_DAYS - 1)
    first -= timedelta(days=(first.weekday() - 5) % 7)       # weeks start on Saturday
    cal = {}
    for r in rows:
        if r["day"] >= first.isoformat():
            c = cal.setdefault(r["day"], {})
            c[r["user_id"]] = c.get(r["user_id"], 0) + 1
    calendar = []
    d = first
    while d <= today:
        who = cal.get(d.isoformat(), {})
        calendar.append({"day": d.isoformat(), "count": sum(who.values()), "users": who})
        d += timedelta(days=1)

    mine_rows = conn.execute(
        "SELECT id, seconds, day, logged, ended_at FROM fap_sessions WHERE user_id = ? AND status = 'done' "
        "ORDER BY ended_at DESC LIMIT 12", (user_id,)).fetchall()
    me = next((c for c in board if c["userId"] == user_id), None) or {
        "userId": user_id, "name": names.get(user_id, ""), "count": 0, "month": 0, "jars": 0, "jarFill": 0,
        "totalSeconds": 0, "avgSeconds": None, "longestSeconds": None, "fastestSeconds": None,
        "streak": 0, "bestStreak": 0, "daysSince": None, "running": False, "today": 0}
    mine_running = _running(conn, user_id)
    return {
        "today": today.isoformat(), "jarSize": JAR_SIZE, "maxLogDays": MAX_LOG_DAYS,
        "me": {**me, "runningSince": mine_running["started_at"] if mine_running else None,
               "recent": [{"id": r["id"], "seconds": r["seconds"], "day": r["day"], "logged": bool(r["logged"]),
                           "endedAt": r["ended_at"]} for r in mine_rows]},
        "board": board,
        "calendar": calendar,
        "crew": {"count": len(rows), "jars": sum(c["jars"] for c in board),
                 "today": sum(1 for r in rows if r["day"] == today.isoformat()),
                 "month": sum(c["month"] for c in board), "running": len(running)},
    }
