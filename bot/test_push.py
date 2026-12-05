"""Push notifications: key, subscriptions and who gets what. The push service itself is mocked."""
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import sqlite3
import stat
import tempfile
import threading
import unittest
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlencode

_bootstrap = tempfile.TemporaryDirectory()
os.environ["BOT_TOKEN"] = "123456789:azizam-synthetic-test-token-only"
os.environ["DB_PATH"] = str(Path(_bootstrap.name) / "bootstrap.db")
os.environ["SHARED_DB"] = os.environ["DB_PATH"]
os.environ["MASTER_ADMIN_IDS"] = "999"
os.environ["VAPID_KEY_FILE"] = str(Path(_bootstrap.name) / "vapid_private.pem")

import api_server as api
from db import Database
import push
import strike_cases as cases


class InlineThread:
    """Run the delivery thread synchronously so the test can see what was sent."""
    def __init__(self, target, args=(), daemon=None):
        self.target, self.args = target, args

    def start(self):
        self.target(*self.args)


def subscription(n):
    return {"endpoint": f"https://push.example.test/{n}", "keys": {"p256dh": "B" * 87, "auth": "a" * 22}}


class PushApi(unittest.TestCase):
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
        self.path = str(Path(self.temp.name) / "push.db")
        self.db = Database(self.path)
        for uid, name in [(101, "عضو اول"), (202, "عضو دوم"), (303, "عضو سوم")]:
            self.db.upsert_member(uid, "member" + str(uid), name, None)
        api._conn = None
        api.DB_PATH = self.path
        self.sent = []
        self.gone = set()
        self.refused = set()
        self.claims = []

        def fake_webpush(subscription_info, data, **kwargs):
            from pywebpush import WebPushException
            endpoint = subscription_info["endpoint"]
            self.claims.append(dict(kwargs["vapid_claims"]))
            if endpoint in self.gone:
                raise WebPushException("gone", response=SimpleNamespace(status_code=410))
            if endpoint in self.refused:
                raise WebPushException("refused", response=SimpleNamespace(status_code=403, text='{"reason":"BadJwtToken"}'))
            self.sent.append((endpoint, json.loads(data)))
        self.patches = [patch("pywebpush.webpush", fake_webpush), patch.object(push.threading, "Thread", InlineThread)]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        if api._conn is not None:
            api._conn.close()
        api._conn = None
        self.db._conn.close()
        self.temp.cleanup()

    def request(self, method, path, data=None, uid=101, signed=True):
        fields = {"auth_date": str(int(cases.utc_now().timestamp())),
                  "user": json.dumps({"id": uid, "first_name": "عضو" + str(uid), "username": "member" + str(uid)})}
        message = "\n".join(k + "=" + fields[k] for k in sorted(fields))
        secret = hmac.new(b"WebAppData", os.environ["BOT_TOKEN"].encode(), hashlib.sha256).digest()
        fields["hash"] = hmac.new(secret, message.encode(), hashlib.sha256).hexdigest()
        headers = {"Content-Type": "application/json"}
        if signed:
            headers["X-Init-Data"] = urlencode(fields)
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.request(method, path, json.dumps(data) if data is not None else None, headers)
        response = conn.getresponse()
        body = json.loads(response.read() or b"null")
        conn.close()
        return response.status, body

    def subscribe_all(self):
        for uid in (101, 202, 303):
            self.assertEqual(self.request("POST", "/api/push/subscribe", {"subscription": subscription(uid)}, uid=uid)[0], 200)

    def recipients(self):
        return sorted(int(e.rsplit("/", 1)[1]) for e, _ in self.sent)

    def test_key_is_created_once_and_kept_private(self):
        status, body = self.request("GET", "/api/push/key", signed=False)
        self.assertEqual(status, 200)
        self.assertEqual(len(body["publicKey"]), 87)   # 65-byte P-256 point, base64url
        self.assertEqual(self.request("GET", "/api/push/key")[1]["publicKey"], body["publicKey"])
        mode = stat.S_IMODE(os.stat(os.environ["VAPID_KEY_FILE"]).st_mode)
        self.assertEqual(mode, 0o600)

    def test_subscribe_status_and_unsubscribe(self):
        self.assertEqual(self.request("POST", "/api/push/subscribe", {"subscription": subscription(1)}, signed=False)[0], 401)
        bad = dict(subscription(1), endpoint="http://insecure.test/1")
        self.assertEqual(self.request("POST", "/api/push/subscribe", {"subscription": bad})[0], 400)
        self.assertEqual(self.request("POST", "/api/push/subscribe", {"subscription": {"endpoint": "https://x.test"}})[0], 400)
        self.assertEqual(self.request("POST", "/api/push/subscribe", {"subscription": subscription(1)})[0], 200)
        self.assertTrue(self.request("POST", "/api/push/status", {"endpoint": subscription(1)["endpoint"]})[1]["subscribed"])
        self.assertFalse(self.request("POST", "/api/push/status", {"endpoint": subscription(1)["endpoint"]}, uid=202)[1]["subscribed"])
        self.request("POST", "/api/push/test")
        self.assertEqual(len(self.sent), 1)
        self.request("POST", "/api/push/unsubscribe", {"endpoint": subscription(1)["endpoint"]})
        self.assertFalse(self.request("POST", "/api/push/status", {"endpoint": subscription(1)["endpoint"]})[1]["subscribed"])

    def test_contact_claim_is_one_apple_accepts(self):
        # Apple refuses every push (403 BadJwtToken) when "sub" is a reserved domain like .invalid.
        self.request("POST", "/api/push/subscribe", {"subscription": subscription(1)})
        self.request("POST", "/api/push/test")
        sub = self.claims[-1]["sub"]
        self.assertTrue(sub.startswith(("https://", "mailto:")), sub)
        self.assertNotRegex(sub, r"\.(invalid|local|localhost|test|example)\b")
        # and the real signer accepts it (the webpush mock above would not notice if it didn't)
        from py_vapid import Vapid02, _check_sub
        self.assertTrue(_check_sub(sub))
        key = Vapid02()
        key.generate_keys()
        self.assertIn("Authorization", key.sign({"sub": sub, "aud": "https://web.push.apple.com"}))
        for bad in ("mailto:admin@azizam.invalid", "mailto: <me@x.com>", "mailto:a@box.local", "nonsense",
                    "https://kouroshsamadof.github.io/bbh-mini-app/"):
            with patch.dict(os.environ, {"VAPID_CONTACT": bad}):
                self.assertEqual(push._contact(), push.DEFAULT_CONTACT)
        with patch.dict(os.environ, {"VAPID_CONTACT": "mailto:crew@gmail.com"}):
            self.assertEqual(push._contact(), "mailto:crew@gmail.com")

    def test_test_alert_reports_what_the_push_service_said(self):
        self.request("POST", "/api/push/subscribe", {"subscription": subscription(1)})
        status, body = self.request("POST", "/api/push/test")
        self.assertEqual((status, body["sent"], body["failed"]), (200, 1, []))
        self.refused.add(subscription(1)["endpoint"])
        status, body = self.request("POST", "/api/push/test")
        self.assertEqual(body["sent"], 0)
        self.assertIn("403", body["failed"][0])
        self.assertIn("BadJwtToken", body["failed"][0])

    def test_news_goes_to_everyone_but_the_author_and_dead_phones_are_dropped(self):
        self.subscribe_all()
        self.gone.add(subscription(303)["endpoint"])
        self.assertEqual(self.request("POST", "/api/news", {"content": "امشب ساعت ۹"}, uid=101)[0], 200)
        self.assertEqual(self.recipients(), [202])
        self.assertIn("امشب ساعت ۹", self.sent[0][1]["body"])
        left = {r[0] for r in self.db._conn.execute("SELECT user_id FROM push_subscriptions")}
        self.assertEqual(left, {101, 202})   # 303's phone answered 410 and was removed

    def test_new_case_and_its_result(self):
        self.subscribe_all()
        status, body = self.request("POST", "/api/strike-vote-start", {"target_id": 202, "reason": "دیر آمد", "minutes": 15}, uid=101)
        self.assertEqual(status, 200, body)
        by_user = {int(e.rsplit("/", 1)[1]): msg for e, msg in self.sent}
        self.assertEqual(sorted(by_user), [202, 303])   # not the proposer
        self.assertIn("درباره‌ی تو", by_user[202]["title"])
        self.assertIn("۱۵ دقیقه", by_user[303]["body"])
        self.sent.clear()
        self.request("POST", "/api/strike-vote-vote", {"vid": body["vid"], "vote": "strike"}, uid=303)
        with self.db._conn:
            self.db._conn.execute("UPDATE strike_votes SET closes_at = ? WHERE id = ?",
                                  (cases.timestamp(cases.utc_now() - timedelta(seconds=1)), body["vid"]))
        self.request("GET", "/api/strike-votes")
        self.assertEqual(self.recipients(), [101, 202, 303])
        self.assertIn("استرایک ثبت شد", self.sent[0][1]["body"])
        self.sent.clear()
        self.request("GET", "/api/strike-votes")
        self.assertEqual(self.sent, [])   # a result is announced once

    def test_plus_only_tells_the_receiver(self):
        self.subscribe_all()
        status, body = self.request("POST", "/api/plus", {"target_id": 303, "reason": "کمک کرد اسباب‌کشی"}, uid=101)
        self.assertEqual(status, 200, body)
        self.assertEqual(self.recipients(), [303])


if __name__ == "__main__":
    unittest.main()
