"""«جق‌شمار»: the crew's fap counter.

Each session is timed with a stopwatch in the app (start → done), or logged afterwards if someone
forgot to start it. Every session counts toward a jar; JAR_SIZE sessions fill one jar and the
point is how many jars each person fills. The stopwatch time is its own stat (average, longest,
fastest), not part of the jar.

Days are local days in the league's time zone, so streaks and the calendar match the league.
"""
import json
from datetime import date, datetime, timedelta, timezone

import league   # time zone and local day

JAR_SIZE = 10                # sessions per jar
MIN_SECONDS = 10             # shorter than this is an accidental tap: discarded
MAX_SECONDS = 3 * 3600       # a forgotten stopwatch is capped at 3 hours
FORGOTTEN_SECONDS = 90 * 60  # past this a stopwatch is "forgotten": not live, and stopping it
                             # counts for the jar but not as a timed session (no fake marathon)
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
CREATE TABLE IF NOT EXISTS fap_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    kind       TEXT NOT NULL,              -- start | finish | log | cancel | jar | perk | cheer
    target_id  INTEGER,                    -- cheer: who was cheered
    detail     TEXT,                       -- JSON
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fap_events ON fap_events(created_at);
CREATE TABLE IF NOT EXISTS fap_mutes (user_id INTEGER PRIMARY KEY);
"""
CHEER_GAP_SECONDS = 45       # one cheer per person per 45s
START_PUSH_GAP_MINUTES = 10  # restarting within 10 min doesn't alert everyone again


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


def _event(conn, user_id, kind, now, detail=None, target_id=None):
    conn.execute("INSERT INTO fap_events(user_id, kind, target_id, detail, created_at) VALUES (?,?,?,?,?)",
                 (user_id, kind, target_id, json.dumps(detail or {}, ensure_ascii=False), _iso(now)))


def _recent_event(conn, user_id, kind, since, target_id=None):
    q = "SELECT 1 FROM fap_events WHERE user_id = ? AND kind = ? AND created_at >= ?"
    args = [user_id, kind, _iso(since)]
    if target_id is not None:
        q += " AND target_id = ?"
        args.append(target_id)
    return conn.execute(q, args).fetchone() is not None


def muted(conn):
    return {r[0] for r in conn.execute("SELECT user_id FROM fap_mutes")}


def set_muted(conn, user_id, on):
    with conn:
        if on:
            conn.execute("INSERT OR IGNORE INTO fap_mutes(user_id) VALUES (?)", (user_id,))
        else:
            conn.execute("DELETE FROM fap_mutes WHERE user_id = ?", (user_id,))


def cheer(conn, user_id, target_id, now=None):
    """Cheer someone whose stopwatch is running. Returns False if you cheered them just now."""
    now = now or _now()
    if target_id == user_id:
        raise FapError("cheer someone else")
    row = _running(conn, target_id)
    if not row or (now - _parse(row["started_at"])).total_seconds() > FORGOTTEN_SECONDS:
        raise FapError("not running", 409)
    with conn:
        if _recent_event(conn, user_id, "cheer", now - timedelta(seconds=CHEER_GAP_SECONDS), target_id):
            return False
        _event(conn, user_id, "cheer", now, target_id=target_id)
    return True


def _running(conn, user_id):
    return conn.execute("SELECT * FROM fap_sessions WHERE user_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1",
                        (user_id,)).fetchone()


def start(conn, user_id, now=None):
    """Start the stopwatch; returns the running session (the same one if already running)."""
    now = now or _now()
    with conn:
        row = _running(conn, user_id)
        if row and (now - _parse(row["started_at"])).total_seconds() <= MAX_SECONDS:
            return {"id": row["id"], "startedAt": row["started_at"], "alert": False}
        if row:   # left running for hours: drop it and start fresh
            conn.execute("UPDATE fap_sessions SET status = 'cancelled', ended_at = ? WHERE id = ?", (_iso(now), row["id"]))
        alert = not _recent_event(conn, user_id, "start", now - timedelta(minutes=START_PUSH_GAP_MINUTES))
        cur = conn.execute("INSERT INTO fap_sessions(user_id, started_at, status) VALUES (?, ?, 'running')", (user_id, _iso(now)))
        _event(conn, user_id, "start", now)
        return {"id": cur.lastrowid, "startedAt": _iso(now), "alert": alert}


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
        had = perks_of(_sessions(conn, user_id), league.local_today(now))
        if too_short:   # committed before raising, so the stopwatch really stops
            conn.execute("UPDATE fap_sessions SET status = 'cancelled', ended_at = ? WHERE id = ?", (_iso(now), row["id"]))
            _event(conn, user_id, "cancel", now)
        else:
            forgotten = seconds > FORGOTTEN_SECONDS
            seconds = min(seconds, MAX_SECONDS)
            conn.execute("UPDATE fap_sessions SET status = 'done', ended_at = ?, seconds = ?, day = ?, logged = ? WHERE id = ?",
                         (_iso(now), seconds, league.local_today(now).isoformat(), int(forgotten), row["id"]))
    if too_short:
        raise FapError("too short", 422)
    return _result(conn, user_id, before, seconds, had, now)


def cancel(conn, user_id, now=None):
    """Returns True if a running stopwatch was cancelled."""
    now = now or _now()
    with conn:
        cur = conn.execute("UPDATE fap_sessions SET status = 'cancelled', ended_at = ? WHERE user_id = ? AND status = 'running'",
                           (_iso(now), user_id))
        if cur.rowcount:
            _event(conn, user_id, "cancel", now)
    return bool(cur.rowcount)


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
        had = perks_of(_sessions(conn, user_id), league.local_today(now))
        conn.execute("INSERT INTO fap_sessions(user_id, started_at, ended_at, seconds, day, status, logged) "
                     "VALUES (?, ?, ?, ?, ?, 'done', 1)",
                     (user_id, _iso(end - timedelta(minutes=minutes)), _iso(end), minutes * 60, day.isoformat()))
    return _result(conn, user_id, before, minutes * 60, had, now, kind="log")


def delete(conn, user_id, session_id):
    """Remove one of your own sessions (a mistake)."""
    with conn:
        cur = conn.execute("DELETE FROM fap_sessions WHERE id = ? AND user_id = ? AND status = 'done'", (session_id, user_id))
    if not cur.rowcount:
        raise FapError("session not found", 404)


# Perks are collectible cards: (key, emoji, name, how to get it, rarity, flavour text).
# Rarity: common < rare < epic < legendary; the app styles each tier (matte, shine, holo, gold foil).
PERKS = [
    ("first", "💧", "اولین قطره", "اولین بار رو ثبت کن", "common", "همه از یه جایی شروع می‌کنن."),
    ("double", "✌️", "دوبل", "دو بار در یک روز", "common", "یکی کافی نبود."),
    ("quick", "⚡", "زودانزال", "یه دفعه‌ی زیر یک دقیقه", "common", "سریع‌تر از مایکروویو."),
    ("hattrick", "🎩", "هت‌تریک", "سه بار در یک روز", "rare", "کلاهت رو بردار جلوش."),
    ("marathon", "🏃", "ماراتنی", "یه دفعه‌ی بیست دقیقه یا بیشتر", "rare", "صبر، استقامت، دست درد."),
    ("owl", "🦉", "جغد شب", "بین ۲ تا ۵ صبح", "rare", "همه خوابن، تو نه."),
    ("breakfast", "🍳", "صبحانه‌ی قهرمانان", "بین ۶ تا ۹ صبح", "rare", "مهم‌ترین وعده‌ی روز."),
    ("jar1", "🫙", "شیشه‌ی اول", "اولین شیشه رو پر کن", "rare", "به خونواده‌ی شیشه‌دارها خوش اومدی."),
    ("iron", "💪", "مچ آهنین", "هفت روز پشت‌سرهم", "epic", "مچ دست راستت از چپی کلفت‌تره."),
    ("monk", "🧘", "راهب", "یه هفته هیچی، بعد از اینکه شروع کردی", "epic", "قدرت اراده… یا افسردگی."),
    ("jar5", "🏺", "کلکسیونر", "پنج شیشه‌ی پر", "epic", "قفسه داره سنگین می‌شه."),
    ("century", "💯", "صدتایی", "صد بار در کل", "epic", "یه قرن جق."),
    ("pentakill", "☠️", "پنتاکیل", "پنج بار در یک روز", "legendary", "آمبولانس خبر کنید."),
    ("iron30", "🦾", "خستگی‌ناپذیر", "سی روز پشت‌سرهم", "legendary", "دیگه دست نیست، ماشینه."),
    ("jar10", "🏭", "کارخونه", "ده شیشه‌ی پر", "legendary", "تولید انبوه."),
]
RARITY_SCORE = {"common": 1, "rare": 3, "epic": 6, "legendary": 12}


def perks_of(sessions, today):
    """Set of perk keys earned by one person's finished sessions (dicts with day, seconds, logged,
    started_at). Hour-based perks only count timed sessions."""
    if not sessions:
        return set()
    got = {"first"}
    per_day = {}
    for r in sessions:
        per_day[r["day"]] = per_day.get(r["day"], 0) + 1
        if not r["logged"] and r["seconds"]:
            if r["seconds"] < 60:
                got.add("quick")
            if r["seconds"] >= 20 * 60:
                got.add("marathon")
            hour = _parse(r["started_at"]).astimezone(league.TZ).hour
            if 2 <= hour < 5:
                got.add("owl")
            if 6 <= hour < 9:
                got.add("breakfast")
    if max(per_day.values()) >= 2:
        got.add("double")
    if max(per_day.values()) >= 3:
        got.add("hattrick")
    if max(per_day.values()) >= 5:
        got.add("pentakill")
    if len(sessions) >= 100:
        got.add("century")
    days = sorted(date.fromisoformat(d) for d in per_day)
    run = best = 1
    for a, b in zip(days, days[1:]):
        run = run + 1 if (b - a).days == 1 else 1
        best = max(best, run)
    if best >= 7:
        got.add("iron")
    if best >= 30:
        got.add("iron30")
    gaps = [(b - a).days - 1 for a, b in zip(days, days[1:])] + [(today - days[-1]).days]
    if max(gaps) >= 7:
        got.add("monk")
    jars = len(sessions) // JAR_SIZE
    got.update(k for k, n in (("jar1", 1), ("jar5", 5), ("jar10", 10)) if jars >= n)
    return got


def _sessions(conn, user_id):
    return [dict(r) for r in conn.execute(
        "SELECT day, seconds, logged, started_at FROM fap_sessions WHERE user_id = ? AND status = 'done'", (user_id,))]


def _count(conn, user_id):
    return conn.execute("SELECT COUNT(*) FROM fap_sessions WHERE user_id = ? AND status = 'done'", (user_id,)).fetchone()[0]


def _result(conn, user_id, before, seconds, had=frozenset(), now=None, kind="finish"):
    now = now or _now()
    after = _count(conn, user_id)
    new = perks_of(_sessions(conn, user_id), league.local_today(now)) - set(had)
    out = {"seconds": seconds, "count": after, "jars": after // JAR_SIZE, "jarFill": after % JAR_SIZE,
           "jarFilled": after // JAR_SIZE > before // JAR_SIZE,
           "newPerks": [{"key": k, "emoji": e, "name": n, "rarity": r} for k, e, n, _, r, _ in PERKS if k in new]}
    with conn:
        _event(conn, user_id, kind, now, {"seconds": seconds, "jarFill": out["jarFill"], "jars": out["jars"]})
        if out["jarFilled"]:
            _event(conn, user_id, "jar", now, {"jars": out["jars"]})
        for p in out["newPerks"]:
            _event(conn, user_id, "perk", now, p)
    return out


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
    rows = conn.execute("SELECT id, user_id, seconds, day, logged, started_at, ended_at FROM fap_sessions WHERE status = 'done'").fetchall()
    by_user = {}
    for r in rows:
        by_user.setdefault(r["user_id"], []).append(r)
    earned = {uid: perks_of(rs, today) for uid, rs in by_user.items()}
    fresh = _iso(now - timedelta(seconds=FORGOTTEN_SECONDS))    # a forgotten stopwatch isn't "live"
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
                "running": uid in running, "today": p["today"],
                "perks": [e for k, e, _, _, _, _ in PERKS if k in earned.get(uid, ())],
                "cardScore": sum(RARITY_SCORE[r] for k, _, _, _, r, _ in PERKS if k in earned.get(uid, ()))}

    board = [card(uid, p) for uid, p in people.items()]
    for uid in running:
        if uid not in people:
            board.append({"userId": uid, "name": names.get(uid, "عضو پیشین"), "count": 0, "month": 0, "jars": 0, "jarFill": 0,
                          "totalSeconds": 0, "avgSeconds": None, "longestSeconds": None, "fastestSeconds": None,
                          "streak": 0, "bestStreak": 0, "daysSince": None, "running": True, "today": 0, "perks": [], "cardScore": 0})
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
        "streak": 0, "bestStreak": 0, "daysSince": None, "running": False, "today": 0, "perks": [], "cardScore": 0}
    mine_running = _running(conn, user_id)
    live = sorted(({"userId": uid, "name": names.get(uid, "عضو پیشین"), "startedAt": at,
                    "cheers": conn.execute("SELECT COUNT(*) FROM fap_events WHERE kind = 'cheer' AND target_id = ? AND created_at >= ?",
                                           (uid, at)).fetchone()[0]}
                   for uid, at in running.items()), key=lambda x: x["startedAt"])
    events = []
    for ev in conn.execute("SELECT * FROM fap_events WHERE kind != 'cheer' ORDER BY id DESC LIMIT 30"):   # cheers live on the live card
        events.append({"id": ev["id"], "kind": ev["kind"], "userId": ev["user_id"], "name": names.get(ev["user_id"], "عضو پیشین"),
                       "targetId": ev["target_id"], "targetName": names.get(ev["target_id"]) if ev["target_id"] else None,
                       "detail": json.loads(ev["detail"] or "{}"), "at": ev["created_at"]})
    return {
        "live": live, "events": events, "muted": user_id in muted(conn),
        "today": today.isoformat(), "jarSize": JAR_SIZE, "maxLogDays": MAX_LOG_DAYS,
        "me": {**me, "runningSince": mine_running["started_at"] if mine_running else None,
               "perkList": [{"key": k, "emoji": e, "name": n, "how": h, "rarity": r, "flavor": fl, "number": i + 1,
                             "got": k in earned.get(user_id, ()),
                             "owners": [names.get(u, "عضو پیشین") for u, got in earned.items() if k in got]}
                            for i, (k, e, n, h, r, fl) in enumerate(PERKS)],
               "recent": [{"id": r["id"], "seconds": r["seconds"], "day": r["day"], "logged": bool(r["logged"]),
                           "endedAt": r["ended_at"]} for r in mine_rows]},
        "board": board,
        "calendar": calendar,
        "crew": {"count": len(rows), "jars": sum(c["jars"] for c in board),
                 "today": sum(1 for r in rows if r["day"] == today.isoformat()),
                 "month": sum(c["month"] for c in board), "running": len(running)},
    }


# ---------------------------------------------------------------- alerts
def _fa(n):
    return str(n).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))


def _clock(seconds):
    m, s = divmod(int(seconds or 0), 60)
    h, m = divmod(m, 60)
    return _fa(f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}")


def alert_for(kind, name, res=None, cheerer=None):
    """(title, body) for a push about someone's session, or None. Finishing folds the jar and any
    new perks into one alert, so each event is one buzz, and every alert about a person uses the
    same tag so "started" is replaced by "finished"."""
    res = res or {}
    if kind == "start":
        return f"🔴 {name} شروع کرد", "جق‌شمار روشنه. برو تشویقش کن 👏"
    if kind == "cancel":
        return f"😶 {name} نصفه ول کرد", "شیشه‌ش خشک موند."
    if kind in ("finish", "log"):
        title = f"🫙 {name} شیشه‌ی شماره‌ی {_fa(res['jars'])} رو پر کرد 🤢" if res.get("jarFilled") else f"💦 {name} تموم کرد"
        body = (f"{_clock(res['seconds'])} طول کشید" if kind == "finish" else "دستی ثبت کرد") + \
            (f"، شیشه‌ش {_fa(res['jarFill'])} از {_fa(JAR_SIZE)}" if not res.get("jarFilled") else "")
        if res.get("newPerks"):
            body += " — نشان " + "، ".join(f"«{p['name']}» {p['emoji']}" for p in res["newPerks"])
        return title, body
    if kind == "cheer":
        return f"👏 {cheerer} داره تشویقت می‌کنه", "ادامه بده قهرمان 💪"
    return None
