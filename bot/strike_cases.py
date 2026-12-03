"""Shared, atomic strike voting for the Telegram bot and Mini App.

Callers serialize use of their own SQLite connection. BEGIN IMMEDIATE also
serializes the bot and API processes, so a case can affect the ledger once.
"""
from datetime import datetime, timedelta, timezone
import sqlite3


class CaseError(ValueError):
    def __init__(self, message, status=400, case_id=None):
        super().__init__(message)
        self.status = status
        self.case_id = case_id


def utc_now():
    return datetime.now(timezone.utc)


def parse_time(value):
    value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def timestamp(value=None):
    return (value or utc_now()).astimezone(timezone.utc).isoformat(timespec="seconds")


# Voting lengths a case can be opened with from the app (minutes). The bot's own cases use 5.
CASE_MINUTES = (5, 15, 60, 180, 1440)


def ensure_schema(conn):
    """Columns added after the first release: `strike_votes.appeal_of` marks an appeal of an
    earlier case, and `points.case_id` remembers which case created a strike so an appeal can
    remove exactly that one. Safe to run from the bot and the API at the same time."""
    for table, column in (("strike_votes", "appeal_of"), ("points", "case_id")):
        cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        if cols and column not in cols:
            try:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} INTEGER")
            except sqlite3.OperationalError as error:   # the other process added it first
                if "duplicate column" not in str(error):
                    raise
    conn.commit()


def _has_column(conn, table, column):
    return column in {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}


def create_appeal(conn, case_id, proposer_id, proposer_name, reason, now=None, closes_at=None):
    """Open a vote to remove the strike a finished case gave. Anyone registered may ask,
    including the person who got the strike (they still can't vote on it). One appeal per case."""
    now = now or utc_now()
    conn.execute("BEGIN IMMEDIATE")
    try:
        orig = conn.execute("SELECT * FROM strike_votes WHERE id = ?", (case_id,)).fetchone()
        if not orig:
            raise CaseError("case not found", 404)
        if orig["status"] != "closed" or orig["winner"] != "strike" or orig["appeal_of"]:
            raise CaseError("only a case that gave a strike can be appealed", 409)
        prior = conn.execute("SELECT id FROM strike_votes WHERE appeal_of = ?", (case_id,)).fetchone()
        if prior:
            raise CaseError("case already appealed", 409, prior["id"])
        existing = conn.execute(
            "SELECT id FROM strike_votes WHERE chat_id = 0 AND target_id = ? AND status = 'open'",
            (orig["target_id"],),
        ).fetchone()
        if existing:
            raise CaseError("open vote already exists", 409, existing["id"])
        if not conn.execute("SELECT 1 FROM points WHERE target_id = ? AND type = 'strike'", (orig["target_id"],)).fetchone():
            raise CaseError("no strike to remove", 409)
        target = conn.execute("SELECT full_name FROM members WHERE user_id = ?", (orig["target_id"],)).fetchone()
        cur = conn.execute(
            """INSERT INTO strike_votes(chat_id, target_id, target_name, proposer_id, proposer_name,
                   reason, status, created_at, closes_at, appeal_of)
               VALUES (0, ?, ?, ?, ?, ?, 'open', ?, ?, ?)""",
            (orig["target_id"], target["full_name"] if target else orig["target_name"], proposer_id,
             proposer_name, reason, timestamp(now),
             timestamp(parse_time(closes_at)) if closes_at else timestamp(now + timedelta(minutes=5)), case_id),
        )
        conn.commit()
        return cur.lastrowid
    except Exception:
        conn.rollback()
        raise


def create_case(conn, chat_id, target_id, proposer_id, proposer_name, reason, now=None, closes_at=None):
    now = now or utc_now()
    conn.execute("BEGIN IMMEDIATE")
    try:
        target = conn.execute("SELECT full_name FROM members WHERE user_id = ?", (target_id,)).fetchone()
        if not target:
            raise CaseError("member not found", 404)
        if target_id == proposer_id:
            raise CaseError("cannot create a case about yourself")
        existing = conn.execute(
            "SELECT id FROM strike_votes WHERE chat_id = ? AND target_id = ? AND status = 'open'",
            (chat_id, target_id),
        ).fetchone()
        if existing:
            raise CaseError("open vote already exists", 409, existing["id"])
        cur = conn.execute(
            """INSERT INTO strike_votes(chat_id, target_id, target_name, proposer_id,
                   proposer_name, reason, status, created_at, closes_at)
               VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)""",
            (chat_id, target_id, target["full_name"], proposer_id, proposer_name, reason,
             timestamp(now), timestamp(parse_time(closes_at)) if closes_at else timestamp(now + timedelta(minutes=5))),
        )
        conn.commit()
        return cur.lastrowid
    except Exception:
        conn.rollback()
        raise


def cast_vote(conn, case_id, user_id, user_name, vote, now=None):
    if vote not in ("strike", "clear"):
        raise CaseError("invalid vote")
    now = now or utc_now()
    conn.execute("BEGIN IMMEDIATE")
    try:
        case = conn.execute("SELECT * FROM strike_votes WHERE id = ?", (case_id,)).fetchone()
        if not case or case["status"] != "open":
            raise CaseError("vote not found or closed", 404)
        if parse_time(case["closes_at"]) <= now:
            raise CaseError("voting has ended", 409)
        if user_id == case["target_id"]:
            raise CaseError("cannot vote on own vote", 403)
        conn.execute(
            """INSERT INTO strike_vote_votes(strike_id, user_id, user_name, vote, created_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(strike_id, user_id) DO UPDATE SET
                   vote = excluded.vote, user_name = excluded.user_name,
                   created_at = excluded.created_at""",
            (case_id, user_id, user_name, vote, timestamp(now)),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def finish_case(conn, case_id, now=None):
    """Close a due case and apply its existing strike/forgiveness rules once."""
    now = now or utc_now()
    conn.execute("BEGIN IMMEDIATE")
    try:
        case = conn.execute("SELECT * FROM strike_votes WHERE id = ?", (case_id,)).fetchone()
        if not case or case["status"] != "open" or parse_time(case["closes_at"]) > now:
            conn.commit()
            return None
        counts = {r["vote"]: r["c"] for r in conn.execute(
            "SELECT vote, COUNT(*) AS c FROM strike_vote_votes WHERE strike_id = ? GROUP BY vote",
            (case_id,),
        )}
        strikes, clears = counts.get("strike", 0), counts.get("clear", 0)
        appeal_of = case["appeal_of"] if "appeal_of" in case.keys() else None
        linked = _has_column(conn, "points", "case_id")
        if appeal_of:
            # Appeal: "clear" = remove the strike, "strike" = keep it. Removing needs a real
            # majority; a tie or silence keeps the original verdict.
            winner = "no_vote" if not strikes + clears else "clear" if clears > strikes else "strike"
            if winner == "clear":
                removed = 0
                if linked:
                    removed = conn.execute(
                        "DELETE FROM points WHERE id = (SELECT id FROM points WHERE case_id = ? "
                        "AND type = 'strike' LIMIT 1)", (appeal_of,),
                    ).rowcount
                if not removed and linked:
                    # Strike from before cases were linked: the unlinked strike recorded closest
                    # to when the original case closed is the one it gave.
                    orig = conn.execute("SELECT closes_at FROM strike_votes WHERE id = ?", (appeal_of,)).fetchone()
                    removed = conn.execute(
                        "DELETE FROM points WHERE id = (SELECT id FROM points WHERE target_id = ? AND type = 'strike' "
                        "AND case_id IS NULL ORDER BY ABS(julianday(created_at) - julianday(?)) LIMIT 1)",
                        (case["target_id"], orig["closes_at"] if orig else timestamp(now)),
                    ).rowcount
                if not removed:   # that strike was already forgiven or cleared: take the latest one
                    conn.execute(
                        "DELETE FROM points WHERE id = (SELECT id FROM points WHERE target_id = ? "
                        "AND type = 'strike' ORDER BY id DESC LIMIT 1)", (case["target_id"],),
                    )
            conn.execute("UPDATE strike_votes SET status = 'closed', winner = ? WHERE id = ?", (winner, case_id))
            conn.commit()
            return {"case": dict(case), "winner": winner, "strikes": strikes,
                    "clears": clears, "voters": strikes + clears}
        # Preserve the existing tie rule when votes exist. Silence is no verdict.
        winner = "no_vote" if not strikes + clears else "strike" if strikes >= clears else "clear"
        if winner == "strike":
            conn.execute(
                f"""INSERT INTO points(target_id, target_name, chat_id, admin_id,
                       admin_name, type, delta, reason, created_at{', case_id' if linked else ''})
                   VALUES (?, ?, ?, ?, ?, 'strike', -3, ?, ?{', ?' if linked else ''})""",
                (case["target_id"], case["target_name"], case["chat_id"], case["proposer_id"],
                 case["proposer_name"], case["reason"], timestamp(now), *([case_id] if linked else [])),
            )
        elif winner == "clear":
            conn.execute(
                "DELETE FROM points WHERE id = (SELECT id FROM points WHERE target_id = ? "
                "AND type = 'strike' ORDER BY id DESC LIMIT 1)", (case["target_id"],),
            )
        conn.execute("UPDATE strike_votes SET status = 'closed', winner = ? WHERE id = ?",
                     (winner, case_id))
        conn.commit()
        return {"case": dict(case), "winner": winner, "strikes": strikes,
                "clears": clears, "voters": strikes + clears}
    except Exception:
        conn.rollback()
        raise
