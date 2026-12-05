"""Telegram side of the monthly league: season tick, group posts, /leaguehere."""
import logging
import os
import sqlite3
from datetime import time as dtime

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import CommandHandler, ContextTypes

import config
import group_feed
import kudos
import league

logger = logging.getLogger(__name__)

APP_LINK = os.environ.get("MINI_APP_LINK", "https://t.me/azizmstrikebot?startapp")
PHOTO_DIR = os.environ.get("LEAGUE_PHOTO_DIR") or os.path.join(os.path.dirname(os.path.abspath(config.DB_PATH)), "league_photos")

_conn = None
_db = None          # the bot's Database (for settings)


def conn():
    global _conn
    if _conn is None:
        _conn = sqlite3.connect(config.DB_PATH, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA busy_timeout=5000")
        league.ensure_schema(_conn)
    return _conn


def _chat_id():
    raw = _db.get_setting("league_chat_id") if _db else None
    try:
        return int(raw) if raw else None
    except ValueError:
        return None


def _names():
    return {r[0]: r[1] for r in conn().execute("SELECT user_id, full_name FROM members")}


def _join(names):
    names = [n for n in names if n]
    if len(names) <= 1:
        return "".join(names)
    return "، ".join(names[:-1]) + " و " + names[-1]


def _button(text="باز کردن لیگ", screen=None):
    # t.me/<bot>?startapp=<screen> opens the Mini App on that screen (see start_param in js/app.js)
    link = APP_LINK + "=" + screen if screen and APP_LINK.endswith("?startapp") else APP_LINK
    return InlineKeyboardMarkup([[InlineKeyboardButton(text, url=link)]])


def _pairs_text(season_id, week, names, with_scores=False):
    lines = []
    for d in conn().execute("SELECT * FROM league_duels WHERE season_id = ? AND week = ? ORDER BY id", (season_id, week)):
        a = names.get(d["a_id"], "عضو پیشین")
        if d["b_id"] is None:
            lines.append(f"• {a} این هفته استراحت داره (+۱۵)")
        elif with_scores:
            b = names.get(d["b_id"], "عضو پیشین")
            win = names.get(d["winner_id"]) if d["winner_id"] else None
            lines.append(f"• {a} {d['a_points']} – {d['b_points']} {b}" + (f"  ← {win} برد" if win else "  (مساوی)"))
        else:
            lines.append(f"• {a} ⚔️ {names.get(d['b_id'], 'عضو پیشین')}")
    return "\n".join(lines)


def announcement_text(season_id, marker):
    s = league.season(conn(), season_id)
    names = _names()
    label = s["label"]
    if marker == "signup":
        return (f"🏁 ثبت‌نام لیگ {label} باز شد!\n"
                f"لیگ ماهانهٔ سلامتی: هر روز عادت‌های سالم، امتیاز، استریک و دوئل هفتگی.\n"
                f"تا شروع ماه ثبت‌نام کنید و ۵ عادت این ماه رو انتخاب کنید. حداقل {league.MIN_PLAYERS} نفر لازمه.\n"
                f"🍺 آخر جدول آبجوی همه رو می‌خره.")
    if marker == "skipped":
        return f"😴 لیگ {label} برگزار نمی‌شه؛ کمتر از {league.MIN_PLAYERS} نفر ثبت‌نام کردن. ماه بعد!"
    if marker == "kickoff":
        habits = [h["name"] for h in league._habit_meta(conn(), league.season_habits(conn(), season_id))]
        players = [names.get(u, "عضو پیشین") for u in league.participants(conn(), season_id)]
        return (f"🔥 لیگ {label} شروع شد!\n"
                f"عادت‌های این ماه: {_join(habits)}\n"
                f"بازیکن‌ها: {_join(players)}\n\n"
                f"⚔️ دوئل‌های هفتهٔ ۱:\n{_pairs_text(season_id, 1, names)}")
    if marker.startswith("week"):
        week = int(marker[4:])
        text = f"📊 نتیجهٔ دوئل‌های هفتهٔ {week} لیگ {label}:\n{_pairs_text(season_id, week, names, True)}"
        nxt = _pairs_text(season_id, week + 1, names)
        if nxt:
            last_week = league.scoring.n_weeks(league.n_days(s))
            text += f"\n\n⚔️ دوئل‌های هفتهٔ {week + 1}" + (" (امتیازها دو برابر!)" if week + 1 == last_week else "") + f":\n{nxt}"
        return text
    if marker == "final":
        champs = _join([names.get(u, "عضو پیشین") for u in league._ids(s["champion_ids"])])
        text = f"🏆 لیگ {label} تموم شد!\nقهرمان: {champs}\n"
        beer = [names.get(u, "عضو پیشین") for u in league._ids(s["beer_ids"])]
        if s["beer_kind"] == "single":
            text += f"🍺 {beer[0]} آبجوی همه رو می‌خره!"
        elif s["beer_kind"] == "split":
            text += f"🍺 {_join(beer)} مساوی ته جدولن و پول آبجو رو با هم تقسیم می‌کنن!"
        elif s["beer_kind"] == "coin":
            pool = _join([names.get(u, "عضو پیشین") for u in league._ids(s["coin_pool"])])
            text += f"🪙 {pool} مساوی ته جدولن. تا ۲۴ ساعت دوئل سکه رو تو اپ بزنید، وگرنه ربات خودش سکه می‌ندازه."
        return text
    if marker == "coin":
        loser = names.get(league._ids(s["beer_ids"])[0], "عضو پیشین")
        return f"🪙 سکه انداخته شد… {loser} آبجوی همه رو می‌خره! 🍺"
    return None


async def league_tick(context: ContextTypes.DEFAULT_TYPE):
    c = conn()
    try:
        league.advance(c)
    except Exception:
        logger.exception("league advance failed")
        return
    for row in league.expired_photos(c):
        full = os.path.realpath(os.path.join(PHOTO_DIR, row["photo_path"]))
        if full.startswith(os.path.realpath(PHOTO_DIR) + os.sep) and os.path.exists(full):
            try:
                os.remove(full)
            except OSError:
                continue
        league.forget_photo(c, row["id"])
    chat = _chat_id()
    if not chat:
        return
    await _announce_kudos(context, c, chat)
    await _announce_app_activity(context, c, chat)
    for season_id, marker in league.pending_announcements(c):
        text = announcement_text(season_id, marker)
        if not text:
            league.mark_announced(c, season_id, marker)
            continue
        try:
            await context.bot.send_message(chat, text, reply_markup=_button())
        except Exception:
            logger.warning("league announcement %s/%s failed; will retry", season_id, marker)
            return
        league.mark_announced(c, season_id, marker)


async def _announce_kudos(context, c, chat):
    """Post member-to-member +1s from the Mini App to the group, once each."""
    raw = _db.get_setting("kudos_announced_id")
    if raw is None:   # first run: don't post history
        last = c.execute("SELECT COALESCE(MAX(id), 0) FROM points").fetchone()[0]
        _db.set_setting("kudos_announced_id", str(last))
        return
    for row in kudos.unannounced(c, int(raw)):
        try:
            await context.bot.send_message(chat, f"✨ {row[2]} به {row[1]} یک امتیاز مثبت داد:\n«{row[3]}»")
        except Exception:
            logger.warning("kudos announcement %s failed; will retry", row[0])
            return
        _db.set_setting("kudos_announced_id", str(row[0]))


async def _announce_app_activity(context, c, chat):
    """New cases, appeals, results and news made in the app, posted to the group once each."""
    try:
        if group_feed.seed_if_new(c, _db.get_setting("group_feed_seeded")):
            _db.set_setting("group_feed_seeded", "1")
            return
        items = group_feed.pending(c)
    except Exception:
        logger.exception("group feed failed")
        return
    for kind, ref_id, text, label in items:
        if text:
            screen = "news" if kind == "news" else "cases"
            try:
                await context.bot.send_message(chat, text, reply_markup=_button(label, screen))
            except Exception:
                logger.warning("group post %s/%s failed; will retry", kind, ref_id)
                return
        group_feed.mark(c, kind, ref_id)


async def league_reminder(context: ContextTypes.DEFAULT_TYPE):
    chat, c = _chat_id(), conn()
    s = league.season_by_phase(c, "active")
    if not chat or not s:
        return
    today = league.local_today().isoformat()
    done = {r[0] for r in c.execute("SELECT DISTINCT user_id FROM league_checkins WHERE season_id = ? AND day = ? AND status = 'active'", (s["id"], today))}
    frozen = {r[0] for r in c.execute("SELECT user_id FROM league_freezes WHERE season_id = ? AND day = ?", (s["id"], today))}
    names = _names()
    lazy = [names.get(u, "عضو پیشین") for u in league.participants(c, s["id"]) if u not in done and u not in frozen]
    if lazy:
        await context.bot.send_message(chat, f"⏰ هنوز امروز هیچ عادتی تیک نزدن: {_join(lazy)}\nتا آخر شب وقت دارید!", reply_markup=_button("تیک زدن عادت‌ها"))


async def league_standings(context: ContextTypes.DEFAULT_TYPE):
    chat, c = _chat_id(), conn()
    s = league.season_by_phase(c, "active")
    if not chat or not s:
        return
    rows = league.compute_standings(c, s)
    if not rows:
        return
    names = _names()
    medals = ["🥇", "🥈", "🥉"]
    lines = [f"{medals[i]} {names.get(r['user_id'], 'عضو پیشین')} — {r['points']}" for i, r in enumerate(rows[:3])]
    bottom = league.scoring.bottom_tied(rows)
    if bottom:
        lines.append(f"🍺 منطقهٔ آبجو: {_join([names.get(u, 'عضو پیشین') for u in bottom])}")
    await context.bot.send_message(chat, f"📋 جدول لیگ {s['label']} — روز {league.day_no(s, league.local_today())}\n" + "\n".join(lines))


def make_leaguehere(is_master):
    async def cmd_leaguehere(update: Update, context: ContextTypes.DEFAULT_TYPE):
        chat = update.effective_chat
        if not await is_master(update, context):
            await update.effective_message.reply_text("⛔️ فقط ادمین اصلی می‌تواند گروه لیگ را تعیین کند.")
            return
        if not chat or chat.type not in ("group", "supergroup"):
            await update.effective_message.reply_text("این دستور را داخل گروه بفرستید.")
            return
        _db.set_setting("league_chat_id", str(chat.id))
        c = conn()
        for season_id, marker in league.pending_announcements(c):   # don't flood old news
            league.mark_announced(c, season_id, marker)
        await update.effective_message.reply_text("✅ پیام‌های لیگ از این به بعد در همین گروه فرستاده می‌شود.")
    return cmd_leaguehere


def make_leaguestart(is_master):
    async def cmd_leaguestart(update: Update, context: ContextTypes.DEFAULT_TYPE):
        if not await is_master(update, context):
            await update.effective_message.reply_text("⛔️ فقط ادمین اصلی می‌تواند فصل لیگ را شروع کند.")
            return
        c = conn()
        try:
            sid = league.start_trial(c)
        except league.LeagueError as error:
            reasons = {
                "a season is already open": "یک فصل لیگ همین الان باز است.",
                "this month already had a season": "این ماه قبلاً فصل داشته؛ منتظر ثبت‌نام ماه بعد بمانید.",
            }
            msg = reasons.get(str(error), "روزهای کمی از این ماه مانده؛ ثبت‌نام ماه بعد چند روز دیگر خودکار باز می‌شود.")
            await update.effective_message.reply_text("❌ " + msg)
            return
        s = league.season(c, sid)
        await update.effective_message.reply_text(
            f"✅ ثبت‌نام فصل آزمایشی لیگ {s['label']} باز شد!\n"
            f"فصل از فردا شروع می‌شود و تا آخر ماه ادامه دارد؛ تا آن موقع ثبت‌نام کنید و عادت‌ها را انتخاب کنید "
            f"(حداقل {league.MIN_PLAYERS} نفر).",
            reply_markup=_button("ثبت‌نام در لیگ"),
        )
        group = _chat_id()
        if not group:
            await update.effective_message.reply_text("ℹ️ برای اعلام‌ها در گروه، یک بار /leaguehere را داخل گروه بفرستید.")
        elif update.effective_chat and update.effective_chat.id == group:
            league.mark_announced(c, sid, "signup")   # this reply was the group announcement
    return cmd_leaguestart


# ---------------------------------------------------------------- one-time release teaser
# Posted once to the crew group shortly after a deploy that carries it. Change RELEASE_KEY for the
# next teaser; the setting remembers which ones already went out, so restarts never repeat it.
RELEASE_KEY = "release_2026_12_05"
RELEASE_TEASER = (
    "📦 دیشب یه چیزی وارد اپ شد…\n\n"
    "🔒 یه تب جدید که اسمش رو نمی‌گیم.\n"
    "🃏 یه دسته کارت که هنوز کسی ندیده — بعضی‌هاش Legendaryان.\n"
    "🫙 یه شیشه که منتظره پر شه.\n"
    "👀 و یه چیزایی که فقط وقتی جلوی چشمت باشه می‌فهمی.\n\n"
    "سؤال نپرسید. فقط اپ رو باز کنید."
)


def _crew_chat():
    """Where the crew talks: the league group if set, else the group the bot last ran a case in."""
    chat = _chat_id()
    if chat:
        return chat
    row = conn().execute("SELECT chat_id FROM strike_votes WHERE chat_id < 0 ORDER BY id DESC LIMIT 1").fetchone()
    return row[0] if row else None


async def announce_release(context: ContextTypes.DEFAULT_TYPE):
    if not _db or _db.get_setting(RELEASE_KEY):
        return
    chat = _crew_chat()
    if not chat:
        logger.info("release teaser: no crew group known yet")
        return
    try:
        await context.bot.send_message(chat, RELEASE_TEASER, reply_markup=_button("باز کن 👀"))
    except Exception:
        logger.warning("release teaser failed; will try on the next start")
        return
    _db.set_setting(RELEASE_KEY, "sent")


def register(app, db, is_master):
    """Call from bot.main() after the Application is built."""
    global _db
    _db = db
    conn()
    app.add_handler(CommandHandler("leaguehere", make_leaguehere(is_master)))
    app.add_handler(CommandHandler("leaguestart", make_leaguestart(is_master)))
    app.job_queue.run_repeating(league_tick, interval=60, first=20, name="league-tick")
    app.job_queue.run_daily(league_reminder, time=dtime(21, 0, tzinfo=league.TZ), name="league-reminder")
    app.job_queue.run_daily(league_standings, time=dtime(23, 30, tzinfo=league.TZ), name="league-standings")
    app.job_queue.run_once(announce_release, when=30, name="release-teaser")
