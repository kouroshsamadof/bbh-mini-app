"""Monthly health league: storage, rules and the season engine.

Shared by bot.py and api_server.py. Every write that can race runs inside
BEGIN IMMEDIATE so the two processes never double-apply a transition.
The league never touches court tables (points / strike_votes).
"""
import json
import os
import random
import secrets
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import jdatetime

import league_scoring as scoring

TZ = ZoneInfo(os.environ.get("LEAGUE_TZ", "Europe/Istanbul"))
CALENDAR = os.environ.get("LEAGUE_CALENDAR", "jalali").strip().lower()
SIGNUP_DAYS = 3
MIN_PLAYERS = 3
HABITS_PER_SEASON = 5
MAX_FREEZES = 2
CAP_MINUTES = 5
COIN_HOURS = 24
PHOTO_KEEP_DAYS = 30

JALALI_MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"]
GREGORIAN_MONTHS = ["ژانویه", "فوریه", "مارس", "آوریل", "مه", "ژوئن", "ژوئیه", "اوت", "سپتامبر", "اکتبر", "نوامبر", "دسامبر"]

HABIT_POOL = [
    ("water", "آب کافی", "۸ لیوان در روز", "droplet", "blue"),
    ("read", "کتاب‌خوانی", "۲۰ دقیقه یا ۱۰ صفحه", "book-open", "orange"),
    ("journal", "ژورنال", "چند خط از امروز", "pen-line", "pink"),
    ("move", "ورزش", "۳۰ دقیقه یا ۸ هزار قدم", "activity", "green"),
    ("sleep", "خواب کافی", "۷ ساعت یا بیشتر", "moon", "blue"),
    ("food", "بی‌فست‌فود", "یک روز سالم", "leaf", "teal"),
    ("phone", "صبح بی‌گوشی", "نیم ساعت اول روز", "smartphone-off", "red"),
    ("calm", "مدیتیشن", "۱۰ دقیقه آرامش", "sparkles", "teal"),
    ("outside", "هوای آزاد", "۲۰ دقیقه بیرون", "sun", "yellow"),
    ("family", "زنگ به خانواده", "یه تماس کوتاه", "users", "pink"),
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS league_habits (
    key TEXT PRIMARY KEY, name TEXT NOT NULL, hint TEXT, icon TEXT, color TEXT,
    position INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS league_seasons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('signup','active','finished','skipped')),
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL,
    champion_ids TEXT,
    beer_kind TEXT,
    beer_ids TEXT,
    coin_pool TEXT,
    coin_deadline TEXT,
    announced TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS league_participants (
    season_id INTEGER NOT NULL REFERENCES league_seasons(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL, joined_at TEXT NOT NULL,
    PRIMARY KEY (season_id, user_id)
);
CREATE TABLE IF NOT EXISTS league_habit_votes (
    season_id INTEGER NOT NULL REFERENCES league_seasons(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL, habit_key TEXT NOT NULL,
    PRIMARY KEY (season_id, user_id, habit_key)
);
CREATE TABLE IF NOT EXISTS league_season_habits (
    season_id INTEGER NOT NULL REFERENCES league_seasons(id) ON DELETE CASCADE,
    habit_key TEXT NOT NULL, position INTEGER NOT NULL,
    PRIMARY KEY (season_id, habit_key)
);
CREATE TABLE IF NOT EXISTS league_checkins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    season_id INTEGER NOT NULL REFERENCES league_seasons(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL, day TEXT NOT NULL, habit_key TEXT NOT NULL,
    photo_path TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','unchecked','capped')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE (season_id, user_id, day, habit_key)
);
CREATE INDEX IF NOT EXISTS idx_league_checkins_season ON league_checkins(season_id, user_id);
CREATE TABLE IF NOT EXISTS league_freezes (
    season_id INTEGER NOT NULL REFERENCES league_seasons(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL, day TEXT NOT NULL,
    PRIMARY KEY (season_id, user_id, day)
);
CREATE TABLE IF NOT EXISTS league_duels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    season_id INTEGER NOT NULL REFERENCES league_seasons(id) ON DELETE CASCADE,
    week INTEGER NOT NULL, a_id INTEGER NOT NULL, b_id INTEGER,
    a_points INTEGER, b_points INTEGER, winner_id INTEGER,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    UNIQUE (season_id, week, a_id)
);
CREATE TABLE IF NOT EXISTS league_caps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    checkin_id INTEGER NOT NULL UNIQUE REFERENCES league_checkins(id) ON DELETE CASCADE,
    raised_by INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    result TEXT CHECK (result IN ('real','cap')),
    created_at TEXT NOT NULL, closes_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS league_cap_votes (
    cap_id INTEGER NOT NULL REFERENCES league_caps(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    vote TEXT NOT NULL CHECK (vote IN ('real','cap')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (cap_id, user_id)
);
"""


class LeagueError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


# ------------------------------------------------------------------ time helpers

def utc_now():
    return datetime.now(timezone.utc)


def iso(value):
    return value.astimezone(timezone.utc).isoformat(timespec="seconds")


def parse(value):
    v = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return v if v.tzinfo else v.replace(tzinfo=timezone.utc)


def local_today(now=None):
    return (now or utc_now()).astimezone(TZ).date()


def period_of(day):
    """(period_key, label, first_day, last_day) for the month containing `day`."""
    if CALENDAR == "gregorian":
        first = day.replace(day=1)
        nxt = (first + timedelta(days=32)).replace(day=1)
        return f"{first.year:04d}-{first.month:02d}", f"{GREGORIAN_MONTHS[first.month - 1]} {first.year}", first, nxt - timedelta(days=1)
    j = jdatetime.date.fromgregorian(date=day)
    first = jdatetime.date(j.year, j.month, 1).togregorian()
    ny, nm = (j.year + 1, 1) if j.month == 12 else (j.year, j.month + 1)
    nxt = jdatetime.date(ny, nm, 1).togregorian()
    return f"{j.year:04d}-{j.month:02d}", f"{JALALI_MONTHS[j.month - 1]} {j.year}", first, nxt - timedelta(days=1)


def day_no(season, day):
    return (day - date.fromisoformat(season["starts_on"])).days + 1


def n_days(season):
    return day_no(season, date.fromisoformat(season["ends_on"]))


def day_of(season, number):
    return date.fromisoformat(season["starts_on"]) + timedelta(days=number - 1)


# ------------------------------------------------------------------ schema

def ensure_schema(conn):
    conn.executescript(SCHEMA)
    for pos, (key, name, hint, icon, color) in enumerate(HABIT_POOL):
        conn.execute(
            "INSERT OR IGNORE INTO league_habits(key, name, hint, icon, color, position) VALUES (?,?,?,?,?,?)",
            (key, name, hint, icon, color, pos),
        )
    conn.commit()


def _tx(conn):
    conn.execute("BEGIN IMMEDIATE")


def _ids(text):
    return json.loads(text) if text else []


# ------------------------------------------------------------------ lookups

def season_by_phase(conn, phase):
    return conn.execute("SELECT * FROM league_seasons WHERE phase = ? ORDER BY starts_on DESC LIMIT 1", (phase,)).fetchone()


def season(conn, season_id):
    return conn.execute("SELECT * FROM league_seasons WHERE id = ?", (season_id,)).fetchone()


def participants(conn, season_id):
    return [r[0] for r in conn.execute("SELECT user_id FROM league_participants WHERE season_id = ? ORDER BY user_id", (season_id,))]


def season_habits(conn, season_id):
    return [r[0] for r in conn.execute("SELECT habit_key FROM league_season_habits WHERE season_id = ? ORDER BY position", (season_id,))]


def _is_participant(conn, season_id, user_id):
    return conn.execute("SELECT 1 FROM league_participants WHERE season_id = ? AND user_id = ?", (season_id, user_id)).fetchone() is not None


def _players(conn, s):
    """{user_id: (checks by day number, freeze day numbers)} for active check-ins."""
    players = {uid: ({}, set()) for uid in participants(conn, s["id"])}
    for row in conn.execute("SELECT user_id, day, habit_key FROM league_checkins WHERE season_id = ? AND status = 'active'", (s["id"],)):
        if row["user_id"] in players:
            players[row["user_id"]][0].setdefault(day_no(s, date.fromisoformat(row["day"])), set()).add(row["habit_key"])
    for row in conn.execute("SELECT user_id, day FROM league_freezes WHERE season_id = ?", (s["id"],)):
        if row["user_id"] in players:
            players[row["user_id"]][1].add(day_no(s, date.fromisoformat(row["day"])))
    return players


def _closed_duels(conn, season_id):
    return [dict(r) for r in conn.execute("SELECT a_id, b_id, winner_id, week FROM league_duels WHERE season_id = ? AND status = 'closed'", (season_id,))]


def compute_standings(conn, s, upto_day=None):
    upto = upto_day if upto_day is not None else min(n_days(s), max(0, day_no(s, local_today())))
    return scoring.standings(_players(conn, s), season_habits(conn, s["id"]), upto, _closed_duels(conn, s["id"]), n_days(s))


# ------------------------------------------------------------------ sign-up

def _require_signup(conn):
    s = season_by_phase(conn, "signup")
    if not s:
        raise LeagueError("sign-up is closed", 409)
    return s


def join(conn, user_id, now=None):
    now = now or utc_now()
    _tx(conn)
    try:
        s = _require_signup(conn)
        conn.execute("INSERT OR IGNORE INTO league_participants(season_id, user_id, joined_at) VALUES (?,?,?)", (s["id"], user_id, iso(now)))
        conn.commit()
        return s["id"]
    except Exception:
        conn.rollback()
        raise


def leave(conn, user_id):
    _tx(conn)
    try:
        s = _require_signup(conn)
        conn.execute("DELETE FROM league_participants WHERE season_id = ? AND user_id = ?", (s["id"], user_id))
        conn.execute("DELETE FROM league_habit_votes WHERE season_id = ? AND user_id = ?", (s["id"], user_id))
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def vote_habits(conn, user_id, habits, now=None):
    """Replace this user's habit votes (max 5). Voting also signs you up."""
    if not isinstance(habits, list) or len(habits) > HABITS_PER_SEASON or len(set(habits)) != len(habits):
        raise LeagueError("pick up to 5 different habits")
    valid = {r[0] for r in conn.execute("SELECT key FROM league_habits WHERE active = 1")}
    if any(h not in valid for h in habits):
        raise LeagueError("unknown habit")
    now = now or utc_now()
    _tx(conn)
    try:
        s = _require_signup(conn)
        conn.execute("INSERT OR IGNORE INTO league_participants(season_id, user_id, joined_at) VALUES (?,?,?)", (s["id"], user_id, iso(now)))
        conn.execute("DELETE FROM league_habit_votes WHERE season_id = ? AND user_id = ?", (s["id"], user_id))
        conn.executemany("INSERT INTO league_habit_votes(season_id, user_id, habit_key) VALUES (?,?,?)", [(s["id"], user_id, h) for h in habits])
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def _pick_habits(conn, season_id):
    pool = [r[0] for r in conn.execute("SELECT key FROM league_habits WHERE active = 1 ORDER BY position")]
    counts = {h: 0 for h in pool}
    for row in conn.execute(
        "SELECT v.habit_key FROM league_habit_votes v JOIN league_participants p "
        "ON p.season_id = v.season_id AND p.user_id = v.user_id WHERE v.season_id = ?", (season_id,)
    ):
        if row[0] in counts:
            counts[row[0]] += 1
    ranked = sorted(pool, key=lambda h: (-counts[h], pool.index(h)))
    return ranked[:HABITS_PER_SEASON]


# ------------------------------------------------------------------ daily actions

def _require_active(conn, user_id):
    s = season_by_phase(conn, "active")
    if not s:
        raise LeagueError("no active season", 409)
    if not _is_participant(conn, s["id"], user_id):
        raise LeagueError("you are not in this season", 403)
    return s


def _today_in(s, now):
    today = local_today(now)
    if not (date.fromisoformat(s["starts_on"]) <= today <= date.fromisoformat(s["ends_on"])):
        raise LeagueError("the season is not running today", 409)
    return today


def check_in(conn, user_id, habit, now=None):
    now = now or utc_now()
    _tx(conn)
    try:
        s = _require_active(conn, user_id)
        today = _today_in(s, now)
        if habit not in season_habits(conn, s["id"]):
            raise LeagueError("this habit is not part of the season")
        row = conn.execute(
            "SELECT * FROM league_checkins WHERE season_id = ? AND user_id = ? AND day = ? AND habit_key = ?",
            (s["id"], user_id, today.isoformat(), habit),
        ).fetchone()
        if row and row["status"] == "capped":
            raise LeagueError("this check-in was voted cap today", 409)
        if row:
            conn.execute("UPDATE league_checkins SET status = 'active', updated_at = ? WHERE id = ?", (iso(now), row["id"]))
            checkin_id = row["id"]
        else:
            checkin_id = conn.execute(
                "INSERT INTO league_checkins(season_id, user_id, day, habit_key, status, created_at, updated_at) VALUES (?,?,?,?, 'active', ?, ?)",
                (s["id"], user_id, today.isoformat(), habit, iso(now), iso(now)),
            ).lastrowid
        conn.commit()
        return checkin_id
    except Exception:
        conn.rollback()
        raise


def uncheck(conn, user_id, habit, now=None):
    """Returns the removed photo path (if any) so the caller can delete the file."""
    now = now or utc_now()
    _tx(conn)
    try:
        s = _require_active(conn, user_id)
        today = _today_in(s, now)
        row = conn.execute(
            "SELECT * FROM league_checkins WHERE season_id = ? AND user_id = ? AND day = ? AND habit_key = ? AND status = 'active'",
            (s["id"], user_id, today.isoformat(), habit),
        ).fetchone()
        if not row:
            conn.commit()
            return None
        if conn.execute("SELECT 1 FROM league_caps WHERE checkin_id = ? AND status = 'open'", (row["id"],)).fetchone():
            raise LeagueError("a cap vote is open on this check-in", 409)
        conn.execute("UPDATE league_checkins SET status = 'unchecked', photo_path = NULL, updated_at = ? WHERE id = ?", (iso(now), row["id"]))
        conn.commit()
        return row["photo_path"]
    except Exception:
        conn.rollback()
        raise


def freeze_today(conn, user_id, now=None):
    now = now or utc_now()
    _tx(conn)
    try:
        s = _require_active(conn, user_id)
        today = _today_in(s, now)
        used = conn.execute("SELECT day FROM league_freezes WHERE season_id = ? AND user_id = ?", (s["id"], user_id)).fetchall()
        if any(r[0] == today.isoformat() for r in used):
            conn.commit()
            return MAX_FREEZES - len(used)
        if len(used) >= MAX_FREEZES:
            raise LeagueError("no freezes left this season", 409)
        conn.execute("INSERT INTO league_freezes(season_id, user_id, day) VALUES (?,?,?)", (s["id"], user_id, today.isoformat()))
        conn.commit()
        return MAX_FREEZES - len(used) - 1
    except Exception:
        conn.rollback()
        raise


def attach_photo(conn, user_id, checkin_id, path, now=None):
    """Store a photo for your own active check-in from today. Returns the old path to delete."""
    now = now or utc_now()
    _tx(conn)
    try:
        row = conn.execute("SELECT c.*, s.phase FROM league_checkins c JOIN league_seasons s ON s.id = c.season_id WHERE c.id = ?", (checkin_id,)).fetchone()
        if not row or row["user_id"] != user_id:
            raise LeagueError("check-in not found", 404)
        if row["phase"] != "active" or row["status"] != "active" or row["day"] != local_today(now).isoformat():
            raise LeagueError("photos can only be added to today's check-ins", 409)
        conn.execute("UPDATE league_checkins SET photo_path = ?, updated_at = ? WHERE id = ?", (path, iso(now), checkin_id))
        conn.commit()
        return row["photo_path"]
    except Exception:
        conn.rollback()
        raise


def photo_path(conn, checkin_id):
    row = conn.execute("SELECT photo_path FROM league_checkins WHERE id = ?", (checkin_id,)).fetchone()
    return row["photo_path"] if row else None


# ------------------------------------------------------------------ call cap

def raise_cap(conn, user_id, checkin_id, now=None):
    now = now or utc_now()
    _tx(conn)
    try:
        row = conn.execute("SELECT * FROM league_checkins WHERE id = ?", (checkin_id,)).fetchone()
        if not row or row["status"] != "active":
            raise LeagueError("check-in not found", 404)
        s = season(conn, row["season_id"])
        if s["phase"] != "active" or not _is_participant(conn, s["id"], user_id):
            raise LeagueError("only players of this season can call cap", 403)
        if row["user_id"] == user_id:
            raise LeagueError("you cannot cap yourself")
        if row["day"] != local_today(now).isoformat():
            raise LeagueError("you can only cap today's check-ins", 409)
        if conn.execute("SELECT 1 FROM league_caps WHERE checkin_id = ?", (checkin_id,)).fetchone():
            raise LeagueError("this check-in was already challenged", 409)
        cap_id = conn.execute(
            "INSERT INTO league_caps(checkin_id, raised_by, created_at, closes_at) VALUES (?,?,?,?)",
            (checkin_id, user_id, iso(now), iso(now + timedelta(minutes=CAP_MINUTES))),
        ).lastrowid
        conn.execute("INSERT INTO league_cap_votes(cap_id, user_id, vote, created_at) VALUES (?,?, 'cap', ?)", (cap_id, user_id, iso(now)))
        conn.commit()
        return cap_id
    except Exception:
        conn.rollback()
        raise


def vote_cap(conn, user_id, cap_id, vote, now=None):
    if vote not in ("real", "cap"):
        raise LeagueError("invalid vote")
    now = now or utc_now()
    _tx(conn)
    try:
        cap = conn.execute(
            "SELECT k.*, c.user_id AS owner_id, c.season_id FROM league_caps k JOIN league_checkins c ON c.id = k.checkin_id WHERE k.id = ?",
            (cap_id,),
        ).fetchone()
        if not cap or cap["status"] != "open" or parse(cap["closes_at"]) <= now:
            raise LeagueError("this vote is closed", 409)
        if cap["owner_id"] == user_id:
            raise LeagueError("you cannot vote on your own check-in")
        if not _is_participant(conn, cap["season_id"], user_id):
            raise LeagueError("only players of this season can vote", 403)
        conn.execute(
            "INSERT INTO league_cap_votes(cap_id, user_id, vote, created_at) VALUES (?,?,?,?) "
            "ON CONFLICT(cap_id, user_id) DO UPDATE SET vote = excluded.vote, created_at = excluded.created_at",
            (cap_id, user_id, vote, iso(now)),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def _close_caps(conn, now, events):
    for cap in conn.execute("SELECT * FROM league_caps WHERE status = 'open'").fetchall():
        if parse(cap["closes_at"]) > now:
            continue
        votes = [r[0] for r in conn.execute("SELECT vote FROM league_cap_votes WHERE cap_id = ?", (cap["id"],))]
        result = "cap" if votes.count("cap") > votes.count("real") else "real"   # tie -> check-in stays
        conn.execute("UPDATE league_caps SET status = 'closed', result = ? WHERE id = ?", (result, cap["id"]))
        if result == "cap":
            conn.execute("UPDATE league_checkins SET status = 'capped', updated_at = ? WHERE id = ?", (iso(now), cap["checkin_id"]))
        events.append({"type": "cap_closed", "cap_id": cap["id"], "result": result})


def _open_caps_in(conn, season_id, first_day, last_day):
    return conn.execute(
        "SELECT 1 FROM league_caps k JOIN league_checkins c ON c.id = k.checkin_id "
        "WHERE k.status = 'open' AND c.season_id = ? AND c.day BETWEEN ? AND ?",
        (season_id, first_day.isoformat(), last_day.isoformat()),
    ).fetchone() is not None


# ------------------------------------------------------------------ duels

def _pair_week(conn, s, week):
    if conn.execute("SELECT 1 FROM league_duels WHERE season_id = ? AND week = ?", (s["id"], week)).fetchone():
        return
    players = participants(conn, s["id"])
    rng = random.Random(f"{s['id']}:{week}")
    byes = {}
    last_opp = {}
    for d in conn.execute("SELECT * FROM league_duels WHERE season_id = ? AND week < ?", (s["id"], week)):
        if d["b_id"] is None:
            byes[d["a_id"]] = byes.get(d["a_id"], 0) + 1
        elif d["week"] == week - 1:
            last_opp[d["a_id"]], last_opp[d["b_id"]] = d["b_id"], d["a_id"]
    pool = list(players)
    rows = []
    if len(pool) % 2:
        rng.shuffle(pool)
        bye = min(pool, key=lambda u: byes.get(u, 0))
        pool.remove(bye)
        rows.append((bye, None))
    best = None
    for _ in range(30):
        rng.shuffle(pool)
        pairs = [(pool[i], pool[i + 1]) for i in range(0, len(pool) - 1, 2)]
        repeats = sum(1 for a, b in pairs if last_opp.get(a) == b)
        if best is None or repeats < best[0]:
            best = (repeats, pairs)
        if repeats == 0:
            break
    rows.extend(best[1] if best else [])
    conn.executemany("INSERT INTO league_duels(season_id, week, a_id, b_id) VALUES (?,?,?,?)", [(s["id"], week, a, b) for a, b in rows])


def _close_week(conn, s, week):
    total = n_days(s)
    _, last = scoring.week_range(week, total)
    players = _players(conn, s)
    habits = season_habits(conn, s["id"])
    for d in conn.execute("SELECT * FROM league_duels WHERE season_id = ? AND week = ? AND status = 'open'", (s["id"], week)).fetchall():
        a_pts = scoring.week_points(*players.get(d["a_id"], ({}, set())), habits, week, total, last)
        if d["b_id"] is None:
            conn.execute("UPDATE league_duels SET a_points = ?, status = 'closed' WHERE id = ?", (a_pts, d["id"]))
            continue
        b_pts = scoring.week_points(*players.get(d["b_id"], ({}, set())), habits, week, total, last)
        winner = d["a_id"] if a_pts > b_pts else d["b_id"] if b_pts > a_pts else None
        conn.execute("UPDATE league_duels SET a_points = ?, b_points = ?, winner_id = ?, status = 'closed' WHERE id = ?", (a_pts, b_pts, winner, d["id"]))


# ------------------------------------------------------------------ season engine

def advance(conn, now=None):
    """Bring every season up to date. Idempotent; safe to call from both processes."""
    now = now or utc_now()
    today = local_today(now)
    events = []
    _tx(conn)
    try:
        # 1. Open sign-up for next month during the last SIGNUP_DAYS days of this month.
        _, _, _, this_last = period_of(today)
        if (this_last - today).days < SIGNUP_DAYS:
            key, label, first, last = period_of(this_last + timedelta(days=1))
            if not conn.execute("SELECT 1 FROM league_seasons WHERE period = ?", (key,)).fetchone():
                conn.execute(
                    "INSERT INTO league_seasons(period, label, phase, starts_on, ends_on, created_at) VALUES (?,?, 'signup', ?, ?, ?)",
                    (key, label, first.isoformat(), last.isoformat(), iso(now)),
                )
                events.append({"type": "signup_open", "period": key})

        # 2. Start seasons whose first day has come.
        for s in conn.execute("SELECT * FROM league_seasons WHERE phase = 'signup' AND starts_on <= ?", (today.isoformat(),)).fetchall():
            if len(participants(conn, s["id"])) < MIN_PLAYERS:
                conn.execute("UPDATE league_seasons SET phase = 'skipped' WHERE id = ?", (s["id"],))
                events.append({"type": "skipped", "season_id": s["id"]})
                continue
            for pos, habit in enumerate(_pick_habits(conn, s["id"])):
                conn.execute("INSERT OR IGNORE INTO league_season_habits(season_id, habit_key, position) VALUES (?,?,?)", (s["id"], habit, pos))
            conn.execute("UPDATE league_seasons SET phase = 'active' WHERE id = ?", (s["id"],))
            _pair_week(conn, season(conn, s["id"]), 1)
            events.append({"type": "kickoff", "season_id": s["id"]})

        # 3. Close caps before closing weeks so their result counts.
        _close_caps(conn, now, events)

        # 4. Close finished weeks, pair the next ones, finish the season.
        for s in conn.execute("SELECT * FROM league_seasons WHERE phase = 'active'").fetchall():
            total = n_days(s)
            for week in range(1, scoring.n_weeks(total) + 1):
                first, last = scoring.week_range(week, total)
                if day_of(s, last) >= today:
                    _pair_week(conn, s, week)
                    break
                if _open_caps_in(conn, s["id"], day_of(s, first), day_of(s, last)):
                    break
                open_duels = conn.execute("SELECT 1 FROM league_duels WHERE season_id = ? AND week = ? AND status = 'open'", (s["id"], week)).fetchone()
                _pair_week(conn, s, week)
                if open_duels or not conn.execute("SELECT 1 FROM league_duels WHERE season_id = ? AND week = ? AND status = 'closed'", (s["id"], week)).fetchone():
                    _close_week(conn, s, week)
                    events.append({"type": "week_closed", "season_id": s["id"], "week": week})
            else:
                _finish(conn, s, now, events)

        # 5. Auto coin flip after the deadline.
        for s in conn.execute("SELECT * FROM league_seasons WHERE phase = 'finished' AND coin_pool IS NOT NULL AND beer_ids IS NULL").fetchall():
            if parse(s["coin_deadline"]) <= now:
                _flip(conn, s, events)
        conn.commit()
        return events
    except Exception:
        conn.rollback()
        raise


def _finish(conn, s, now, events):
    rows = compute_standings(conn, s, n_days(s))
    champions = scoring.top_tied(rows)
    outcome = scoring.last_place_outcome(rows)
    fields = {"phase": "finished", "champion_ids": json.dumps(champions), "beer_kind": outcome["kind"]}
    if outcome["kind"] == "coin":
        fields.update(coin_pool=json.dumps(outcome["ids"]), coin_deadline=iso(now + timedelta(hours=COIN_HOURS)))
    elif outcome["ids"]:
        fields["beer_ids"] = json.dumps(outcome["ids"])
    sets = ", ".join(f"{k} = ?" for k in fields)
    conn.execute(f"UPDATE league_seasons SET {sets} WHERE id = ?", (*fields.values(), s["id"]))
    events.append({"type": "finished", "season_id": s["id"]})


def _flip(conn, s, events):
    pool = _ids(s["coin_pool"])
    loser = secrets.choice(pool)
    conn.execute("UPDATE league_seasons SET beer_ids = ? WHERE id = ?", (json.dumps([loser]), s["id"]))
    events.append({"type": "coin", "season_id": s["id"], "loser": loser})
    return loser


def coin_flip(conn, user_id, season_id, is_admin=False):
    _tx(conn)
    try:
        s = season(conn, season_id)
        if not s or s["phase"] != "finished" or not s["coin_pool"]:
            raise LeagueError("no coin flip for this season", 404)
        if s["beer_ids"]:
            conn.commit()
            return _ids(s["beer_ids"])[0]
        if user_id not in _ids(s["coin_pool"]) and not is_admin:
            raise LeagueError("only the tied players can flip", 403)
        loser = _flip(conn, s, [])
        conn.commit()
        return loser
    except Exception:
        conn.rollback()
        raise


MIN_TRIAL_DAYS = 7


def start_trial(conn, now=None):
    """Admin: open sign-up now for a trial season from tomorrow to the end of this month.

    Normal sign-up for next month still opens in the last days of this month.
    """
    now = now or utc_now()
    today = local_today(now)
    key, label, _, last = period_of(today)
    first = today + timedelta(days=1)
    if (last - first).days + 1 < MIN_TRIAL_DAYS:
        raise LeagueError("too few days left this month; wait for next month's sign-up", 409)
    _tx(conn)
    try:
        if conn.execute("SELECT 1 FROM league_seasons WHERE phase IN ('signup','active')").fetchone():
            raise LeagueError("a season is already open", 409)
        if conn.execute("SELECT 1 FROM league_seasons WHERE period = ?", (key,)).fetchone():
            raise LeagueError("this month already had a season", 409)
        sid = conn.execute(
            "INSERT INTO league_seasons(period, label, phase, starts_on, ends_on, created_at) VALUES (?,?, 'signup', ?, ?, ?)",
            (key, label, first.isoformat(), last.isoformat(), iso(now)),
        ).lastrowid
        conn.commit()
        return sid
    except Exception:
        conn.rollback()
        raise


def remove_participant(conn, season_id, user_id):
    _tx(conn)
    try:
        conn.execute("DELETE FROM league_participants WHERE season_id = ? AND user_id = ?", (season_id, user_id))
        conn.execute("DELETE FROM league_duels WHERE season_id = ? AND status = 'open' AND (a_id = ? OR b_id = ?)", (season_id, user_id, user_id))
        conn.commit()
    except Exception:
        conn.rollback()
        raise


# ------------------------------------------------------------------ announcements

def pending_announcements(conn):
    """Markers that should be posted to the group but were not yet."""
    out = []
    for s in conn.execute("SELECT * FROM league_seasons ORDER BY starts_on DESC LIMIT 3").fetchall():
        done = set(filter(None, s["announced"].split(",")))
        want = []
        if s["phase"] == "signup":
            want.append("signup")
        if s["phase"] == "skipped":
            want.append("skipped")
        if s["phase"] in ("active", "finished"):
            want.append("kickoff")
            weeks = [r[0] for r in conn.execute("SELECT DISTINCT week FROM league_duels WHERE season_id = ? AND status = 'closed' ORDER BY week", (s["id"],))]
            want += [f"week{w}" for w in weeks]
        if s["phase"] == "finished":
            want.append("final")
            if s["coin_pool"] and s["beer_ids"]:
                want.append("coin")
        out += [(s["id"], m) for m in want if m not in done]
    return out


def mark_announced(conn, season_id, marker):
    _tx(conn)
    try:
        row = conn.execute("SELECT announced FROM league_seasons WHERE id = ?", (season_id,)).fetchone()
        markers = set(filter(None, (row["announced"] if row else "").split(",")))
        markers.add(marker)
        conn.execute("UPDATE league_seasons SET announced = ? WHERE id = ?", (",".join(sorted(markers)), season_id))
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def expired_photos(conn, now=None):
    """Photo files of seasons that ended more than PHOTO_KEEP_DAYS ago (paths only)."""
    cutoff = (local_today(now) - timedelta(days=PHOTO_KEEP_DAYS)).isoformat()
    return [dict(r) for r in conn.execute(
        "SELECT c.id, c.photo_path FROM league_checkins c JOIN league_seasons s ON s.id = c.season_id "
        "WHERE c.photo_path IS NOT NULL AND s.ends_on < ?", (cutoff,)
    )]


def forget_photo(conn, checkin_id):
    conn.execute("UPDATE league_checkins SET photo_path = NULL WHERE id = ?", (checkin_id,))
    conn.commit()


# ------------------------------------------------------------------ read model for the Mini App

def _names(conn):
    return {r[0]: r[1] for r in conn.execute("SELECT user_id, full_name FROM members")}


def _habit_meta(conn, keys=None):
    rows = conn.execute("SELECT * FROM league_habits WHERE active = 1 ORDER BY position").fetchall()
    meta = {r["key"]: {"key": r["key"], "name": r["name"], "hint": r["hint"], "icon": r["icon"], "color": r["color"]} for r in rows}
    return [meta[k] for k in keys if k in meta] if keys is not None else list(meta.values())


def _active_view(conn, s, user_id, now):
    today = local_today(now)
    total = n_days(s)
    dn = max(1, min(total, day_no(s, today)))
    habits = season_habits(conn, s["id"])
    players = _players(conn, s)
    names = _names(conn)
    upto = dn if s["phase"] == "active" else total
    rows = scoring.standings(players, habits, upto, _closed_duels(conn, s["id"]), total)
    today_rows = {}
    if s["phase"] == "active":
        for r in conn.execute(
            "SELECT id, user_id, habit_key, photo_path FROM league_checkins WHERE season_id = ? AND day = ? AND status = 'active'",
            (s["id"], today.isoformat()),
        ):
            today_rows.setdefault(r["user_id"], []).append({"checkinId": r["id"], "habit": r["habit_key"], "hasPhoto": bool(r["photo_path"])})
    standings = [{
        "userId": r["user_id"], "name": names.get(r["user_id"], "عضو پیشین"), "points": r["points"],
        "streak": scoring.best_streak(*players[r["user_id"]], habits, dn), "today": len(today_rows.get(r["user_id"], [])),
    } for r in rows]
    joined = user_id in players
    freezes = conn.execute("SELECT day FROM league_freezes WHERE season_id = ? AND user_id = ?", (s["id"], user_id)).fetchall()
    week = scoring.week_of(dn, total)
    duel = None
    if joined and s["phase"] == "active":
        d = conn.execute("SELECT * FROM league_duels WHERE season_id = ? AND week = ? AND (a_id = ? OR b_id = ?)", (s["id"], week, user_id, user_id)).fetchone()
        if d:
            other = d["b_id"] if d["a_id"] == user_id else d["a_id"]
            mine = scoring.week_points(*players[user_id], habits, week, total, dn)
            theirs = scoring.week_points(*players[other], habits, week, total, dn) if other in players else 0
            duel = {"week": week, "opponentId": other, "opponentName": names.get(other) if other else None,
                    "bye": other is None, "myPoints": mine, "theirPoints": theirs,
                    "daysLeft": scoring.week_range(week, total)[1] - dn}
    caps = []
    for k in conn.execute(
        "SELECT k.*, c.user_id AS owner_id, c.habit_key, c.photo_path, c.id AS cid FROM league_caps k "
        "JOIN league_checkins c ON c.id = k.checkin_id WHERE k.status = 'open' AND c.season_id = ?", (s["id"],)
    ):
        votes = {r[0]: r[1] for r in conn.execute("SELECT user_id, vote FROM league_cap_votes WHERE cap_id = ?", (k["id"],))}
        caps.append({"id": k["id"], "checkinId": k["cid"], "ownerId": k["owner_id"], "ownerName": names.get(k["owner_id"]),
                     "raisedBy": k["raised_by"], "raisedByName": names.get(k["raised_by"]), "habit": k["habit_key"],
                     "hasPhoto": bool(k["photo_path"]), "real": list(votes.values()).count("real"),
                     "cap": list(votes.values()).count("cap"), "myVote": votes.get(user_id), "closesAt": k["closes_at"]})
    result = None
    if s["phase"] == "finished":
        result = {"champions": _ids(s["champion_ids"]), "beerKind": s["beer_kind"], "beerIds": _ids(s["beer_ids"]),
                  "coinPool": _ids(s["coin_pool"]), "coinDeadline": s["coin_deadline"]}
    return {
        "id": s["id"], "period": s["period"], "label": s["label"], "phase": s["phase"],
        "startsOn": s["starts_on"], "endsOn": s["ends_on"], "day": dn, "days": total, "week": week,
        "doublePoints": week == scoring.n_weeks(total), "habits": _habit_meta(conn, habits),
        "standings": standings, "todayCheckins": today_rows, "joined": joined,
        "me": {"today": today_rows.get(user_id, []), "freezesLeft": MAX_FREEZES - len(freezes),
               "frozenToday": any(r[0] == today.isoformat() for r in freezes)} if joined else None,
        "duel": duel, "caps": caps, "result": result,
    }


FEED_DAYS = 4


def feed(conn, before=None, days=FEED_DAYS, now=None):
    """What everyone ticked in the current (or last) season, newest day first, a few days per page.

    {"seasonId", "days": [{"day", "entries": [{"userId", "name", "items": [{checkinId, habit,
    hasPhoto, status, time}]}]}], "more": bool}. `before` (YYYY-MM-DD) pages to older days."""
    now = now or utc_now()
    s = conn.execute(
        "SELECT * FROM league_seasons WHERE phase IN ('active','finished') ORDER BY starts_on DESC LIMIT 1"
    ).fetchone()
    if not s:
        return {"seasonId": None, "days": [], "more": False}
    first = date.fromisoformat(s["starts_on"])
    last = min(local_today(now), date.fromisoformat(s["ends_on"]))
    if before:
        try:
            last = min(last, date.fromisoformat(before) - timedelta(days=1))
        except ValueError:
            pass
    start = max(first, last - timedelta(days=days - 1))
    if last < first:
        return {"seasonId": s["id"], "days": [], "more": False}
    names = _names(conn)
    rows = conn.execute(
        "SELECT id, user_id, day, habit_key, photo_path, status, created_at FROM league_checkins "
        "WHERE season_id = ? AND day BETWEEN ? AND ? AND status IN ('active','capped') ORDER BY created_at",
        (s["id"], start.isoformat(), last.isoformat()),
    ).fetchall()
    by_day = {}
    for r in rows:
        people = by_day.setdefault(r["day"], {})
        person = people.setdefault(r["user_id"], {"userId": r["user_id"], "name": names.get(r["user_id"], "عضو پیشین"), "items": []})
        person["items"].append({"checkinId": r["id"], "habit": r["habit_key"], "hasPhoto": bool(r["photo_path"]),
                                "status": r["status"], "time": r["created_at"]})
    out, d = [], last
    while d >= start:
        people = list(by_day.get(d.isoformat(), {}).values())
        # most active first, then whoever started earliest
        people.sort(key=lambda p: (-len([i for i in p["items"] if i["status"] == "active"]), p["items"][0]["time"]))
        out.append({"day": d.isoformat(), "entries": people})
        d -= timedelta(days=1)
    return {"seasonId": s["id"], "days": out, "more": start > first}


def state(conn, user_id, now=None):
    now = now or utc_now()
    names = _names(conn)
    current = conn.execute(
        "SELECT * FROM league_seasons WHERE phase IN ('active','finished') ORDER BY starts_on DESC LIMIT 1"
    ).fetchone()
    signup = season_by_phase(conn, "signup")
    sign = None
    if signup:
        votes = conn.execute("SELECT user_id, habit_key FROM league_habit_votes WHERE season_id = ?", (signup["id"],)).fetchall()
        tally = {}
        for v in votes:
            tally[v["habit_key"]] = tally.get(v["habit_key"], 0) + 1
        people = participants(conn, signup["id"])
        sign = {"id": signup["id"], "label": signup["label"], "startsOn": signup["starts_on"],
                "participants": [{"userId": u, "name": names.get(u)} for u in people],
                "joined": user_id in people, "myVotes": [v["habit_key"] for v in votes if v["user_id"] == user_id],
                "tally": tally, "minPlayers": MIN_PLAYERS}
    hall = [{"label": h["label"], "champions": [names.get(u, "عضو پیشین") for u in _ids(h["champion_ids"])],
             "beer": [names.get(u, "عضو پیشین") for u in _ids(h["beer_ids"])], "beerKind": h["beer_kind"]}
            for h in conn.execute("SELECT * FROM league_seasons WHERE phase = 'finished' ORDER BY starts_on DESC LIMIT 12")]
    # Right after a month ends the next season is already active; keep last month's result
    # visible for a week so people still see the champion / beer card.
    recent = None
    if current and current["phase"] == "active":
        last = conn.execute(
            "SELECT * FROM league_seasons WHERE phase = 'finished' AND ends_on >= ? ORDER BY starts_on DESC LIMIT 1",
            ((local_today(now) - timedelta(days=7)).isoformat(),),
        ).fetchone()
        recent = _active_view(conn, last, user_id, now) if last else None
    # when the next sign-up opens (the last SIGNUP_DAYS days of a month), for the empty state
    today = local_today(now)
    _, _, _, this_last = period_of(today)
    opens = this_last - timedelta(days=SIGNUP_DAYS - 1)
    if opens <= today:
        _, _, _, this_last = period_of(this_last + timedelta(days=1))
        opens = this_last - timedelta(days=SIGNUP_DAYS - 1)
    next_signup = {"opensOn": opens.isoformat(), "daysLeft": (opens - today).days,
                   "label": period_of(this_last + timedelta(days=1))[1]}
    return {
        "today": today.isoformat(), "timezone": str(TZ), "nextSignup": next_signup,
        "season": _active_view(conn, current, user_id, now) if current else None,
        "recent": recent,
        "signup": sign, "habitPool": _habit_meta(conn), "hall": hall,
        "rules": {"habitPoints": scoring.HABIT_POINTS, "streakMax": scoring.STREAK_BONUS_MAX, "perfectDay": scoring.PERFECT_DAY_BONUS,
                  "duelWin": scoring.DUEL_WIN, "duelDraw": scoring.DUEL_DRAW, "freezes": MAX_FREEZES, "capMinutes": CAP_MINUTES,
                  "minPlayers": MIN_PLAYERS},
    }
