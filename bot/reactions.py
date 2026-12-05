"""Reactions on news posts. A member can toggle any of the fixed reactions on a post."""
from datetime import datetime, timezone

# lame = «تافهههه», halal = «حلال اولسون», dgaf = «به کیرم»
REACTIONS = ["fire", "laugh", "heart", "like", "dislike", "clap", "skull", "lame", "halal", "dgaf"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS news_reactions (
    news_id    INTEGER NOT NULL,
    user_id    INTEGER NOT NULL,
    reaction   TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (news_id, user_id, reaction)
);
CREATE INDEX IF NOT EXISTS idx_news_reactions_news ON news_reactions(news_id);
"""


class ReactionError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def ensure_schema(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def toggle(conn, news_id, user_id, reaction):
    """Add the reaction if the user hasn't given it, otherwise remove it. Returns True when added."""
    if reaction not in REACTIONS:
        raise ReactionError("unknown reaction")
    conn.execute("BEGIN IMMEDIATE")
    try:
        if not conn.execute("SELECT 1 FROM news WHERE id = ?", (news_id,)).fetchone():
            raise ReactionError("news not found", 404)
        cur = conn.execute("DELETE FROM news_reactions WHERE news_id = ? AND user_id = ? AND reaction = ?",
                           (news_id, user_id, reaction))
        added = cur.rowcount == 0
        if added:
            conn.execute("INSERT INTO news_reactions(news_id, user_id, reaction, created_at) VALUES (?,?,?,?)",
                         (news_id, user_id, reaction, datetime.now(timezone.utc).isoformat(timespec="seconds")))
        conn.commit()
        return added
    except Exception:
        conn.rollback()
        raise


def summary(conn, news_ids, user_id):
    """{news_id: {"counts": {reaction: n}, "mine": [reaction, ...]}} for the given posts."""
    out = {nid: {"counts": {}, "mine": []} for nid in news_ids}
    if not news_ids:
        return out
    marks = ",".join("?" * len(news_ids))
    for r in conn.execute(f"SELECT news_id, reaction, COUNT(*) FROM news_reactions WHERE news_id IN ({marks}) GROUP BY news_id, reaction", list(news_ids)):
        out[r[0]]["counts"][r[1]] = r[2]
    for r in conn.execute(f"SELECT news_id, reaction FROM news_reactions WHERE user_id = ? AND news_id IN ({marks})", [user_id, *news_ids]):
        out[r[0]]["mine"].append(r[1])
    return out
