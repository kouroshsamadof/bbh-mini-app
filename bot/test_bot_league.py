"""Group posts from the league tick, with a fake Telegram bot."""
import asyncio
import os
from pathlib import Path
import tempfile
import unittest
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_tmp = tempfile.TemporaryDirectory()
os.environ["BOT_TOKEN"] = "123456789:azizam-synthetic-test-token-only"
os.environ["DB_PATH"] = str(Path(_tmp.name) / "bot.db")

import bot_league
import league as L
from db import Database


class BotLeague(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        path = str(Path(self.temp.name) / "league.db")
        self.db = Database(path)
        for uid in (1, 2, 3):
            self.db.upsert_member(uid, "u" + str(uid), "عضو " + str(uid), None)
        bot_league._conn = None
        bot_league._db = self.db
        self.patch = patch.object(bot_league.config, "DB_PATH", path)
        self.patch.start()
        c = bot_league.conn()
        today = L.local_today()
        _, _, start, end = L.period_of(today)
        c.execute("INSERT INTO league_seasons(period, label, phase, starts_on, ends_on, created_at) VALUES ('t','آزمایش','signup',?,?,'x')",
                  (start.isoformat(), end.isoformat()))
        c.commit()
        for uid in (1, 2, 3):
            L.vote_habits(c, uid, ["water", "read"])
        self.sent = AsyncMock()
        self.ctx = SimpleNamespace(bot=SimpleNamespace(send_message=self.sent))

    def tearDown(self):
        self.patch.stop()
        bot_league._conn.close()
        bot_league._conn = None
        self.db._conn.close()
        self.temp.cleanup()

    def test_no_posts_until_group_is_set(self):
        asyncio.run(bot_league.league_tick(self.ctx))
        self.sent.assert_not_called()

    def test_kickoff_posted_once(self):
        self.db.set_setting("league_chat_id", "-100")
        asyncio.run(bot_league.league_tick(self.ctx))
        texts = [c.args[1] for c in self.sent.call_args_list]
        self.assertTrue(any("شروع شد" in t for t in texts), texts)
        self.sent.reset_mock()
        asyncio.run(bot_league.league_tick(self.ctx))
        self.sent.assert_not_called()

    def test_reminder_names_players_without_checkins(self):
        self.db.set_setting("league_chat_id", "-100")
        asyncio.run(bot_league.league_tick(self.ctx))
        L.check_in(bot_league.conn(), 1, "water")
        self.sent.reset_mock()
        asyncio.run(bot_league.league_reminder(self.ctx))
        text = self.sent.call_args.args[1]
        self.assertIn("عضو 2", text)
        self.assertNotIn("عضو 1", text)


class LeagueStartCommand(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        path = str(Path(self.temp.name) / "start.db")
        self.db = Database(path)
        bot_league._conn = None
        bot_league._db = self.db
        self.patch = patch.object(bot_league.config, "DB_PATH", path)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        if bot_league._conn is not None:
            bot_league._conn.close()
        bot_league._conn = None
        self.db._conn.close()
        self.temp.cleanup()

    def run_cmd(self, master):
        reply = AsyncMock()
        update = SimpleNamespace(effective_message=SimpleNamespace(reply_text=reply), effective_chat=SimpleNamespace(id=5, type="private"))
        async def is_master(u, c):
            return master
        asyncio.run(bot_league.make_leaguestart(is_master)(update, SimpleNamespace()))
        return [c.args[0] for c in reply.call_args_list]

    def test_only_admin_can_start(self):
        self.assertIn("⛔️", self.run_cmd(False)[0])

    def test_admin_starts_or_gets_a_clear_reason(self):
        _, _, _, last = L.period_of(L.local_today())
        text = self.run_cmd(True)[0]
        if (last - L.local_today()).days >= L.MIN_TRIAL_DAYS:
            self.assertIn("✅", text)
            self.assertIsNotNone(L.season_by_phase(bot_league.conn(), "signup"))
        else:
            self.assertIn("❌", text)

class ReleaseTeaser(BotLeague):
    def test_posts_once_to_the_crew_group(self):
        self.db.set_setting("league_chat_id", "-100777")
        asyncio.run(bot_league.announce_release(self.ctx))
        asyncio.run(bot_league.announce_release(self.ctx))        # a restart: not again
        self.assertEqual(self.sent.await_count, 1)
        chat, text = self.sent.await_args.args[:2]
        self.assertEqual(chat, -100777)
        self.assertIn("اپ رو باز کنید", text)

    def test_waits_until_a_group_is_known(self):
        asyncio.run(bot_league.announce_release(self.ctx))
        self.sent.assert_not_awaited()
        self.assertIsNone(self.db.get_setting(bot_league.RELEASE_KEY))


if __name__ == "__main__":
    unittest.main()
