"""Web Push notifications for the home-screen app (phones that installed it and allowed alerts).

Both the API and the bot send through this module; they share the SQLite file, so a phone's
subscription saved by the API is visible to the bot.

The server signs pushes with its own VAPID key. It is created on first use and kept next to the
database (so it survives redeploys on the /data volume), or supplied via VAPID_PRIVATE_KEY.
Losing the key only means phones must turn alerts on again.
"""
import base64
import json
import logging
import os
import threading
from datetime import datetime, timezone

logger = logging.getLogger("push")

SCHEMA = """
CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);
"""
MAX_PER_USER = 8
# The JWT "sub" claim. Apple's push service answers 403 BadJwtToken to every message when this is
# a reserved domain (the old default, mailto:admin@azizam.invalid, was refused), and py_vapid only
# signs a mailto: address or a bare https://host (no path). Default: the app's public host.
DEFAULT_CONTACT = "https://kouroshsamadof.github.io"
_RESERVED = (".invalid", ".local", ".localhost", ".test", ".example", "@localhost", "//localhost")


def _contact():
    raw = (os.environ.get("VAPID_CONTACT") or "").strip()
    if not raw:
        return DEFAULT_CONTACT
    try:
        from py_vapid import _check_sub
        signable = _check_sub(raw)
    except ImportError:
        signable = raw.startswith(("mailto:", "https://"))
    if not signable or any(ch in raw for ch in ' <>') or raw.lower().endswith(_RESERVED):   # Apple refuses these
        logger.warning("push: ignoring VAPID_CONTACT %r (Apple or py_vapid refuses it); using %s", raw, DEFAULT_CONTACT)
        return DEFAULT_CONTACT
    return raw


CONTACT = _contact()

_key_lock = threading.Lock()
_vapid = None


def ensure_schema(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _key_path(db_path):
    return os.environ.get("VAPID_KEY_FILE") or os.path.join(os.path.dirname(os.path.abspath(db_path)), "vapid_private.pem")


def vapid(db_path):
    """The server's signing key, created once. Two processes racing both end up reading one file."""
    global _vapid
    with _key_lock:
        if _vapid is not None:
            return _vapid
        from py_vapid import Vapid02  # RFC 8292 "vapid t=…, k=…" header, which Apple requires
        raw = (os.environ.get("VAPID_PRIVATE_KEY") or "").strip()
        if raw:
            _vapid = Vapid02.from_string(raw)
            return _vapid
        path = _key_path(db_path)
        if not os.path.exists(path):
            fresh = Vapid02()
            fresh.generate_keys()
            tmp = f"{path}.{os.getpid()}.tmp"
            fresh.save_key(tmp)
            os.chmod(tmp, 0o600)
            try:
                os.link(tmp, path)      # atomic: fails if the other process got there first
            except FileExistsError:
                pass
            finally:
                os.remove(tmp)
        _vapid = Vapid02.from_file(path)
        return _vapid


def public_key(db_path):
    """applicationServerKey for the browser: the uncompressed P-256 point, base64url."""
    from cryptography.hazmat.primitives import serialization
    raw = vapid(db_path).public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


class PushError(ValueError):
    pass


def subscribe(conn, user_id, sub):
    """Save a browser PushSubscription (its JSON form) for this user."""
    if not isinstance(sub, dict):
        raise PushError("invalid subscription")
    endpoint, keys = sub.get("endpoint"), sub.get("keys") or {}
    p256dh, auth = keys.get("p256dh"), keys.get("auth")
    if not (isinstance(endpoint, str) and endpoint.startswith("https://") and len(endpoint) <= 1000):
        raise PushError("invalid subscription")
    if not all(isinstance(v, str) and 8 <= len(v) <= 200 for v in (p256dh, auth)):
        raise PushError("invalid subscription")
    with conn:
        conn.execute(
            "INSERT INTO push_subscriptions(endpoint, user_id, p256dh, auth, created_at) VALUES (?,?,?,?,?) "
            "ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth",
            (endpoint, user_id, p256dh, auth, _now()),
        )
        # keep only the newest few phones/browsers per person
        conn.execute(
            "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint NOT IN "
            "(SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)",
            (user_id, user_id, MAX_PER_USER),
        )


def unsubscribe(conn, user_id, endpoint):
    with conn:
        conn.execute("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", (endpoint, user_id))


def is_subscribed(conn, user_id, endpoint):
    return conn.execute("SELECT 1 FROM push_subscriptions WHERE endpoint = ? AND user_id = ?",
                        (endpoint, user_id)).fetchone() is not None


def _targets(conn, to=None, exclude=()):
    if to is not None:
        ids = [int(u) for u in to if u not in exclude]
        if not ids:
            return []
        marks = ",".join("?" * len(ids))
        rows = conn.execute(f"SELECT * FROM push_subscriptions WHERE user_id IN ({marks})", ids).fetchall()
    else:
        rows = conn.execute("SELECT * FROM push_subscriptions").fetchall()
    return [dict(zip(("endpoint", "user_id", "p256dh", "auth", "created_at"), tuple(r))) for r in rows
            if r[1] not in exclude]


def send(db_path, conn, lock, title, body, url="./", tag=None, to=None, exclude=(), wait=False):
    """Queue a notification for some users (or everyone) and return immediately.

    `conn`/`lock` are the caller's connection and lock; the network work happens in a thread
    with its own connection so a slow push service never holds up the API or the bot.
    With wait=True it delivers inline and returns {"sent": n, "failed": [reasons]} instead."""
    try:
        with lock:
            targets = _targets(conn, to, set(exclude))
    except Exception:
        logger.exception("push: could not read subscriptions")
        return {"sent": 0, "failed": ["no subscriptions"]} if wait else 0
    if not targets:
        return {"sent": 0, "failed": []} if wait else 0
    payload = json.dumps({"title": title, "body": body, "url": url, "tag": tag}, ensure_ascii=False)
    if wait:
        return _deliver(db_path, targets, payload)
    threading.Thread(target=_deliver, args=(db_path, targets, payload), daemon=True).start()
    return len(targets)


def _service(endpoint):
    host = endpoint.split("/")[2] if endpoint.count("/") >= 2 else endpoint
    return "apple" if "apple.com" in host else "google" if "googleapis.com" in host else host


def _deliver(db_path, targets, payload):
    report = {"sent": 0, "failed": []}
    try:
        from pywebpush import WebPushException, webpush
        key = vapid(db_path)
    except Exception:
        logger.exception("push: not available")
        report["failed"].append("push unavailable on the server")
        return report
    gone = []
    for t in targets:
        try:
            webpush(
                subscription_info={"endpoint": t["endpoint"], "keys": {"p256dh": t["p256dh"], "auth": t["auth"]}},
                data=payload, vapid_private_key=key, vapid_claims={"sub": CONTACT}, ttl=6 * 3600, timeout=10,
                headers={"Urgency": "high"},
            )
            report["sent"] += 1
        except WebPushException as error:
            status = getattr(error.response, "status_code", None)
            detail = (getattr(error.response, "text", "") or "")[:200]
            if status in (404, 410):          # the phone turned alerts off or uninstalled
                gone.append(t["endpoint"])
            # warning, not debug: a refused push is otherwise invisible to everyone
            logger.warning("push to user %s via %s failed: %s %s", t["user_id"], _service(t["endpoint"]), status or error, detail)
            report["failed"].append(f"{_service(t['endpoint'])} {status or 'error'} {detail}".strip())
        except Exception as error:
            logger.warning("push to user %s via %s failed: %s", t["user_id"], _service(t["endpoint"]), error)
            report["failed"].append(f"{_service(t['endpoint'])} {type(error).__name__}")
    if gone:
        import sqlite3
        conn = sqlite3.connect(db_path, timeout=5)
        try:
            with conn:
                conn.executemany("DELETE FROM push_subscriptions WHERE endpoint = ?", [(e,) for e in gone])
        finally:
            conn.close()
    return report


# ---------------------------------------------------------------- messages shared by bot and API
def _fa(n):
    return str(n).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))


LENGTH_FA = {5: "۵ دقیقه", 15: "۱۵ دقیقه", 60: "۱ ساعت", 180: "۳ ساعت", 1440: "۱ روز"}


def notify_case_opened(db_path, conn, lock, case_id, target_id, target_name, proposer_id, proposer_name,
                       reason, minutes, appeal_of=None):
    """Everyone except whoever opened it hears about a new case; the person it's about gets their own wording."""
    name, length = target_name or "یک عضو", LENGTH_FA.get(minutes, f"{_fa(minutes)} دقیقه")
    tag, url = f"case-{case_id}", "./?screen=cases"
    if appeal_of:
        send(db_path, conn, lock, f"🔄 تجدیدنظر برای «{name}»",
             f"استرایک پرونده‌ی {_fa(appeal_of)} پاک شود یا بماند؟ {length} وقت داری رأی بدهی.",
             url, tag, exclude={proposer_id, target_id})
        send(db_path, conn, lock, "🔄 برای استرایکت تجدیدنظر باز شد",
             f"{proposer_name or 'یک عضو'} خواسته استرایک پرونده‌ی {_fa(appeal_of)} پاک شود. نتیجه تا {length} دیگر.",
             url, tag, to=[target_id], exclude={proposer_id})
        return
    send(db_path, conn, lock, f"⚖️ پرونده‌ی تازه: «{name}»",
         (reason or "دلیلی ننوشته") + f" — {length} وقت داری رأی بدهی.",
         url, tag, exclude={proposer_id, target_id})
    send(db_path, conn, lock, "⚖️ یک پرونده درباره‌ی تو باز شد",
         f"{proposer_name or 'یک عضو'}: {reason or 'بدون دلیل'} — نتیجه تا {length} دیگر.",
         url, tag, to=[target_id])


def notify_case_result(db_path, conn, lock, result):
    if not result:
        return
    c, w = result["case"], result["winner"]
    name = c.get("target_name") or "عضو"
    if c.get("appeal_of"):
        title = "🔄 نتیجه‌ی تجدیدنظر"
        body = f"استرایک «{name}» پاک شد." if w == "clear" else f"استرایک «{name}» ماند."
    else:
        title = "⚖️ نتیجه‌ی پرونده"
        body = {"strike": f"برای «{name}» یک استرایک ثبت شد.", "clear": f"«{name}» بخشیده شد."}.get(
            w, f"پرونده‌ی «{name}» بدون رأی بسته شد.")
    if result.get("voters"):
        body += f" ({_fa(result['strikes'])} در برابر {_fa(result['clears'])})"
    send(db_path, conn, lock, title, body, "./?screen=cases", f"case-{c['id']}")
