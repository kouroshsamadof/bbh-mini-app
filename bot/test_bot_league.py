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


if __name__ == "__main__":
    unittest.main()
