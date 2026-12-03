"""Member-to-member +1: limits, storage and scoring effect."""
from datetime import timedelta
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest

_tmp = tempfile.TemporaryDirectory()
os.environ.setdefault("BOT_TOKEN", "123456789:azizam-synthetic-test-token-only")
os.environ.setdefault("DB_PATH", str(Path(_tmp.name) / "bootstrap.db"))

from db import Database
import kudos
import league
import scoring


class Kudos(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        path = str(Path(self.temp.name) / "k.db")
        self.db = Database(path)
        for uid in (1, 2, 3):
            self.db.upsert_member(uid, "u%d" % uid, "عضو %d" % uid, None)
        self.conn = sqlite3.connect(path)
        self.now = league.utc_now()

    def tearDown(self):
        self.conn.close()
        self.db._conn.close()
        self.temp.cleanup()

    def test_give_once_per_day_and_reason_required(self):
        with self.assertRaises(kudos.KudosError):
            kudos.give(self.conn, 1, "عضو 1", 2, " ", self.now)
        with self.assertRaises(kudos.KudosError):
            kudos.give(self.conn, 1, "عضو 1", 1, "خودم", self.now)
        kudos.give(self.conn, 1, "عضو 1", 2, "کمک کرد", self.now)
        with self.assertRaises(kudos.KudosError) as err:
            kudos.give(self.conn, 1, "عضو 1", 3, "دوباره", self.now)
        self.assertEqual(err.exception.status, 429)

    def test_same_target_once_a_week(self):
        kudos.give(self.conn, 1, "عضو 1", 2, "یک", self.now)
        with self.assertRaises(kudos.KudosError):
            kudos.give(self.conn, 1, "عضو 1", 2, "دو", self.now + timedelta(days=2))
        kudos.give(self.conn, 1, "عضو 1", 3, "سه", self.now + timedelta(days=2))
        kudos.give(self.conn, 1, "عضو 1", 2, "هشت روز بعد", self.now + timedelta(days=8))

    def test_plus_counts_in_the_court_score(self):
        kudos.give(self.conn, 1, "عضو 1", 2, "کار خوب", self.now)
        counts = self.conn.execute("SELECT type, COUNT(*) FROM points WHERE target_id = 2 GROUP BY type").fetchall()
        self.assertEqual(dict(counts), {"plus": 1})
        self.assertEqual(scoring.summarize(0, 0, 1)["final"], 1)

    def test_feed_and_unannounced(self):
        pid = kudos.give(self.conn, 1, "عضو 1", 2, "کمک", self.now)
        self.assertEqual(kudos.feed(self.conn)[0]["reason"], "کمک")
        self.assertEqual([r[0] for r in kudos.unannounced(self.conn, 0)], [pid])
        self.assertEqual(kudos.unannounced(self.conn, pid), [])


if __name__ == "__main__":
    unittest.main()
