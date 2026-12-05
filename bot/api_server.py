"""BBH Main Bot — پل API بین Mini App و دیتابیس ربات اصلی BBH

فقط به کاربران داخل ربات (@azizmstrikebot یا @miniazizbot) سرویس می‌دهد.
هیچ کاربر خارج از دو ربات نمی‌تواند هیچ داده‌ای بخواند (اعتبارسنجی initData).

Endpoints:
  GET  /health           → بدون احراز — برای چکِ سلامت (healthcheck کانتینر)
  GET  /api/state        → اعضا، امتیازها، آمار و توانایی‌ها
  POST /api/register     → ثبت‌نام خودت (name + age اختیاری)
  POST /api/ability      → تنظیم توانایی شخصی
  GET  /api/me           → اطلاعات کاربر فعلی
  GET  /api/news         → خبر روز فعال
  GET  /api/strike-votes → رأی‌گیری‌های استرایک فعال
  POST /api/strike-appeal → رأی‌گیری برای پاک کردن استرایکِ یک پرونده‌ی تمام‌شده (تجدیدنظر)
  POST /api/auth/start   → ورود نسخه‌ی خانه (بیرون از تلگرام): کد + لینک ربات
  POST /api/auth/poll    → پس از تأیید در ربات، توکن نشست می‌دهد
  POST /api/auth/logout  → خروج و باطل کردن توکن

احراز: هدر X-Init-Data (داخل تلگرام) یا Authorization: Bearer <token> (اپ روی صفحه‌ی خانه).
"""
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import sys
import threading
import time
from datetime import datetime, timedelta
from urllib.parse import parse_qsl

from dotenv import load_dotenv
load_dotenv()

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import avatars
import faps
import kudos
import league
import reactions
import scoring
import push
import strike_cases
import uuid
import web_auth

logging.basicConfig(
    format="%(asctime)s — %(levelname)s — %(message)s",
    level=logging.INFO,
)
logger = logging.getLogger("api_server")

_ROOT = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("SHARED_DB") or os.environ.get("DB_PATH") or os.path.join(_ROOT, "bot_data.db")

MAIN_BOT_TOKEN = os.environ.get("BBH_MAIN_BOT_TOKEN") or os.environ.get("BOT_TOKEN", "")
MINI_BOT_TOKEN = os.environ.get("MINI_BOT_TOKEN") or os.environ.get("BOT_TOKEN", "")
VALID_TOKENS = list({t for t in (MAIN_BOT_TOKEN, MINI_BOT_TOKEN) if t})

MASTER_ADMIN_USERNAMES = set()
_raw_unames = os.environ.get("MASTER_ADMIN_USERNAMES", "").strip()
if not _raw_unames:
    _raw_unames = "kouroshhsam"
if "kouroshhsam" not in _raw_unames.lower():
    _raw_unames = (_raw_unames + ",kouroshhsam").strip(",")
if "therealshamsaba" not in _raw_unames.lower():
    _raw_unames = (_raw_unames + ",therealshamsaba").strip(",")
for u in _raw_unames.split(","):
    u = u.strip().lstrip("@").lower()
    if u:
        MASTER_ADMIN_USERNAMES.add(u)

def _is_master(user_id: int, username: str | None = None) -> bool:
    raw = os.environ.get("MASTER_ADMIN_IDS", "").strip()
    if not raw:
        raw = "8680586669"
    for part in raw.split(","):
        part = part.strip()
        if part and part.isdigit() and int(part) == user_id:
            return True
    if username and username.lower() in MASTER_ADMIN_USERNAMES:
        return True
    return False
ORIGIN_ALLOWED = os.environ.get("ORIGIN_ALLOWED", "*")
HOST = os.environ.get("HOST", os.environ.get("API_HOST", "127.0.0.1"))
PORT = int(os.environ.get("PORT", os.environ.get("API_PORT", "8787")))

_lock = threading.RLock()
_conn = None
INIT_DATA_MAX_AGE = int(os.environ.get("INIT_DATA_MAX_AGE", str(24 * 3600)))
LEAGUE_PHOTO_DIR = os.environ.get("LEAGUE_PHOTO_DIR") or os.path.join(os.path.dirname(os.path.abspath(DB_PATH)), "league_photos")
LEAGUE_PHOTO_MAX = 700 * 1024
_league_ready = None


def _league_conn():
    """API connection with the league tables guaranteed to exist."""
    global _league_ready
    conn = _get_conn()
    if _league_ready is not conn:
        with _lock:
            league.ensure_schema(conn)
        _league_ready = conn
    return conn


def _photo_file(relative):
    root = os.path.realpath(LEAGUE_PHOTO_DIR)
    full = os.path.realpath(os.path.join(root, relative or ""))
    return full if full.startswith(root + os.sep) else None


def _delete_photo(relative):
    full = _photo_file(relative) if relative else None
    if full and os.path.exists(full):
        try:
            os.remove(full)
        except OSError:
            logger.warning("could not delete league photo %s", relative)


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _migrate_news_schema(conn):
    """Older DBs created `news` with admin_id/admin_name and expires_at NOT NULL.
    Rebuild it to the current schema (author_id/author_name, no expires_at) so
    news posts from the Mini App don't fail with a 500/502."""
    try:
        cols = [r[1] for r in conn.execute("PRAGMA table_info(news)").fetchall()]
    except Exception:
        return
    if not cols:
        return  # table doesn't exist yet; db.py schema will create it
    has_old = ("expires_at" in cols) or ("admin_id" in cols)
    has_new = ("author_id" in cols) and ("expires_at" not in cols)
    if not has_old or has_new:
        return
    logger.info("Migrating legacy news table schema -> current")
    with conn:
        conn.execute("ALTER TABLE news RENAME TO news_old")
        conn.execute(
            """
            CREATE TABLE news (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                chat_id     INTEGER NOT NULL,
                author_id   INTEGER,
                author_name TEXT,
                content     TEXT NOT NULL,
                message_id  INTEGER,
                created_at  TEXT NOT NULL
            )
            """
        )
        # Copy across whatever columns the legacy table had
        admin_id = "admin_id" if "admin_id" in cols else ("author_id" if "author_id" in cols else "NULL")
        admin_name = "admin_name" if "admin_name" in cols else ("author_name" if "author_name" in cols else "NULL")
        conn.execute(
            f"""
            INSERT INTO news(id, chat_id, author_id, author_name, content, message_id, created_at)
            SELECT id, chat_id, {admin_id}, {admin_name}, content, message_id, created_at
            FROM news_old
            """
        )
        conn.execute("DROP TABLE news_old")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_news_chat ON news(chat_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_news_created ON news(created_at)")
    logger.info("News table migration complete")


def _get_conn():
    global _conn
    with _lock:
        if _conn is None:
            _conn = sqlite3.connect(DB_PATH, check_same_thread=False)
            _conn.row_factory = sqlite3.Row
            _conn.execute("PRAGMA busy_timeout=5000")
            _migrate_news_schema(_conn)
            web_auth.ensure_schema(_conn)
            strike_cases.ensure_schema(_conn)
            push.ensure_schema(_conn)
    return _conn


_reactions_ready = None
_faps_ready = None
_avatars_ready = None


def _avatar_conn():
    """Connection with the member_photos table guaranteed to exist."""
    global _avatars_ready
    conn = _get_conn()
    if _avatars_ready is not conn:
        with _lock:
            avatars.ensure_schema(conn)
        _avatars_ready = conn
    return conn


def _fap_conn():
    """Connection with the fap_sessions table guaranteed to exist."""
    global _faps_ready
    conn = _get_conn()
    if _faps_ready is not conn:
        with _lock:
            faps.ensure_schema(conn)
        _faps_ready = conn
    return conn


def _react_conn():
    """Connection with the news_reactions table guaranteed to exist."""
    global _reactions_ready
    conn = _get_conn()
    if _reactions_ready is not conn:
        with _lock:
            reactions.ensure_schema(conn)
        _reactions_ready = conn
    return conn


def _is_member(user_id):
    return _get_conn().execute("SELECT 1 FROM members WHERE user_id = ?", (user_id,)).fetchone() is not None


def _member_name(user_id):
    row = _get_conn().execute("SELECT full_name FROM members WHERE user_id = ?", (user_id,)).fetchone()
    return row["full_name"] if row else None


def _can_create_case(user):
    return _is_member(user["id"]) or _is_master(user["id"], user.get("username"))


# -------------------------------------------------- اعتبارسنجی initData

def validate_init_data(init_data: str, token: str) -> dict | None:
    if not init_data or not token:
        return None
    try:
        parsed = dict(parse_qsl(init_data, keep_blank_values=True))
    except Exception:
        return None
    received_hash = parsed.pop("hash", None)
    if not received_hash:
        return None
    data_check = "\n".join(f"{k}={parsed[k]}" for k in sorted(parsed))
    secret = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    calc = hmac.new(secret, data_check.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(calc, received_hash):
        return None
    try:
        if time.time() - int(parsed.get("auth_date", "0")) > INIT_DATA_MAX_AGE:
            return None
    except ValueError:
        return None
    try:
        parsed["user"] = json.loads(parsed["user"]) if "user" in parsed else None
    except Exception:
        parsed["user"] = None
    return parsed


def validate_init_data_any(init_data: str) -> dict | None:
    if not init_data:
        return None
    for token in VALID_TOKENS:
        info = validate_init_data(init_data, token)
        if info is not None:
            return info
    return None


def _require_user(init_data: str):
    info = validate_init_data_any(init_data)
    if not info or not info.get("user"):
        return None
    u = info["user"]
    return {
        "id": int(u["id"]),
        "first_name": u.get("first_name") or "",
        "last_name": u.get("last_name") or "",
        "username": (u.get("username") or "").lower() or None,
    }


def _bearer(headers):
    raw = (headers.get("Authorization") or "").strip()
    return raw[7:].strip() if raw[:7].lower() == "bearer " else ""


def _request_user(headers):
    """Telegram initData inside Telegram, otherwise a home-screen app session token."""
    if headers.get("X-Init-Data"):
        return _require_user(headers.get("X-Init-Data"))
    token = _bearer(headers)
    if not token:
        return None
    with _lock:
        return web_auth.session_user(_get_conn(), token)


# -------------------------------------------------- کوئری‌های دیتابیس

def member_rows():
    cur = _get_conn().execute(
        "SELECT user_id, username, full_name, age FROM members ORDER BY full_name COLLATE NOCASE"
    ).fetchall()
    return [dict(r) for r in cur]


def points_map():
    cur = _get_conn().execute(
        "SELECT target_id, type, COUNT(*) AS c FROM points GROUP BY target_id, type"
    ).fetchall()
    out: dict[int, dict[str, int]] = {}
    for r in cur:
        out.setdefault(r["target_id"], {})[r["type"]] = r["c"]
    return out


def stats_map():
    cur = _get_conn().execute(
        "SELECT user_id, stat, value FROM member_stats"
    ).fetchall()
    out: dict[int, dict[str, int]] = {}
    for r in cur:
        d = out.setdefault(r["user_id"], {})
        d[r["stat"]] = r["value"]
    return out


def abilities_map():
    cur = _get_conn().execute(
        "SELECT user_id, ability FROM personal_abilities"
    ).fetchall()
    return {r["user_id"]: r["ability"] for r in cur}


def stat_rating_averages_map():
    rows = _get_conn().execute(
        "SELECT target_id, stat, AVG(value) AS avg_val FROM stat_ratings GROUP BY target_id, stat"
    ).fetchall()
    out: dict[int, dict[str, float]] = {}
    for r in rows:
        tid = r["target_id"]
        if tid not in out:
            out[tid] = {}
        out[tid][r["stat"]] = round(r["avg_val"], 1)
    return out


def build_state():
    members = member_rows()
    pf = points_map()
    sm = stats_map()
    ab = abilities_map()
    ra = stat_rating_averages_map()
    photos = avatars.versions(_avatar_conn())
    out_members = []
    for m in members:
        pid = m["user_id"]
        p = pf.get(pid, {})
        s = scoring.summarize(p.get("warn", 0), p.get("strike", 0), p.get("plus", 0))
        out_members.append({
            "id": pid,
            "username": m.get("username"),
            "name": m["full_name"],
            "age": m.get("age"),
            "plus": p.get("plus", 0),
            "warn": p.get("warn", 0),
            "strike": p.get("strike", 0),
            "final": s["final"],
            "ability": ab.get(pid),
            "stats": {k: sm.get(pid, {}).get(k, 0) for k in ("iq", "comedy", "simp", "retardness")},
            "ratingAvg": {k: ra.get(pid, {}).get(k, 0) for k in ("iq", "comedy", "simp", "retardness")},
            "photo": photos.get(pid),          # version of their profile photo, or None
        })
    return out_members


def get_all_news(chat_id: int | None = None, limit: int = 50):
    if chat_id is not None:
        rows = _get_conn().execute(
            "SELECT * FROM news WHERE chat_id = ? ORDER BY id DESC LIMIT ?",
            (chat_id, limit),
        ).fetchall()
    else:
        rows = _get_conn().execute(
            "SELECT * FROM news ORDER BY id DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return [dict(r) for r in rows]


def get_strike_votes(chat_id: int | None = None, user_id=None, history=False):
    # The bot also sweeps due cases. This catches Mini App cases immediately on refresh.
    with _lock:
        due = _get_conn().execute("SELECT id, closes_at FROM strike_votes WHERE chat_id = 0 AND status = 'open'").fetchall()
        for case in due:
            if strike_cases.parse_time(case["closes_at"]) <= strike_cases.utc_now():
                push.notify_case_result(DB_PATH, _get_conn(), _lock, strike_cases.finish_case(_get_conn(), case["id"]))
    status = "closed" if history else "open"
    if chat_id is not None:
        rows = _get_conn().execute(
            "SELECT * FROM strike_votes WHERE chat_id = ? AND status = ? ORDER BY id DESC LIMIT 50",
            (chat_id, status),
        ).fetchall()
    else:
        rows = _get_conn().execute(
            "SELECT * FROM strike_votes WHERE status = ? ORDER BY id DESC LIMIT 50", (status,)
        ).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        vote_rows = _get_conn().execute(
            "SELECT vote, COUNT(*) AS c FROM strike_vote_votes WHERE strike_id = ? GROUP BY vote",
            (d["id"],),
        ).fetchall()
        counts = {vr["vote"]: vr["c"] for vr in vote_rows}
        d["strikes"] = counts.get("strike", 0)
        d["clears"] = counts.get("clear", 0)
        d["voters"] = sum(counts.values())
        mine = _get_conn().execute(
            "SELECT vote FROM strike_vote_votes WHERE strike_id = ? AND user_id = ?", (d["id"], user_id)
        ).fetchone()
        d["my_vote"] = mine["vote"] if mine else None
        if d["status"] == "closed" and d["winner"] == "strike" and not d.get("appeal_of"):
            d["strike_live"] = strike_cases.case_strike_id(_get_conn(), r) is not None
        if d.get("appeal_of"):
            # what is being appealed, so the ballot can say which case this is about
            o = _get_conn().execute(
                "SELECT id, reason, proposer_name, closes_at, winner FROM strike_votes WHERE id = ?", (d["appeal_of"],)
            ).fetchone()
            if o:
                oc = {vr["vote"]: vr["c"] for vr in _get_conn().execute(
                    "SELECT vote, COUNT(*) AS c FROM strike_vote_votes WHERE strike_id = ? GROUP BY vote", (o["id"],))}
                d["original"] = {"id": o["id"], "reason": o["reason"], "proposer_name": o["proposer_name"],
                                 "closes_at": strike_cases.timestamp(strike_cases.parse_time(o["closes_at"])),
                                 "strikes": oc.get("strike", 0), "clears": oc.get("clear", 0)}
        d["closes_at"] = strike_cases.timestamp(strike_cases.parse_time(d["closes_at"]))
        d["created_at"] = strike_cases.timestamp(strike_cases.parse_time(d["created_at"]))
        result.append(d)
    return result


def get_stat_rating_averages():
    rows = _get_conn().execute(
        "SELECT target_id, stat, AVG(value) AS avg_val, COUNT(*) AS cnt FROM stat_ratings GROUP BY target_id, stat"
    ).fetchall()
    out = {}
    for r in rows:
        tid = r["target_id"]
        if tid not in out:
            out[tid] = {}
        out[tid][r["stat"]] = {"avg": round(r["avg_val"], 1), "count": r["cnt"]}
    return out

def get_my_stat_ratings(user_id: int):
    rows = _get_conn().execute(
        "SELECT target_id, stat, value FROM stat_ratings WHERE rater_id = ?",
        (user_id,),
    ).fetchall()
    out = {}
    for r in rows:
        tid = r["target_id"]
        if tid not in out:
            out[tid] = {}
        out[tid][r["stat"]] = r["value"]
    return out


def ensure_stub(cur_user: dict, name: str | None = None, age: int | None = None):
    uid = cur_user["id"]
    raw = name or f"{cur_user['first_name']} {cur_user['last_name']}".strip()
    full_name = re.sub(r"\s+", " ", raw).strip() or f"کاربر {uid}"
    now = _now()
    with _lock, _get_conn():
        _get_conn().execute(
            """
            INSERT INTO members(user_id, username, full_name, age, added_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                username   = COALESCE(excluded.username, members.username),
                full_name  = COALESCE(?, members.full_name),
                age        = COALESCE(excluded.age, members.age),
                updated_at = excluded.updated_at
            """,
            (uid, cur_user.get("username"), full_name, age, uid, now, now, full_name if name else None),
        )
        row = _get_conn().execute("SELECT full_name FROM members WHERE user_id = ?", (uid,)).fetchone()
    return row["full_name"] if row else full_name


# -------------------------------------------------- HTTP سرور

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def _cors_headers():
    return [
        ("Access-Control-Allow-Origin", ORIGIN_ALLOWED),
        ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
        ("Access-Control-Allow-Headers", "Content-Type, X-Init-Data, Authorization"),
        ("Access-Control-Max-Age", "3600"),
        ("Vary", "Origin"),
    ]


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, status, payload, extra_headers=None):
        body = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in _cors_headers():
            self.send_header(k, v)
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in _cors_headers():
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        parsed_path = self.path.split("?", 1)
        path = parsed_path[0]
        if path == "/health":
            self._send_json(200, {"ok": True, "service": "bbh-mini-api", "time": _now()})
            return
        if path == "/api/push/key":
            try:
                self._send_json(200, {"publicKey": push.public_key(DB_PATH)})
            except Exception:
                logger.exception("push key unavailable")
                self._send_json(503, {"error": "push unavailable"})
            return
        if path == "/api/me":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            m = _get_conn().execute(
                "SELECT * FROM members WHERE user_id = ?", (user["id"],)
            ).fetchone()
            self._send_json(200, {"user": user, "member": dict(m) if m else None, "isAdmin": _is_master(user["id"], user.get("username")), "canCreateCase": _can_create_case(user)})
            return
        if path == "/api/state":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            self._send_json(200, {"members": build_state(), "serverTime": _now()})
            return
        if path == "/api/news":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            qs = dict(parse_qsl(parsed_path[1])) if len(parsed_path) > 1 else {}
            chat_id = int(qs["chat_id"]) if qs.get("chat_id") else None
            news = get_all_news(chat_id)
            with _lock:
                react = reactions.summary(_react_conn(), [n["id"] for n in news], user["id"])
            for n in news:
                n["reactions"] = react[n["id"]]["counts"]
                n["myReactions"] = react[n["id"]]["mine"]
            self._send_json(200, {"news": news, "reactionKeys": reactions.REACTIONS})
            return
        if path == "/api/strike-votes":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            qs = dict(parse_qsl(parsed_path[1])) if len(parsed_path) > 1 else {}
            chat_id = int(qs["chat_id"]) if qs.get("chat_id") else None
            votes = get_strike_votes(chat_id, user["id"])
            self._send_json(200, {"votes": votes, "history": get_strike_votes(chat_id, user["id"], history=True), "serverTime": strike_cases.timestamp()})
            return
        if path == "/api/stat-ratings":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            avgs = get_stat_rating_averages()
            my_ratings = get_my_stat_ratings(user["id"])
            self._send_json(200, {"averages": avgs, "myRatings": my_ratings})
            return
        if path == "/api/league":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            conn = _league_conn()
            with _lock:
                try:
                    league.advance(conn)
                except Exception:
                    logger.exception("league advance failed")
                state = league.state(conn, user["id"])
            self._send_json(200, state)
            return
        if path == "/api/fap":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            if not _can_create_case(user):
                self._send_json(403, {"error": "register first"})
                return
            conn = _fap_conn()
            with _lock:
                body = faps.overview(conn, user["id"], league._names(conn))
            self._send_json(200, body)
            return
        if path == "/api/league/feed":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            qs = dict(parse_qsl(parsed_path[1] if len(parsed_path) > 1 else ""))
            with _lock:
                body = league.feed(_league_conn(), before=qs.get("before") or None)
            self._send_json(200, body)
            return
        if path == "/api/plus-feed":
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            conn = _get_conn()
            self._send_json(200, {"feed": kudos.feed(conn), "givenToday": kudos.given_today(conn, user["id"]),
                                  "dailyLimit": kudos.DAILY_LIMIT, "sameTargetDays": kudos.SAME_TARGET_DAYS})
            return
        if path.startswith("/api/avatar/"):
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            tail = path.rsplit("/", 1)[-1]
            body = avatars.read(_avatar_conn(), DB_PATH, int(tail)) if tail.isdigit() else None
            if body is None:
                self._send_json(404, {"error": "no photo"})
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "private, max-age=31536000, immutable")   # the URL carries ?v=
            for k, v in _cors_headers():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)
            return
        if path.startswith("/api/league/photo/"):
            user = _request_user(self.headers)
            if not user:
                self._send_json(401, {"error": "not authorized"})
                return
            if not _can_create_case(user):
                self._send_json(403, {"error": "register to see photos"})
                return
            tail = path.rsplit("/", 1)[-1]
            relative = league.photo_path(_league_conn(), int(tail)) if tail.isdigit() else None
            full = _photo_file(relative) if relative else None
            if not full or not os.path.exists(full):
                self._send_json(404, {"error": "photo not found"})
                return
            with open(full, "rb") as fh:
                body = fh.read()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "private, max-age=86400")
            for k, v in _cors_headers():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)
            return
        self._send_json(404, {"error": "not found"})

    def _league_photo_upload(self, user, query):
        qs = dict(parse_qsl(query))
        checkin = qs.get("checkin", "")
        if not checkin.isdigit():
            self._send_json(400, {"error": "checkin required"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if not 0 < length <= LEAGUE_PHOTO_MAX:
            if 0 < length <= 4 * LEAGUE_PHOTO_MAX:
                self.rfile.read(length)          # drain so the client sees the 413, not a reset
            self._send_json(413, {"error": "photo must be at most 700 KB"})
            return
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "image/jpeg":
            self._send_json(415, {"error": "send a JPEG image"})
            return
        body = self.rfile.read(length)
        if len(body) != length or not body.startswith(b"\xff\xd8\xff"):
            self._send_json(400, {"error": "not a JPEG image"})
            return
        conn = _league_conn()
        row = conn.execute("SELECT season_id FROM league_checkins WHERE id = ?", (int(checkin),)).fetchone()
        if not row:
            self._send_json(404, {"error": "check-in not found"})
            return
        relative = os.path.join(str(row["season_id"]), uuid.uuid4().hex + ".jpg")
        full = _photo_file(relative)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as fh:
            fh.write(body)
        try:
            with _lock:
                old = league.attach_photo(conn, user["id"], int(checkin), relative)
        except league.LeagueError as error:
            _delete_photo(relative)
            self._send_json(error.status, {"error": str(error)})
            return
        _delete_photo(old)
        self._send_json(200, {"ok": True})

    def _fap_post(self, path, user, data):
        """«جق‌شمار» endpoints. Returns True when the path was one of them."""
        if not path.startswith("/api/fap/"):
            return False
        if not _can_create_case(user):
            self._send_json(403, {"error": "register first"})
            return True
        conn, uid = _fap_conn(), user["id"]
        alert = None          # (kind, result) to push to the crew before answering
        reply = []

        def respond(status, body):
            reply[:] = [status, body]
        try:
            with _lock:
                if path == "/api/fap/start":
                    res = faps.start(conn, uid)
                    alert = ("start", res) if res["alert"] else None
                    respond(200, {"ok": True, **res})
                elif path == "/api/fap/stop":
                    try:
                        res = faps.stop(conn, uid)
                    except faps.FapError as error:
                        if error.status == 422:
                            alert = ("cancel", None)
                        raise
                    alert = ("finish", res)
                    respond(200, {"ok": True, **res})
                elif path == "/api/fap/cancel":
                    if faps.cancel(conn, uid):
                        alert = ("cancel", None)
                    respond(200, {"ok": True})
                elif path == "/api/fap/log":
                    res = faps.log(conn, uid, data.get("minutes"), data.get("days_ago", 0))
                    alert = ("log", res)
                    respond(200, {"ok": True, **res})
                elif path == "/api/fap/cheer":
                    target = data.get("user_id")
                    if not isinstance(target, int) or isinstance(target, bool):
                        raise faps.FapError("invalid member")
                    sent = faps.cheer(conn, uid, target)
                    if sent:
                        names = league._names(conn)
                        title, body = faps.alert_for("cheer", "", cheerer=names.get(uid, "یکی"))
                        push.send(DB_PATH, conn, _lock, title, body, "./?screen=fap", f"cheer-{target}", to=[target])
                    respond(200, {"ok": True, "sent": sent})
                elif path == "/api/fap/mute":
                    faps.set_muted(conn, uid, bool(data.get("muted")))
                    respond(200, {"ok": True})
                elif path == "/api/fap/delete":
                    sid = data.get("id")
                    if not isinstance(sid, int) or isinstance(sid, bool):
                        raise faps.FapError("invalid session")
                    faps.delete(conn, uid, sid)
                    respond(200, {"ok": True})
                else:
                    respond(404, {"error": "not found"})
        except faps.FapError as error:
            respond(error.status, {"error": str(error)})
        if alert:
            try:
                name = league._names(conn).get(uid) or user.get("first_name") or "یکی"
                msg = faps.alert_for(alert[0], name, alert[1])
                if msg:
                    push.send(DB_PATH, conn, _lock, msg[0], msg[1], "./?screen=fap", f"fap-{uid}",
                              exclude={uid} | faps.muted(conn))
            except Exception:
                logger.exception("fap alert failed")
        if reply:
            self._send_json(*reply)
        return True

    def _league_post(self, path, user, data):
        """Returns True when the path was a league endpoint."""
        if not path.startswith("/api/league/"):
            return False
        if not _can_create_case(user):
            self._send_json(403, {"error": "register before joining the league"})
            return True
        conn = _league_conn()
        uid = user["id"]

        def as_id(value):
            return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None

        try:
            with _lock:
                if path == "/api/league/join":
                    self._send_json(200, {"ok": True, "seasonId": league.join(conn, uid)})
                elif path == "/api/league/leave":
                    league.leave(conn, uid)
                    self._send_json(200, {"ok": True})
                elif path == "/api/league/vote-habits":
                    league.vote_habits(conn, uid, data.get("habits"))
                    self._send_json(200, {"ok": True})
                elif path == "/api/league/checkin":
                    self._send_json(200, {"ok": True, "checkinId": league.check_in(conn, uid, str(data.get("habit") or ""))})
                elif path == "/api/league/uncheck":
                    _delete_photo(league.uncheck(conn, uid, str(data.get("habit") or "")))
                    self._send_json(200, {"ok": True})
                elif path == "/api/league/freeze":
                    self._send_json(200, {"ok": True, "freezesLeft": league.freeze_today(conn, uid)})
                elif path == "/api/league/cap":
                    cid = as_id(data.get("checkin_id"))
                    if not cid:
                        raise league.LeagueError("invalid check-in")
                    self._send_json(200, {"ok": True, "capId": league.raise_cap(conn, uid, cid)})
                elif path == "/api/league/cap-vote":
                    cap = as_id(data.get("cap_id"))
                    if not cap:
                        raise league.LeagueError("invalid cap")
                    league.vote_cap(conn, uid, cap, data.get("vote"))
                    self._send_json(200, {"ok": True})
                elif path == "/api/league/coin-flip":
                    sid = as_id(data.get("season_id"))
                    if not sid:
                        raise league.LeagueError("invalid season")
                    loser = league.coin_flip(conn, uid, sid, _is_master(uid, user.get("username")))
                    self._send_json(200, {"ok": True, "loserId": loser})
                elif path == "/api/league/admin/remove-participant":
                    if not _is_master(uid, user.get("username")):
                        self._send_json(403, {"error": "only master admin"})
                        return True
                    sid, target = as_id(data.get("season_id")), as_id(data.get("user_id"))
                    if not sid or not target:
                        raise league.LeagueError("season_id and user_id required")
                    league.remove_participant(conn, sid, target)
                    self._send_json(200, {"ok": True})
                else:
                    self._send_json(404, {"error": "not found"})
        except league.LeagueError as error:
            self._send_json(error.status, {"error": str(error)})
        return True

    def _auth_post(self, path):
        """Home-screen app sign-in routes; they run before the normal auth check."""
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 <= length <= 1024:
                self._send_json(413, {"error": "request too large"})
                return
            data = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(data, dict):
                raise ValueError("Expected a JSON object")
        except (ValueError, UnicodeError):
            self._send_json(400, {"error": "invalid json"})
            return
        conn = _get_conn()
        if path == "/api/auth/start":
            with _lock:
                code, secret = web_auth.start(conn)
            self._send_json(200, {"ok": True, "code": code, "secret": secret,
                                  "startParam": web_auth.CODE_PREFIX + code,
                                  "expiresIn": web_auth.LOGIN_MINUTES * 60})
        elif path == "/api/auth/poll":
            try:
                with _lock:
                    status, result = web_auth.poll(conn, data.get("code"), data.get("secret"))
            except web_auth.AuthError as error:
                self._send_json(error.status, {"error": str(error)})
                return
            self._send_json(200, {"ok": True, "status": status, **(result or {})})
        elif path == "/api/auth/logout":
            token = _bearer(self.headers)
            if token:
                with _lock:
                    web_auth.logout(conn, token)
            self._send_json(200, {"ok": True})
        else:
            self._send_json(404, {"error": "not found"})

    def do_POST(self):
        parsed_path, _, query = self.path.partition("?")
        if parsed_path.startswith("/api/auth/"):
            self._auth_post(parsed_path)
            return
        user = _request_user(self.headers)
        if not user:
            self._send_json(401, {"error": "not authorized"})
            return
        if parsed_path in ("/api/avatar", "/api/avatar/remove"):
            if not _can_create_case(user):
                self._send_json(403, {"error": "register first"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = -1
            if parsed_path == "/api/avatar/remove":
                if 0 < length <= 16384:
                    self.rfile.read(length)
                with _lock:
                    avatars.remove(_avatar_conn(), DB_PATH, user["id"])
                self._send_json(200, {"ok": True})
                return
            if not 0 < length <= avatars.MAX_BYTES:
                if 0 < length <= 4 * avatars.MAX_BYTES:
                    self.rfile.read(length)
                self._send_json(413, {"error": "photo must be at most 250 KB"})
                return
            if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "image/jpeg":
                self._send_json(415, {"error": "send a JPEG image"})
                return
            body = self.rfile.read(length)
            try:
                with _lock:
                    version = avatars.save(_avatar_conn(), DB_PATH, user["id"], body)
            except avatars.AvatarError as error:
                self._send_json(error.status, {"error": str(error)})
                return
            self._send_json(200, {"ok": True, "photo": version})
            return
        if parsed_path == "/api/league/photo":
            if not _can_create_case(user):
                self._send_json(403, {"error": "register before joining the league"})
                return
            self._league_photo_upload(user, query)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 <= length <= 16384:
                self._send_json(413, {"error": "request too large"})
                return
            data = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(data, dict):
                raise ValueError("Expected a JSON object")
        except (ValueError, UnicodeError):
            self._send_json(400, {"error": "invalid json"})
            return

        if self._league_post(parsed_path, user, data):
            return
        if self._fap_post(parsed_path, user, data):
            return

        if parsed_path == "/api/news/react":
            news_id = data.get("news_id")
            if not isinstance(news_id, int) or isinstance(news_id, bool) or news_id <= 0:
                self._send_json(400, {"error": "invalid news"})
                return
            if not _can_create_case(user):
                self._send_json(403, {"error": "register before reacting"})
                return
            try:
                with _lock:
                    added = reactions.toggle(_react_conn(), news_id, user["id"], data.get("reaction"))
                    counts = reactions.summary(_react_conn(), [news_id], user["id"])[news_id]
            except reactions.ReactionError as error:
                self._send_json(error.status, {"error": str(error)})
                return
            self._send_json(200, {"ok": True, "added": added, "reactions": counts["counts"], "myReactions": counts["mine"]})
            return

        if parsed_path == "/api/plus":
            target = data.get("target_id")
            if not isinstance(target, int) or isinstance(target, bool) or target <= 0:
                self._send_json(400, {"error": "invalid target"})
                return
            if not _is_member(user["id"]):
                self._send_json(403, {"error": "register before giving a plus"})
                return
            row = _get_conn().execute("SELECT full_name FROM members WHERE user_id = ?", (user["id"],)).fetchone()
            try:
                with _lock:
                    pid = kudos.give(_get_conn(), user["id"], row["full_name"], target, data.get("reason"))
            except kudos.KudosError as error:
                self._send_json(error.status, {"error": str(error)})
                return
            push.send(DB_PATH, _get_conn(), _lock, "✨ یک امتیاز مثبت گرفتی", f"از {row['full_name']}: {(data.get('reason') or '').strip()[:140]}",
                      "./?screen=news", f"plus-{pid}", to=[target])
            self._send_json(200, {"ok": True, "id": pid})
            return

        if parsed_path == "/api/register":
            name = (data.get("name") or "").strip()
            age = data.get("age")
            if age is not None:
                age = int(age) if str(age).isdigit() else None
                if age is not None and not (1 <= age <= 150):
                    self._send_json(400, {"error": "age out of range"})
                    return
            if name and not (2 <= len(name) <= 60):
                self._send_json(400, {"error": "name must be 2..60 chars"})
                return
            full_name = ensure_stub(user, name or None, age)
            self._send_json(200, {"ok": True, "name": full_name})
            return

        if parsed_path == "/api/ability":
            ability = (data.get("ability") or "").strip()
            if not (2 <= len(ability) <= 48) or "\n" in ability:
                self._send_json(400, {"error": "ability must be 2..48 single-line chars"})
                return
            cur = _get_conn()
            ensure_stub(user)
            with _lock, cur:
                cur.execute(
                    "INSERT INTO personal_abilities(user_id, ability, updated_at) VALUES (?, ?, ?) "
                    "ON CONFLICT(user_id) DO UPDATE SET ability = excluded.ability, updated_at = excluded.updated_at",
                    (user["id"], ability, _now()),
                )
            self._send_json(200, {"ok": True, "ability": ability})
            return

        if parsed_path == "/api/strike-vote-start":
            target_id = data.get("target_id")
            reason = data.get("reason") or ""
            if not isinstance(target_id, int) or isinstance(target_id, bool) or target_id <= 0:
                self._send_json(400, {"error": "invalid target"})
                return
            if not isinstance(reason, str) or len(reason.strip()) > 500:
                self._send_json(400, {"error": "reason must be at most 500 characters"})
                return
            minutes = data.get("minutes", 5)
            if isinstance(minutes, bool) or minutes not in strike_cases.CASE_MINUTES:
                self._send_json(400, {"error": "invalid duration"})
                return
            if not _can_create_case(user):
                self._send_json(403, {"error": "register before creating a case"})
                return
            get_strike_votes(0, user["id"])
            try:
                with _lock:
                    now = strike_cases.utc_now()
                    vid = strike_cases.create_case(
                        _get_conn(), 0, target_id, user["id"],
                        (user["first_name"] + " " + user["last_name"]).strip(), reason.strip() or None,
                        now=now, closes_at=strike_cases.timestamp(now + timedelta(minutes=minutes)),
                    )
            except strike_cases.CaseError as error:
                self._send_json(error.status, {"error": str(error), "vid": error.case_id})
                return
            push.notify_case_opened(DB_PATH, _get_conn(), _lock, vid, target_id, _member_name(target_id),
                                    user["id"], (user["first_name"] + " " + user["last_name"]).strip(), reason.strip() or None, minutes)
            self._send_json(200, {"ok": True, "vid": vid})
            return

        if parsed_path in ("/api/push/subscribe", "/api/push/unsubscribe", "/api/push/status", "/api/push/test"):
            conn = _get_conn()
            sub = data.get("subscription") if parsed_path == "/api/push/subscribe" else None
            endpoint = (sub or {}).get("endpoint") if isinstance(sub, dict) else data.get("endpoint")
            try:
                with _lock:
                    if parsed_path == "/api/push/subscribe":
                        push.subscribe(conn, user["id"], sub)
                    elif parsed_path == "/api/push/unsubscribe":
                        push.unsubscribe(conn, user["id"], str(endpoint or ""))
                    elif parsed_path == "/api/push/status":
                        self._send_json(200, {"ok": True, "subscribed": push.is_subscribed(conn, user["id"], str(endpoint or ""))})
                        return
            except push.PushError as error:
                self._send_json(400, {"error": str(error)})
                return
            if parsed_path == "/api/push/test":
                # Delivered inline so the app can say whether Apple/Google actually accepted it.
                report = push.send(DB_PATH, conn, _lock, "🔔 اعلان‌ها روشن است", "از این به بعد پرونده‌ها و خبرهای تازه را همین‌جا می‌بینی.",
                                   "./", "test", to=[user["id"]], wait=True)
                self._send_json(200, {"ok": True, "sent": report["sent"], "failed": report["failed"]})
                return
            self._send_json(200, {"ok": True})
            return

        if parsed_path == "/api/strike-appeal":
            case_id, reason, minutes = data.get("case_id"), data.get("reason") or "", data.get("minutes", 5)
            if not isinstance(case_id, int) or isinstance(case_id, bool) or case_id <= 0:
                self._send_json(400, {"error": "invalid case"})
                return
            if not isinstance(reason, str) or len(reason.strip()) > 500:
                self._send_json(400, {"error": "reason must be at most 500 characters"})
                return
            if isinstance(minutes, bool) or minutes not in strike_cases.CASE_MINUTES:
                self._send_json(400, {"error": "invalid duration"})
                return
            if not _can_create_case(user):
                self._send_json(403, {"error": "register before creating a case"})
                return
            get_strike_votes(0, user["id"])   # settle due cases first
            try:
                with _lock:
                    now = strike_cases.utc_now()
                    vid = strike_cases.create_appeal(
                        _get_conn(), case_id, user["id"], (user["first_name"] + " " + user["last_name"]).strip(),
                        reason.strip() or None, now=now, closes_at=strike_cases.timestamp(now + timedelta(minutes=minutes)),
                    )
            except strike_cases.CaseError as error:
                self._send_json(error.status, {"error": str(error), "vid": error.case_id})
                return
            appealed = _get_conn().execute("SELECT target_id FROM strike_votes WHERE id = ?", (vid,)).fetchone()
            push.notify_case_opened(DB_PATH, _get_conn(), _lock, vid, appealed["target_id"], _member_name(appealed["target_id"]),
                                    user["id"], (user["first_name"] + " " + user["last_name"]).strip(), reason.strip() or None,
                                    minutes, appeal_of=case_id)
            self._send_json(200, {"ok": True, "vid": vid})
            return

        if parsed_path == "/api/strike-vote-vote":
            vid, vote = data.get("vid"), data.get("vote")
            if not isinstance(vid, int) or isinstance(vid, bool) or vid <= 0:
                self._send_json(400, {"error": "invalid vid or vote"})
                return
            if not _can_create_case(user):
                self._send_json(403, {"error": "register before voting"})
                return
            try:
                with _lock:
                    strike_cases.cast_vote(_get_conn(), vid, user["id"], user["first_name"], vote)
            except strike_cases.CaseError as error:
                self._send_json(error.status, {"error": str(error)})
                return
            self._send_json(200, {"ok": True})
            return

        if parsed_path == "/api/strike-vote-close":
            vid = data.get("vid")
            if not isinstance(vid, int) or isinstance(vid, bool) or vid <= 0:
                self._send_json(400, {"error": "invalid vid"})
                return
            with _lock:
                sv = _get_conn().execute("SELECT * FROM strike_votes WHERE id = ?", (vid,)).fetchone()
                if not sv:
                    self._send_json(404, {"error": "vote not found or closed"})
                    return
                if user["id"] != sv["proposer_id"] and not _is_master(user["id"], user.get("username")):
                    self._send_json(403, {"error": "only proposer or admin can close"})
                    return
                if strike_cases.parse_time(sv["closes_at"]) > strike_cases.utc_now():
                    self._send_json(409, {"error": "voting is still open"})
                    return
                result = strike_cases.finish_case(_get_conn(), vid)
                push.notify_case_result(DB_PATH, _get_conn(), _lock, result)
            self._send_json(200, {"ok": True, "winner": result["winner"] if result else sv["winner"]})
            return

        if parsed_path == "/api/unstrike":
            if not _is_master(user["id"], user.get("username")):
                self._send_json(403, {"error": "only master admin"})
                return
            target_id = data.get("target_id")
            if not target_id:
                self._send_json(400, {"error": "target_id required"})
                return
            reason = data.get("reason")
            # Find and delete the most recent strike point
            row = _get_conn().execute(
                "SELECT id FROM points WHERE target_id = ? AND type = 'strike' ORDER BY id DESC LIMIT 1",
                (target_id,),
            ).fetchone()
            if not row:
                self._send_json(404, {"error": "no strike to remove"})
                return
            with _lock, _get_conn():
                _get_conn().execute("DELETE FROM points WHERE id = ?", (row["id"],))
            self._send_json(200, {"ok": True})
            return

        if parsed_path == "/api/clearstrikes":
            if not _is_master(user["id"], user.get("username")):
                self._send_json(403, {"error": "only master admin"})
                return
            target_id = data.get("target_id")
            if not target_id:
                self._send_json(400, {"error": "target_id required"})
                return
            with _lock, _get_conn():
                _get_conn().execute(
                    "DELETE FROM points WHERE target_id = ? AND type = 'strike'",
                    (target_id,),
                )
            self._send_json(200, {"ok": True})
            return

        if parsed_path == "/api/news":
            content = (data.get("content") or "").strip()
            if len(content) < 2:
                self._send_json(400, {"error": "content too short"})
                return
            if len(content) > 500:
                self._send_json(400, {"error": "content too long"})
                return
            ensure_stub(user)
            with _lock, _get_conn():
                cur = _get_conn().execute(
                    "INSERT INTO news(chat_id, author_id, author_name, content, created_at) VALUES (?, ?, ?, ?, ?)",
                    (0, user["id"], user["first_name"], content, _now()),
                )
                news_id = cur.lastrowid
            push.send(DB_PATH, _get_conn(), _lock, f"📰 خبر تازه از {user['first_name'] or 'یک عضو'}",
                      content[:160], "./?screen=news", f"news-{news_id}", exclude={user["id"]})
            self._send_json(200, {"ok": True, "id": news_id})
            return

        if parsed_path == "/api/rate-stat":
            target_id = data.get("target_id")
            stat = data.get("stat")
            value = data.get("value")
            if not target_id or stat not in ("retardness", "iq", "simp", "comedy"):
                self._send_json(400, {"error": "invalid target or stat"})
                return
            if value is None or not isinstance(value, int) or value < 0 or value > 100:
                self._send_json(400, {"error": "value must be 0-100"})
                return
            if target_id == user["id"]:
                self._send_json(400, {"error": "cannot rate yourself"})
                return
            ensure_stub(user)
            with _lock, _get_conn():
                _get_conn().execute(
                    """
                    INSERT INTO stat_ratings(rater_id, target_id, stat, value, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(rater_id, target_id, stat) DO UPDATE SET
                        value = excluded.value,
                        created_at = excluded.created_at
                    """,
                    (user["id"], target_id, stat, value, _now()),
                )
            self._send_json(200, {"ok": True})
            return

        if parsed_path == "/api/delmember":
            if not _is_master(user["id"], user.get("username")):
                self._send_json(403, {"error": "only master admin"})
                return
            target_id = data.get("target_id")
            if not target_id:
                self._send_json(400, {"error": "target_id required"})
                return
            with _lock, _get_conn():
                _get_conn().execute("DELETE FROM members WHERE user_id = ?", (target_id,))
                _get_conn().execute("DELETE FROM points WHERE target_id = ?", (target_id,))
                _get_conn().execute("DELETE FROM member_stats WHERE user_id = ?", (target_id,))
                _get_conn().execute("DELETE FROM personal_abilities WHERE user_id = ?", (target_id,))
                _get_conn().execute("DELETE FROM stat_ratings WHERE target_id = ? OR rater_id = ?", (target_id, target_id))
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"error": "not found"})

    def log_message(self, fmt, *args):
        logger.info(fmt, *args)


def main():
    logger.info("BBH mini API on http://%s:%d (db: %s)", HOST, PORT, os.path.basename(DB_PATH))
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    server.serve_forever()


if __name__ == "__main__":
    main()
