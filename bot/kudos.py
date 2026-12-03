"""Member-to-member +1 ("امتیاز مثبت") from the Mini App.

Stored as ordinary `points` rows (type 'plus', delta +1) so the existing
scoring rules apply unchanged: 5 pluses erase a strike, 3 erase a warning.
Limits keep it honest: one +1 per giver per day (league time zone) and the
same giver -> target at most once every 7 days. A reason is required.
"""
from datetime import datetime, time, timedelta, timezone

import league

REASON_MIN, REASON_MAX = 2, 300
DAILY_LIMIT = 1
SAME_TARGET_DAYS = 7


class KudosError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _local_day_start(now):
    day = now.astimezone(league.TZ).date()
    return datetime.combine(day, time(0), tzinfo=league.TZ).astimezone(timezone.utc)


def _iso(value):
    return value.astimezone(timezone.utc).isoformat(timespec="seconds")


def given_today(conn, giver_id, now=None):
    now = now or league.utc_now()
    return conn.execute(
        "SELECT COUNT(*) FROM points WHERE type = 'plus' AND admin_id = ? AND reason IS NOT NULL "
        "AND chat_id = 0 AND created_at >= ?",
        (giver_id, _iso(_local_day_start(now))),
    ).fetchone()[0]


def give(conn, giver_id, giver_name, target_id, reason, now=None):
    now = now or league.utc_now()
    reason = (reason or "").strip()
    if not (REASON_MIN <= len(reason) <= REASON_MAX):
        raise KudosError("reason must be 2..300 characters")
    if target_id == giver_id:
        raise KudosError("you cannot give yourself a plus")
    conn.execute("BEGIN IMMEDIATE")
    try:
        target = conn.execute("SELECT full_name FROM members WHERE user_id = ?", (target_id,)).fetchone()
        if not target:
            raise KudosError("member not found", 404)
        if given_today(conn, giver_id, now) >= DAILY_LIMIT:
            raise KudosError("you already gave a plus today", 429)
        recent = conn.execute(
            "SELECT 1 FROM points WHERE type = 'plus' AND admin_id = ? AND target_id = ? AND chat_id = 0 "
            "AND reason IS NOT NULL AND created_at >= ?",
            (giver_id, target_id, _iso(now - timedelta(days=SAME_TARGET_DAYS))),
        ).fetchone()
        if recent:
            raise KudosError("you gave this member a plus in the last 7 days", 429)
        cur = conn.execute(
            """INSERT INTO points(target_id, target_name, chat_id, admin_id, admin_name, type, delta, reason, created_at)
               VALUES (?, ?, 0, ?, ?, 'plus', 1, ?, ?)""",
            (target_id, target[0], giver_id, giver_name, reason, _iso(now)),
        )
        conn.commit()
        return cur.lastrowid
    except Exception:
        conn.rollback()
        raise


def feed(conn, limit=30):
    """Recent pluses from any source (bot admins or members), newest first."""
    rows = conn.execute(
        "SELECT id, target_id, target_name, admin_id, admin_name, reason, created_at, chat_id "
        "FROM points WHERE type = 'plus' ORDER BY id DESC LIMIT ?", (limit,),
    ).fetchall()
    return [{
        "id": r[0], "targetId": r[1], "targetName": r[2], "giverId": r[3], "giverName": r[4],
        "reason": r[5], "createdAt": r[6], "fromApp": r[7] == 0,
    } for r in rows]


def unannounced(conn, after_id):
    return conn.execute(
        "SELECT id, target_name, admin_name, reason FROM points WHERE type = 'plus' AND chat_id = 0 "
        "AND reason IS NOT NULL AND id > ? ORDER BY id", (after_id,),
    ).fetchall()
