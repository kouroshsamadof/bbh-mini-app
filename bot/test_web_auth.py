"""Home-screen app sign-in: API routes, bot confirmation and session auth, on an isolated DB."""
import asyncio
import http.client
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_bootstrap = tempfile.TemporaryDirectory()
os.environ["BOT_TOKEN"] = "123456789:azizam-synthetic-test-token-only"
os.environ["DB_PATH"] = str(Path(_bootstrap.name) / "bootstrap.db")
os.environ["SHARED_DB"] = os.environ["DB_PATH"]
os.environ["MASTER_ADMIN_IDS"] = "999"

import api_server as api
import bot
from db import Database
import web_auth

ALICE = SimpleNamespace(id=101, first_name="عضو", last_name="", username="Member101")


class WebAuthApi(unittest.TestCase):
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
        self.path = str(Path(self.temp.name) / "auth.db")
        self.db = Database(self.path)
        self.db.upsert_member(101, "member101", "عضو ۱۰۱", None)
        api._conn = None
        api.DB_PATH = self.path
        bot._web_auth_conn = None
        self.patch = patch.object(bot.config, "DB_PATH", self.path)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        for conn in (api._conn, bot._web_auth_conn):
            if conn is not None:
                conn.close()
        api._conn = None
        bot._web_auth_conn = None
        self.db._conn.close()
        self.temp.cleanup()

    def request(self, method, path, data=None, token=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        conn.request(method, path, json.dumps(data) if data is not None else None, headers)
        response = conn.getresponse()
        payload = response.read()
        allow = response.getheader("Access-Control-Allow-Headers", "")
        conn.close()
        return response.status, (json.loads(payload) if payload else None), allow

    def start(self):
        status, body, _ = self.request("POST", "/api/auth/start", {})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["startParam"], "login_" + body["code"])
        self.assertLessEqual(len(body["startParam"]), 64)
        return body["code"], body["secret"]

    def press(self, code, choice="ok", user=ALICE):
        """Run the bot's /start prompt and button callback with fake Telegram objects."""
        reply = AsyncMock()
        update = SimpleNamespace(effective_user=user, effective_chat=SimpleNamespace(type="private"),
                                 effective_message=SimpleNamespace(reply_text=reply))
        asyncio.run(bot.cmd_start(update, SimpleNamespace(args=["login_" + code])))
        markup = reply.call_args.kwargs.get("reply_markup")
        data = f"weblogin:{choice}:{code}"
        if markup:
            self.assertIn(data, [b.callback_data for row in markup.inline_keyboard for b in row])
        self.assertRegex(data, web_auth.CALLBACK_RE)
        edit = AsyncMock()
        query = SimpleNamespace(data=data, from_user=user, answer=AsyncMock(), edit_message_text=edit)
        asyncio.run(bot.web_login_callback(SimpleNamespace(callback_query=query), None))
        return reply.call_args.args[0], edit.call_args.args[0]

    def test_full_sign_in_flow(self):
        code, secret = self.start()
        status, body, _ = self.request("POST", "/api/auth/poll", {"code": code, "secret": secret})
        self.assertEqual((status, body["status"]), (200, "pending"))

        prompt, done = self.press(code)
        self.assertIn("ورود به اپ", prompt)
        self.assertIn("وارد شدی", done)

        status, body, _ = self.request("POST", "/api/auth/poll", {"code": code, "secret": secret})
        self.assertEqual((status, body["status"]), (200, "approved"), body)
        token = body["token"]
        self.assertEqual(body["user"]["id"], 101)
        self.assertEqual(body["user"]["username"], "member101")

        status, me, allow = self.request("GET", "/api/me", token=token)
        self.assertEqual(status, 200, me)
        self.assertEqual(me["user"]["id"], 101)
        self.assertTrue(me["canCreateCase"])
        self.assertIn("Authorization", allow)
        self.assertEqual(self.request("POST", "/api/ability", {"ability": "آشپزی"}, token=token)[0], 200)

        # single use: the approved login is gone after the first poll
        self.assertEqual(self.request("POST", "/api/auth/poll", {"code": code, "secret": secret})[0], 404)

        self.assertEqual(self.request("POST", "/api/auth/logout", {}, token=token)[0], 200)
        self.assertEqual(self.request("GET", "/api/me", token=token)[0], 401)

    def test_wrong_secret_never_gets_the_token(self):
        code, secret = self.start()
        self.press(code)
        self.assertEqual(self.request("POST", "/api/auth/poll", {"code": code, "secret": "x" + secret})[0], 404)
        self.assertEqual(self.request("POST", "/api/auth/poll", {"code": code})[0], 400)
        # the real holder can still finish
        self.assertEqual(self.request("POST", "/api/auth/poll", {"code": code, "secret": secret})[1]["status"], "approved")

    def test_denied_and_expired_and_reused_codes(self):
        code, secret = self.start()
        _, text = self.press(code, "no")
        self.assertIn("رد شد", text)
        self.assertEqual(self.request("POST", "/api/auth/poll", {"code": code, "secret": secret})[0], 403)

        code, secret = self.start()
        self.press(code)
        _, text = self.press(code)            # second press on the same link
        self.assertIn("منقضی", text)

        code, secret = self.start()
        conn = sqlite3.connect(self.path)
        conn.execute("UPDATE web_logins SET expires_at = '2000-01-01T00:00:00+00:00'")
        conn.commit()
        conn.close()
        prompt, text = self.press(code)
        self.assertIn("منقضی", prompt)
        self.assertEqual(self.request("POST", "/api/auth/poll", {"code": code, "secret": secret})[0], 410)

    def test_start_link_in_a_group_is_ignored(self):
        code, _ = self.start()
        reply = AsyncMock()
        update = SimpleNamespace(effective_user=ALICE, effective_chat=SimpleNamespace(type="group"),
                                 effective_message=SimpleNamespace(reply_text=reply))
        asyncio.run(bot.cmd_start(update, SimpleNamespace(args=["login_" + code])))
        reply.assert_not_called()

    def test_bad_and_expired_sessions_are_rejected(self):
        self.assertEqual(self.request("GET", "/api/state", token="not-a-real-token")[0], 401)
        self.assertEqual(self.request("GET", "/api/state")[0], 401)
        code, secret = self.start()
        self.press(code)
        token = self.request("POST", "/api/auth/poll", {"code": code, "secret": secret})[1]["token"]
        self.assertEqual(self.request("GET", "/api/state", token=token)[0], 200)
        conn = sqlite3.connect(self.path)
        conn.execute("UPDATE web_sessions SET expires_at = '2000-01-01T00:00:00+00:00'")
        conn.commit()
        conn.close()
        self.assertEqual(self.request("GET", "/api/state", token=token)[0], 401)
        # the database keeps hashes only
        conn = sqlite3.connect(self.path)
        stored = conn.execute("SELECT token_hash FROM web_sessions").fetchone()[0]
        conn.close()
        self.assertNotEqual(stored, token)


if __name__ == "__main__":
    unittest.main()
