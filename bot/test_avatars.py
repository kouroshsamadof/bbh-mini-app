"""Profile photos: upload, see in the member list, fetch, replace, remove (throwaway files only)."""
import hashlib
import hmac
import http.client
import json
import os
from datetime import datetime, timezone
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

JPEG = b"\xff\xd8\xff\xe0" + b"0" * 2000


class Avatars(unittest.TestCase):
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
        self.path = str(Path(self.temp.name) / "a.db")
        self.db = Database(self.path)
        for uid in (101, 202):
            self.db.upsert_member(uid, "m" + str(uid), "عضو " + str(uid), None)
        api._conn = sqlite3.connect(self.path, check_same_thread=False)
        api._conn.row_factory = sqlite3.Row
        api.DB_PATH = self.path
        api._avatars_ready = None

    def tearDown(self):
        api._conn.close()
        api._conn = None
        self.db._conn.close()
        self.temp.cleanup()

    def request(self, method, path, body=None, uid=101, ctype="application/json"):
        fields = {"auth_date": str(int(datetime.now(timezone.utc).timestamp())),
                  "user": json.dumps({"id": uid, "first_name": "عضو", "username": "m" + str(uid)})}
        message = "\n".join(k + "=" + fields[k] for k in sorted(fields))
        secret = hmac.new(b"WebAppData", os.environ["BOT_TOKEN"].encode(), hashlib.sha256).digest()
        fields["hash"] = hmac.new(secret, message.encode(), hashlib.sha256).hexdigest()
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.request(method, path, body, {"X-Init-Data": urlencode(fields), "Content-Type": ctype})
        res = conn.getresponse()
        data = res.read()
        conn.close()
        return res.status, data

    def members(self):
        return {m["id"]: m for m in json.loads(self.request("GET", "/api/state")[1])["members"]}

    def test_upload_show_fetch_replace_remove(self):
        self.assertIsNone(self.members()[101]["photo"])
        status, data = self.request("POST", "/api/avatar", JPEG, ctype="image/jpeg")
        self.assertEqual(status, 200, data)
        v1 = json.loads(data)["photo"]
        self.assertEqual(self.members()[101]["photo"], v1)
        status, data = self.request("GET", "/api/avatar/101", uid=202)       # another member sees it
        self.assertEqual((status, data), (200, JPEG))
        self.assertEqual(self.request("GET", "/api/avatar/202")[0], 404)    # no photo yet
        self.request("POST", "/api/avatar", JPEG + b"x", ctype="image/jpeg")
        self.assertNotEqual(self.members()[101]["photo"], v1)                # new version, no stale cache
        self.assertEqual(self.request("POST", "/api/avatar/remove", b"{}")[0], 200)
        self.assertIsNone(self.members()[101]["photo"])
        self.assertEqual(self.request("GET", "/api/avatar/101")[0], 404)

    def test_rejects_bad_uploads_and_strangers(self):
        self.assertEqual(self.request("POST", "/api/avatar", JPEG, uid=999, ctype="image/jpeg")[0], 403)
        self.assertEqual(self.request("POST", "/api/avatar", b"GIF89a....", ctype="image/jpeg")[0], 400)
        self.assertEqual(self.request("POST", "/api/avatar", JPEG, ctype="image/png")[0], 415)
        self.assertEqual(self.request("POST", "/api/avatar", b"\xff\xd8\xff" + b"0" * 300000, ctype="image/jpeg")[0], 413)


if __name__ == "__main__":
    unittest.main()
