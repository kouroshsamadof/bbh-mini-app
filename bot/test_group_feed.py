"""Group posts for app activity: once each, no history flood, sensible wording."""
import os
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

_bootstrap = tempfile.TemporaryDirectory()
os.environ.setdefault("BOT_TOKEN", "123456789:azizam-synthetic-test-token-only")
os.environ["DB_PATH"] = str(Path(_bootstrap.name) / "bootstrap.db")

from db import Database
import group_feed
import strike_cases as cases


class GroupFeed(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Database(str(Path(self.temp.name) / "feed.db"))
        self.conn = self.db._conn
        cases.ensure_schema(self.conn)
        for uid, name in [(1, "علی"), (2, "رضا"), (3, "سینا")]:
            self.db.upsert_member(uid, "m" + str(uid), name, None)

    def tearDown(self):
        self.conn.close()
        self.temp.cleanup()

    def open_case(self, target=2, minutes=60, reason="دیر آمد"):
        now = cases.utc_now()
        return cases.create_case(self.conn, 0, target, 1, "علی", reason, now=now,
                                 closes_at=cases.timestamp(now + timedelta(minutes=minutes)))

    def news(self, text="امشب ساعت ۹"):
        with self.conn:
            return self.conn.execute("INSERT INTO news(chat_id, author_id, author_name, content, created_at) "
                                     "VALUES (0, 3, 'سینا', ?, '2026-12-05T10:00:00')", (text,)).lastrowid

    def post_all(self):
        items = group_feed.pending(self.conn)
        for kind, ref, _text, _label in items:
            group_feed.mark(self.conn, kind, ref)
        return [(k, r, t) for k, r, t, _ in items if t]

    def test_first_run_posts_nothing_old(self):
        self.open_case()
        self.news()
        self.assertTrue(group_feed.seed_if_new(self.conn, None))
        self.assertEqual(group_feed.pending(self.conn), [])
        self.assertFalse(group_feed.seed_if_new(self.conn, "1"))

    def test_new_case_result_and_news_are_posted_once(self):
        group_feed.seed_if_new(self.conn, None)
        case_id = self.open_case()
        posts = self.post_all()
        self.assertEqual([(k, r) for k, r, _ in posts], [("case", case_id)])
        self.assertIn("رضا", posts[0][2])
        self.assertIn("دیر آمد", posts[0][2])
        self.assertIn("۱ ساعت", posts[0][2])
        self.assertEqual(self.post_all(), [])            # not twice

        cases.cast_vote(self.conn, case_id, 3, "سینا", "strike")
        with self.conn:
            self.conn.execute("UPDATE strike_votes SET closes_at = ? WHERE id = ?",
                              (cases.timestamp(cases.utc_now() - timedelta(minutes=1)), case_id))
        cases.finish_case(self.conn, case_id)
        posts = self.post_all()
        self.assertEqual([(k, r) for k, r, _ in posts], [("result", case_id)])
        self.assertIn("استرایک ثبت شد", posts[0][2])
        self.assertIn("۱ در برابر ۰", posts[0][2])

        news_id = self.news("x" * 900)
        posts = self.post_all()
        self.assertEqual([(k, r) for k, r, _ in posts], [("news", news_id)])
        self.assertLess(len(posts[0][2]), 700)
        self.assertEqual(self.post_all(), [])

    def test_bot_group_cases_are_left_to_the_bot(self):
        group_feed.seed_if_new(self.conn, None)
        now = cases.utc_now()
        cases.create_case(self.conn, -100123, 2, 1, "علی", "x", now=now,
                          closes_at=cases.timestamp(now + timedelta(minutes=5)))
        self.assertEqual(group_feed.pending(self.conn), [])


if __name__ == "__main__":
    unittest.main()
