"""Posts what happens in the app (new cases, appeals, results, news) to the group, once each.

Cases and news made in the app have no Telegram message of their own, so without this nobody
hears about them unless their phone gets a push. The bot's one-minute league tick calls
pending() and posts each item, then mark()s it. The first run only records what already exists,
so turning this on never floods the group with history.
"""
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS group_posts (
    kind      TEXT NOT NULL,      -- case | result | news
    ref_id    INTEGER NOT NULL,
    posted_at TEXT NOT NULL,
    PRIMARY KEY (kind, ref_id)
);
"""


def _fa(n):
    return str(n).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _minutes_left(closes_at):
    try:
        end = datetime.fromisoformat(str(closes_at).replace("Z", "+00:00"))
        if end.tzinfo is None:
            end = end.replace(tzinfo=timezone.utc)
    except ValueError:
        return None
    return max(0, round((end - datetime.now(timezone.utc)).total_seconds() / 60))


def _left_text(minutes):
    if minutes is None:
        return ""
    if minutes >= 1440 and minutes % 1440 < 30:
        return f"{_fa(round(minutes / 1440))} روز"
    if minutes >= 60:
        return f"{_fa(round(minutes / 60))} ساعت"
    return f"{_fa(max(minutes, 1))} دقیقه"


def _has_column(conn, table, column):
    return any(r[1] == column for r in conn.execute(f"PRAGMA table_info({table})"))


def ensure_schema(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def _sources(conn):
    appeal = "appeal_of" if _has_column(conn, "strike_votes", "appeal_of") else "NULL AS appeal_of"
    cases = conn.execute(
        f"SELECT id, target_name, proposer_name, reason, status, winner, closes_at, {appeal} "
        "FROM strike_votes WHERE chat_id = 0 ORDER BY id").fetchall()
    news = conn.execute("SELECT id, author_name, content FROM news WHERE chat_id = 0 ORDER BY id").fetchall()
    return cases, news


def _posted(conn):
    return {(r[0], r[1]) for r in conn.execute("SELECT kind, ref_id FROM group_posts")}


def seed_if_new(conn, seeded):
    """First run: mark everything that already exists as posted. Returns True if it seeded."""
    if seeded:
        return False
    ensure_schema(conn)
    cases, news = _sources(conn)
    rows = [("case", c[0]) for c in cases] + [("result", c[0]) for c in cases if c[4] == "closed"]
    rows += [("news", n[0]) for n in news]
    with conn:
        conn.executemany("INSERT OR IGNORE INTO group_posts(kind, ref_id, posted_at) VALUES (?,?,?)",
                         [(k, r, _now()) for k, r in rows])
    return True


def _votes(conn, case_id):
    row = conn.execute(
        "SELECT SUM(vote = 'strike'), SUM(vote = 'clear') FROM strike_vote_votes WHERE strike_id = ?",
        (case_id,)).fetchone()
    return int(row[0] or 0), int(row[1] or 0)


def pending(conn):
    """[(kind, ref_id, text, button_label)] not yet posted, oldest first."""
    ensure_schema(conn)
    done = _posted(conn)
    cases, news = _sources(conn)
    out = []
    for c in cases:
        case_id, name = c[0], c[1] or "یک عضو"
        if ("case", case_id) not in done and c[4] == "open":
            left = _left_text(_minutes_left(c[6]))
            who = c[2] or "یک عضو"
            if c[7]:
                text = (f"🔄 تجدیدنظر برای «{name}»\n{who} خواسته استرایک پرونده‌ی {_fa(c[7])} پاک شود."
                        + (f"\n«{c[3]}»" if c[3] else ""))
            else:
                text = f"⚖️ پرونده‌ی تازه برای «{name}»\nشاکی: {who}" + (f"\n«{c[3]}»" if c[3] else "")
            if left:
                text += f"\n⏳ {left} وقت برای رأی دادن"
            out.append(("case", case_id, text, "رأی بده"))
        elif ("case", case_id) not in done:
            # closed before we got to it (e.g. the bot was down): the result post covers it
            out.append(("case", case_id, None, None))
        if ("result", case_id) not in done and c[4] == "closed":
            strikes, clears = _votes(conn, case_id)
            tally = f" ({_fa(strikes)} در برابر {_fa(clears)})" if strikes or clears else ""
            if c[7]:
                text = f"🔄 نتیجه‌ی تجدیدنظر «{name}»: " + ("استرایک پاک شد ✅" if c[5] == "clear" else "استرایک ماند") + tally
            elif c[5] == "strike":
                text = f"⚖️ نتیجه: برای «{name}» یک استرایک ثبت شد 🔴{tally}"
            elif c[5] == "clear":
                text = f"⚖️ نتیجه: «{name}» بخشیده شد 🟢{tally}"
            else:
                text = f"⚖️ پرونده‌ی «{name}» بدون رأی بسته شد."
            out.append(("result", case_id, text, "دیدن پرونده‌ها"))
    for n in news:
        if ("news", n[0]) not in done:
            body = (n[2] or "").strip()
            if len(body) > 600:
                body = body[:600].rstrip() + "…"
            out.append(("news", n[0], f"📰 خبر تازه از {n[1] or 'یک عضو'}\n{body}", "خواندن خبرها"))
    return out


def mark(conn, kind, ref_id):
    with conn:
        conn.execute("INSERT OR IGNORE INTO group_posts(kind, ref_id, posted_at) VALUES (?,?,?)", (kind, ref_id, _now()))
