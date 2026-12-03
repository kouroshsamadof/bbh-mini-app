"""League HTTP endpoints against an isolated database (no Telegram)."""
from datetime import timedelta
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

_bootstrap = tempfile.TemporaryDirectory()
os.environ["BOT_TOKEN"] = "123456789:azizam-synthetic-test-token-only"
os.environ["DB_PATH"] = str(Path(_bootstrap.name) / "bootstrap.db")
os.environ["SHARED_DB"] = os.environ["DB_PATH"]
os.environ["MASTER_ADMIN_IDS"] = "999"
os.environ["MASTER_ADMIN_USERNAMES"] = "test_owner"

import api_server as api
from db import Database
import league as L
from test_league import at

JPEG = b"\xff\xd8\xff\xe0" + b"0" * 200


class LeagueApi(unittest.TestCase):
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
        self.path = str(Path(self.temp.name) / "league.db")
        self.db = Database(self.path)
        for uid in (101, 202, 303, 404):
            self.db.upsert_member(uid, "member" + str(uid), "عضو " + str(uid), None)
        api._conn = sqlite3.connect(self.path, check_same_thread=False)
        api._conn.row_factory = sqlite3.Row
        api._conn.execute("PRAGMA busy_timeout=5000")
        api.LEAGUE_PHOTO_DIR = str(Path(self.temp.name) / "photos")
        conn = api._league_conn()
        # Put the API clock inside a running season: sign-up last month, season active today.
        _, _, _, last = L.period_of(L.local_today())
        self.today = L.local_today()
        _, _, start, end = L.period_of(self.today)
        conn.execute("INSERT INTO league_seasons(period, label, phase, starts_on, ends_on, created_at) VALUES ('t','آزمایش','signup',?,?,'x')",
                     (start.isoformat(), end.isoformat()))
        conn.commit()
        sid = conn.execute("SELECT id FROM league_seasons").fetchone()[0]
        for uid in (101, 202, 303):
            L.vote_habits(conn, uid, ["water", "read", "move", "journal", "sleep"])
        L.advance(conn)
        self.sid = sid

    def tearDown(self):
        api._conn.close()
        api._conn = None
        api._league_ready = None
        api._reactions_ready = None
        self.db._conn.close()
        self.temp.cleanup()

    def request(self, method, path, data=None, uid=101, raw=None, ctype="application/json", auth_age=0):
        fields = {"auth_date": str(int(time.time()) - auth_age),
                  "user": json.dumps({"id": uid, "first_name": "عضو", "username": "member" + str(uid)})}
        message = "\n".join(k + "=" + fields[k] for k in sorted(fields))
        secret = hmac.new(b"WebAppData", os.environ["BOT_TOKEN"].encode(), hashlib.sha256).digest()
        fields["hash"] = hmac.new(secret, message.encode(), hashlib.sha256).hexdigest()
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        body = raw if raw is not None else (json.dumps(data) if data is not None else None)
        conn.request(method, path, body, {"X-Init-Data": urlencode(fields), "Content-Type": ctype})
        response = conn.getresponse()
        payload = response.read()
        conn.close()
        if response.getheader("Content-Type", "").startswith("application/json"):
            return response.status, json.loads(payload)
        return response.status, payload

    def test_state_and_checkin_flow(self):
        status, body = self.request("GET", "/api/league")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["season"]["phase"], "active")
        self.assertTrue(body["season"]["joined"])
        status, body = self.request("POST", "/api/league/checkin", {"habit": "water"})
        self.assertEqual(status, 200, body)
        cid = body["checkinId"]
        _, state = self.request("GET", "/api/league")
        self.assertEqual(state["season"]["me"]["today"][0]["checkinId"], cid)
        self.assertEqual(self.request("POST", "/api/league/checkin", {"habit": "family"})[0], 400)
        self.assertEqual(self.request("POST", "/api/league/checkin", {"habit": "water"}, uid=404)[0], 403)

    def test_photo_upload_view_and_replace(self):
        cid = self.request("POST", "/api/league/checkin", {"habit": "read"})[1]["checkinId"]
        status, _ = self.request("POST", f"/api/league/photo?checkin={cid}", raw=JPEG, ctype="image/jpeg")
        self.assertEqual(status, 200)
        first = L.photo_path(api._league_conn(), cid)
        status, img = self.request("GET", f"/api/league/photo/{cid}", uid=404)   # any member can see
        self.assertEqual((status, img[:3]), (200, JPEG[:3]))
        self.request("POST", f"/api/league/photo?checkin={cid}", raw=JPEG, ctype="image/jpeg")
        self.assertFalse(os.path.exists(api._photo_file(first)))                 # old file removed
        self.assertEqual(self.request("POST", f"/api/league/photo?checkin={cid}", raw=JPEG, ctype="image/jpeg", uid=202)[0], 404)
        self.assertEqual(self.request("POST", f"/api/league/photo?checkin={cid}", raw=b"GIF89a", ctype="image/jpeg")[0], 400)
        self.assertEqual(self.request("POST", f"/api/league/photo?checkin={cid}", raw=JPEG, ctype="image/png")[0], 415)
        self.request("POST", "/api/league/uncheck", {"habit": "read"})
        self.assertIsNone(L.photo_path(api._league_conn(), cid))

    def test_cap_endpoints(self):
        cid = self.request("POST", "/api/league/checkin", {"habit": "move"})[1]["checkinId"]
        self.assertEqual(self.request("POST", "/api/league/cap", {"checkin_id": cid})[0], 400)      # own
        status, body = self.request("POST", "/api/league/cap", {"checkin_id": cid}, uid=202)
        self.assertEqual(status, 200, body)
        self.assertEqual(self.request("POST", "/api/league/cap-vote", {"cap_id": body["capId"], "vote": "real"}, uid=303)[0], 200)
        self.assertEqual(self.request("POST", "/api/league/cap-vote", {"cap_id": body["capId"], "vote": "nope"}, uid=303)[0], 400)
        _, state = self.request("GET", "/api/league", uid=303)
        self.assertEqual(state["season"]["caps"][0]["myVote"], "real")

    def test_admin_only_and_expired_login(self):
        self.assertEqual(self.request("POST", "/api/league/admin/remove-participant", {"season_id": self.sid, "user_id": 202})[0], 403)
        self.assertEqual(self.request("GET", "/api/league", auth_age=2 * 24 * 3600)[0], 401)

    def test_member_plus_endpoint(self):
        self.assertEqual(self.request("POST", "/api/plus", {"target_id": 202, "reason": "کمک کرد"})[0], 200)
        self.assertEqual(self.request("POST", "/api/plus", {"target_id": 303, "reason": "باز"})[0], 429)
        self.assertEqual(self.request("POST", "/api/plus", {"target_id": 202, "reason": "x"}, uid=9999)[0], 403)
        status, body = self.request("GET", "/api/plus-feed")
        self.assertEqual(status, 200)
        self.assertEqual(body["feed"][0]["targetId"], 202)
        self.assertEqual(body["givenToday"], 1)

    def test_posting_news_keeps_a_registered_name(self):
        self.assertEqual(self.request("POST", "/api/register", {"name": "نام دلخواه"})[0], 200)
        self.assertEqual(self.request("POST", "/api/news", {"content": "سلام بچه‌ها"})[0], 200)
        name = api._get_conn().execute("SELECT full_name FROM members WHERE user_id = 101").fetchone()[0]
        self.assertEqual(name, "نام دلخواه")

    def test_news_reactions_toggle(self):
        status, body = self.request("POST", "/api/news", {"content": "پنجشنبه کافه"})
        self.assertEqual(status, 200, body)
        nid = body["id"]
        self.assertEqual(self.request("POST", "/api/news/react", {"news_id": nid, "reaction": "lame"})[1]["added"], True)
        self.request("POST", "/api/news/react", {"news_id": nid, "reaction": "lame"}, uid=202)
        self.request("POST", "/api/news/react", {"news_id": nid, "reaction": "fire"}, uid=202)
        _, news = self.request("GET", "/api/news")
        post = next(n for n in news["news"] if n["id"] == nid)
        self.assertEqual(post["reactions"], {"lame": 2, "fire": 1})
        self.assertEqual(post["myReactions"], ["lame"])
        status, body = self.request("POST", "/api/news/react", {"news_id": nid, "reaction": "lame"})
        self.assertEqual((status, body["added"], body["reactions"]["lame"]), (200, False, 1))
        self.assertEqual(self.request("POST", "/api/news/react", {"news_id": nid, "reaction": "poop"})[0], 400)
        self.assertEqual(self.request("POST", "/api/news/react", {"news_id": 99999, "reaction": "fire"})[0], 404)
        self.assertEqual(self.request("POST", "/api/news/react", {"news_id": nid, "reaction": "fire"}, uid=9999)[0], 403)

    def test_large_photo_rejected(self):
        cid = self.request("POST", "/api/league/checkin", {"habit": "water"})[1]["checkinId"]
        big = b"\xff\xd8\xff" + b"0" * (api.LEAGUE_PHOTO_MAX + 10)
        self.assertEqual(self.request("POST", f"/api/league/photo?checkin={cid}", raw=big, ctype="image/jpeg")[0], 413)


if __name__ == "__main__":
    unittest.main()
