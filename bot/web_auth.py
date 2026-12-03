"""Sign-in for the home-screen (PWA) version of the Mini App, confirmed inside the bot.

Outside Telegram there is no initData, so the app signs in like a TV "device code":
  1. The app calls start(): it gets a public `code` (goes in the t.me deep link) and a
     private `secret` (stays in the app).
  2. The user opens t.me/<bot>?start=login_<code> and presses the confirm button.
     The bot calls approve() with the Telegram user who pressed it.
  3. The app calls poll(code, secret). Once approved it receives a session token.

Only SHA-256 hashes of codes, secrets and tokens are stored. Codes expire quickly and are
single-use; sessions expire after SESSION_DAYS without use. The bot and the API are
separate processes, so this shared SQLite file is how they talk.
"""
import hashlib
import hmac
import json
import secrets
from datetime import datetime, timedelta, timezone

LOGIN_MINUTES = 5
SESSION_DAYS = 120
CODE_PREFIX = "login_"
CALLBACK_RE = r"^weblogin:(ok|no):[A-Za-z0-9_-]{16,40}$"

SCHEMA = """
CREATE TABLE IF NOT EXISTS web_logins (
    code_hash   TEXT PRIMARY KEY,
    secret_hash TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | denied
    user_json   TEXT
);
CREATE TABLE IF NOT EXISTS web_sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL,
    user_json   TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    last_seen   TEXT NOT NULL,
    expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_web_sessions_user ON web_sessions(user_id);
"""


class AuthError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _utc():
    return datetime.now(timezone.utc).replace(microsecond=0)


def _iso(dt):
    return dt.isoformat()


def _hash(value):
    return hashlib.sha256(value.encode()).hexdigest()


def ensure_schema(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def _user_dict(user):
    """Normalise a Telegram user (dict or telegram.User) to the shape the API uses."""
    get = (lambda k: user.get(k)) if isinstance(user, dict) else (lambda k: getattr(user, k, None))
    return {
        "id": int(get("id")),
        "first_name": get("first_name") or "",
        "last_name": get("last_name") or "",
        "username": (get("username") or "").lower() or None,
    }


def start(conn):
    """New pending login. Returns (code, secret)."""
    now = _utc()
    code, secret = secrets.token_urlsafe(18), secrets.token_urlsafe(32)
    with conn:
        conn.execute("DELETE FROM web_logins WHERE expires_at < ?", (_iso(now),))
        conn.execute("DELETE FROM web_sessions WHERE expires_at < ?", (_iso(now),))
        conn.execute(
            "INSERT INTO web_logins(code_hash, secret_hash, created_at, expires_at) VALUES (?,?,?,?)",
            (_hash(code), _hash(secret), _iso(now), _iso(now + timedelta(minutes=LOGIN_MINUTES))),
        )
    return code, secret


def pending(conn, code):
    """True if `code` is a live, unanswered login (the bot checks before showing buttons)."""
    row = conn.execute("SELECT status, expires_at FROM web_logins WHERE code_hash = ?", (_hash(code),)).fetchone()
    return bool(row) and row[0] == "pending" and row[1] >= _iso(_utc())


def answer(conn, code, user, approve):
    """Record the bot user's answer. Returns False if the code is unknown, used or expired."""
    status = "approved" if approve else "denied"
    with conn:
        cur = conn.execute(
            "UPDATE web_logins SET status = ?, user_json = ? WHERE code_hash = ? AND status = 'pending' AND expires_at >= ?",
            (status, json.dumps(_user_dict(user)) if approve else None, _hash(code), _iso(_utc())),
        )
    return cur.rowcount == 1


def poll(conn, code, secret):
    """('pending', None) | ('approved', {"token", "user"}) — raises AuthError otherwise.

    An approved login is consumed by the first successful poll."""
    if not isinstance(code, str) or not isinstance(secret, str) or not code or not secret:
        raise AuthError("code and secret required")
    now = _utc()
    conn.execute("BEGIN IMMEDIATE")
    try:
        row = conn.execute(
            "SELECT secret_hash, expires_at, status, user_json FROM web_logins WHERE code_hash = ?", (_hash(code),)
        ).fetchone()
        if not row or not hmac.compare_digest(row[0], _hash(secret)):
            raise AuthError("login not found", 404)
        if row[2] == "denied":
            conn.execute("DELETE FROM web_logins WHERE code_hash = ?", (_hash(code),))
            conn.commit()
            raise AuthError("login denied", 403)
        if row[1] < _iso(now):
            conn.execute("DELETE FROM web_logins WHERE code_hash = ?", (_hash(code),))
            conn.commit()
            raise AuthError("login expired", 410)
        if row[2] != "approved":
            conn.rollback()
            return "pending", None
        user = json.loads(row[3])
        token = secrets.token_urlsafe(32)
        conn.execute("DELETE FROM web_logins WHERE code_hash = ?", (_hash(code),))
        conn.execute(
            "INSERT INTO web_sessions(token_hash, user_id, user_json, created_at, last_seen, expires_at) VALUES (?,?,?,?,?,?)",
            (_hash(token), user["id"], json.dumps(user), _iso(now), _iso(now), _iso(now + timedelta(days=SESSION_DAYS))),
        )
        conn.commit()
        return "approved", {"token": token, "user": user}
    except Exception:
        conn.rollback()
        raise


def session_user(conn, token):
    """The user for a live session token, sliding its expiry forward; None if invalid."""
    if not token or not isinstance(token, str) or len(token) > 128:
        return None
    now = _utc()
    row = conn.execute(
        "SELECT user_json, expires_at, last_seen FROM web_sessions WHERE token_hash = ?", (_hash(token),)
    ).fetchone()
    if not row or row[1] < _iso(now):
        return None
    if row[2] < _iso(now - timedelta(hours=12)):   # avoid a write on every request
        with conn:
            conn.execute(
                "UPDATE web_sessions SET last_seen = ?, expires_at = ? WHERE token_hash = ?",
                (_iso(now), _iso(now + timedelta(days=SESSION_DAYS)), _hash(token)),
            )
    return json.loads(row[0])


def logout(conn, token):
    with conn:
        conn.execute("DELETE FROM web_sessions WHERE token_hash = ?", (_hash(token or ""),))
