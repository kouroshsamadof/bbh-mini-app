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
from unittest.mock import patch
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
        me = faps.overview(self.conn, 1, NAMES, at(self.day, 10))["me"]
        self.assertEqual(me["count"], 1)                          # it fills the jar…
        self.assertIsNone(me["longestSeconds"])                   # …but isn't a 3-hour marathon
        faps.start(self.conn, 2, at(self.day, 10))
        self.assertEqual(faps.overview(self.conn, 1, NAMES, at(self.day, 12))["live"], [])   # forgotten: not live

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

    def test_perks(self):
        r = self.session(1, self.day, seconds=40, hour=3)        # 3am, 40 seconds
        self.assertEqual({p["key"] for p in r["newPerks"]}, {"first", "quick", "owl"})
        r = self.session(1, self.day, seconds=25 * 60, hour=7)
        self.assertEqual({p["key"] for p in r["newPerks"]}, {"marathon", "breakfast", "double"})
        self.assertEqual(self.session(1, self.day, seconds=100, hour=12)["newPerks"][0]["key"], "hattrick")
        self.assertEqual(self.session(1, self.day, seconds=100, hour=13)["newPerks"], [])   # nothing new
        r = self.session(1, self.day, seconds=100, hour=14)
        self.assertEqual([(p["key"], p["rarity"]) for p in r["newPerks"]], [("pentakill", "legendary")])
        for n in range(1, 7):
            self.session(1, self.day + timedelta(days=n))
        o = faps.overview(self.conn, 1, NAMES, at(self.day + timedelta(days=6), 23))
        got = {p["key"] for p in o["me"]["perkList"] if p["got"]}
        self.assertTrue({"iron", "jar1"} <= got)
        card = next(p for p in o["me"]["perkList"] if p["key"] == "pentakill")
        self.assertEqual((card["rarity"], card["owners"], card["number"]), ("legendary", ["آرین"], 13))
        self.assertEqual(len(o["me"]["perkList"]), 15)
        self.assertGreater(o["me"]["cardScore"], 12)
        self.assertNotIn("monk", got)
        o = faps.overview(self.conn, 1, NAMES, at(self.day + timedelta(days=14), 12))
        self.assertIn("🧘", o["me"]["perks"])                     # a week dry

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
        for uid, name in ((101, "عضو اول"), (202, "عضو دوم"), (303, "عضو سوم")):
            self.db.upsert_member(uid, "m" + str(uid), name, None)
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

    def test_alerts_cheers_and_mute(self):
        sent = []
        fake = lambda db, conn, lock, title, body, url="./", tag=None, to=None, exclude=(), wait=False: sent.append(
            {"title": title, "body": body, "tag": tag, "to": to, "exclude": set(exclude)})
        with patch("push.send", fake):
            self.request("POST", "/api/fap/mute", {"muted": True}, uid=303)
            self.request("POST", "/api/fap/start", {})
            self.assertEqual(len(sent), 1)
            self.assertIn("شروع کرد", sent[0]["title"])
            self.assertEqual(sent[0]["tag"], "fap-101")
            self.assertEqual(sent[0]["exclude"], {101, 303})           # not me, not the muted one
            self.request("POST", "/api/fap/cancel", {})
            self.assertIn("نصفه ول کرد", sent[1]["title"])
            self.request("POST", "/api/fap/start", {})                 # restart right away: no second "started"
            self.assertEqual(len(sent), 2)
            # cheering: only the one running gets it, once per 45s, never yourself
            self.assertEqual(self.request("POST", "/api/fap/cheer", {"user_id": 101}, uid=202)[1]["sent"], True)
            self.assertEqual(sent[-1]["to"], [101])
            self.assertIn("تشویقت", sent[-1]["title"])
            self.assertEqual(self.request("POST", "/api/fap/cheer", {"user_id": 101}, uid=202)[1]["sent"], False)
            self.assertEqual(self.request("POST", "/api/fap/cheer", {"user_id": 101})[0], 400)
            self.assertEqual(self.request("POST", "/api/fap/cheer", {"user_id": 202}, uid=303)[0], 409)   # 202 isn't going
            o = self.request("GET", "/api/fap", uid=202)[1]
            self.assertEqual([(l["userId"], l["cheers"]) for l in o["live"]], [(101, 1)])
            self.assertEqual([e["kind"] for e in o["events"]][:2], ["start", "cancel"])
            self.assertTrue(self.request("GET", "/api/fap", uid=303)[1]["muted"])
            self.request("POST", "/api/fap/log", {"minutes": 4})
            self.assertIn("تموم کرد", sent[-1]["title"])
            self.assertIn("اولین قطره", sent[-1]["body"])            # new perk folded into the same alert


if __name__ == "__main__":
    unittest.main()
