"""«جق‌شمار»: stopwatch, jars, streaks, calendar and the API (throwaway SQLite, no network)."""
import hashlib
import hmac
import http.client
import json
import os
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from urllib.parse import urlencode

_bootstrap = tempfile.TemporaryDirectory()
os.environ["BOT_TOKEN"] = "123456789:azizam-synthetic-test-token-only"
os.environ["DB_PATH"] = str(Path(_bootstrap.name) / "bootstrap.db")
os.environ["SHARED_DB"] = os.environ["DB_PATH"]

import api_server as api
from db import Database
import faps
import league as L

NAMES = {1: "آرین", 2: "سینا"}


def at(day, hour=12, minute=0, second=0):
    return datetime.combine(day, time(hour, minute, second), tzinfo=L.TZ).astimezone(timezone.utc)


class FapLogic(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = sqlite3.connect(str(Path(self.tmp.name) / "f.db"), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        faps.ensure_schema(self.conn)
        self.day = datetime(2026, 12, 5).date()

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def session(self, uid, day, seconds=300, hour=22):
        faps.start(self.conn, uid, at(day, hour))
        return faps.stop(self.conn, uid, at(day, hour) + timedelta(seconds=seconds))

    def test_stopwatch_times_the_session(self):
        first = faps.start(self.conn, 1, at(self.day, 22))
        self.assertEqual(faps.start(self.conn, 1, at(self.day, 22, 1))["id"], first["id"])   # tapping twice: same one
        r = faps.stop(self.conn, 1, at(self.day, 22, 7, 30))
        self.assertEqual((r["seconds"], r["count"], r["jars"], r["jarFill"], r["jarFilled"]), (450, 1, 0, 1, False))
        with self.assertRaises(faps.FapError):
            faps.stop(self.conn, 1, at(self.day, 23))                 # nothing running

    def test_accidental_tap_is_discarded_and_forgotten_stopwatch_capped(self):
        faps.start(self.conn, 1, at(self.day, 10))
        with self.assertRaises(faps.FapError) as err:
            faps.stop(self.conn, 1, at(self.day, 10, 0, 4))
        self.assertEqual(err.exception.status, 422)
        self.assertEqual(faps.overview(self.conn, 1, NAMES, at(self.day, 11))["me"]["count"], 0)
        faps.start(self.conn, 1, at(self.day, 1))
        self.assertEqual(faps.stop(self.conn, 1, at(self.day, 9))["seconds"], faps.MAX_SECONDS)

    def test_a_jar_fills_every_jar_size_sessions(self):
        for n in range(faps.JAR_SIZE - 1):
            self.assertFalse(self.session(1, self.day - timedelta(days=n))["jarFilled"])
        r = self.session(1, self.day, hour=23)
        self.assertTrue(r["jarFilled"])
        self.assertEqual((r["jars"], r["jarFill"]), (1, 0))

    def test_streaks_calendar_and_board(self):
        for n in (0, 1, 2, 5):
            self.session(1, self.day - timedelta(days=n))
        self.session(1, self.day, seconds=60, hour=23)
        self.session(2, self.day - timedelta(days=1), seconds=900)
        faps.start(self.conn, 2, at(self.day, 21, 59))
        o = faps.overview(self.conn, 1, NAMES, at(self.day, 22, 0))
        me = o["me"]
        self.assertEqual((me["count"], me["today"], me["streak"], me["bestStreak"], me["daysSince"]), (5, 2, 3, 3, 0))
        self.assertEqual((me["fastestSeconds"], me["longestSeconds"]), (60, 300))
        self.assertEqual(o["board"][0]["userId"], 1)
        sina = next(c for c in o["board"] if c["userId"] == 2)
        self.assertTrue(sina["running"])                         # stopwatch on right now
        self.assertEqual(sina["streak"], 1)                       # yesterday still counts
        today = o["calendar"][-1]
        self.assertEqual((today["day"], today["count"], today["users"]), (self.day.isoformat(), 2, {1: 2}))
        self.assertEqual(datetime.fromisoformat(o["calendar"][0]["day"]).weekday(), 5)   # weeks start Saturday
        self.assertEqual(o["crew"]["running"], 1)

    def test_log_afterwards_and_delete(self):
        r = faps.log(self.conn, 1, 12, 1, now=at(self.day, 9))
        self.assertEqual((r["count"], r["seconds"]), (1, 720))
        o = faps.overview(self.conn, 1, NAMES, at(self.day, 9))
        self.assertEqual(o["me"]["recent"][0]["day"], (self.day - timedelta(days=1)).isoformat())
        self.assertIsNone(o["me"]["avgSeconds"])                  # logged ones don't count as timed
        for bad in ((0, 0), (181, 0), (5, 3), ("5", 0)):
            with self.assertRaises(faps.FapError):
                faps.log(self.conn, 1, *bad, now=at(self.day, 9))
        with self.assertRaises(faps.FapError):
            faps.delete(self.conn, 2, o["me"]["recent"][0]["id"])   # not yours
        faps.delete(self.conn, 1, o["me"]["recent"][0]["id"])
        self.assertEqual(faps.overview(self.conn, 1, NAMES, at(self.day, 9))["me"]["count"], 0)


class FapApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = api.ThreadingHTTPServer(("127.0.0.1", 0), api.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = str(Path(self.temp.name) / "api.db")
        self.db = Database(self.path)
        self.db.upsert_member(101, "m101", "عضو اول", None)
        api._conn = sqlite3.connect(self.path, check_same_thread=False)
        api._conn.row_factory = sqlite3.Row

    def tearDown(self):
        api._conn.close()
        api._conn = None
        self.db._conn.close()
        self.temp.cleanup()

    def request(self, method, path, data=None, uid=101):
        fields = {"auth_date": str(int(datetime.now(timezone.utc).timestamp())),
                  "user": json.dumps({"id": uid, "first_name": "عضو", "username": "m" + str(uid)})}
        message = "\n".join(k + "=" + fields[k] for k in sorted(fields))
        secret = hmac.new(b"WebAppData", os.environ["BOT_TOKEN"].encode(), hashlib.sha256).digest()
        fields["hash"] = hmac.new(secret, message.encode(), hashlib.sha256).hexdigest()
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.request(method, path, json.dumps(data) if data is not None else None,
                     {"X-Init-Data": urlencode(fields), "Content-Type": "application/json"})
        res = conn.getresponse()
        out = res.status, json.load(res)
        conn.close()
        return out

    def test_members_only_and_round_trip(self):
        self.assertEqual(self.request("GET", "/api/fap", uid=999)[0], 403)
        self.assertEqual(self.request("POST", "/api/fap/start", {}, uid=999)[0], 403)
        status, body = self.request("POST", "/api/fap/start", {})
        self.assertEqual(status, 200)
        self.assertTrue(body["startedAt"])
        self.assertEqual(self.request("GET", "/api/fap")[1]["me"]["runningSince"], body["startedAt"])
        self.assertEqual(self.request("POST", "/api/fap/stop", {})[0], 422)          # too short: discarded
        status, body = self.request("POST", "/api/fap/log", {"minutes": 9, "days_ago": 0})
        self.assertEqual((status, body["count"]), (200, 1))
        self.assertEqual(self.request("POST", "/api/fap/log", {"minutes": 999})[0], 400)
        o = self.request("GET", "/api/fap")[1]
        self.assertEqual((o["me"]["count"], o["jarSize"], o["crew"]["count"]), (1, faps.JAR_SIZE, 1))


if __name__ == "__main__":
    unittest.main()
