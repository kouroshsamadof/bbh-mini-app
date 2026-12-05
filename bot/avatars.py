"""Profile photos: one JPEG per member, stored next to the database (or AVATAR_DIR).

The app shrinks the photo to a 320px square before sending it, so files stay small. Members see
each other's photos (the crew only); the version number changes on every upload so phones fetch
the new one instead of a cached copy.
"""
import os
import time

MAX_BYTES = 250 * 1024

SCHEMA = """
CREATE TABLE IF NOT EXISTS member_photos (
    user_id    INTEGER PRIMARY KEY,
    version    INTEGER NOT NULL
);
"""


class AvatarError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def ensure_schema(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def folder(db_path):
    return os.environ.get("AVATAR_DIR") or os.path.join(os.path.dirname(os.path.abspath(db_path)), "avatars")


def path_for(db_path, user_id):
    return os.path.join(folder(db_path), f"{int(user_id)}.jpg")


def save(conn, db_path, user_id, body):
    """Store a JPEG for this member. Returns the new version."""
    if not body or len(body) > MAX_BYTES:
        raise AvatarError("photo must be at most 250 KB", 413)
    if not body.startswith(b"\xff\xd8\xff"):
        raise AvatarError("not a JPEG image")
    os.makedirs(folder(db_path), exist_ok=True)
    final = path_for(db_path, user_id)
    tmp = f"{final}.{os.getpid()}.tmp"
    with open(tmp, "wb") as fh:
        fh.write(body)
    os.replace(tmp, final)          # atomic: nobody ever reads half a photo
    version = int(time.time() * 1000)
    with conn:
        conn.execute("INSERT INTO member_photos(user_id, version) VALUES (?, ?) "
                     "ON CONFLICT(user_id) DO UPDATE SET version = excluded.version", (int(user_id), version))
    return version


def remove(conn, db_path, user_id):
    with conn:
        conn.execute("DELETE FROM member_photos WHERE user_id = ?", (int(user_id),))
    try:
        os.remove(path_for(db_path, user_id))
    except FileNotFoundError:
        pass


def versions(conn):
    return {r[0]: r[1] for r in conn.execute("SELECT user_id, version FROM member_photos")}


def read(conn, db_path, user_id):
    if not conn.execute("SELECT 1 FROM member_photos WHERE user_id = ?", (int(user_id),)).fetchone():
        return None
    try:
        with open(path_for(db_path, user_id), "rb") as fh:
            return fh.read()
    except FileNotFoundError:
        return None
