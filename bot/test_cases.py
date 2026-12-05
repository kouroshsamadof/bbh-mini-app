"""Production-free regression tests for ordinary-member case creation/voting."""
import asyncio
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
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
from urllib.parse import urlencode

_bootstrap = tempfile.TemporaryDirectory()
os.environ["BOT_TOKEN"] = "123456789:azizam-synthetic-test-token-only"
os.environ["DB_PATH"] = str(Path(_bootstrap.name) / "bootstrap.db")
os.environ["SHARED_DB"] = os.environ["DB_PATH"]
os.environ["MASTER_ADMIN_IDS"] = "999"
os.environ["MASTER_ADMIN_USERNAMES"] = "test_owner"

import api_server as api
import bot
from db import Database
import strike_cases as cases


class MemberCases(unittest.TestCase):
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
        self.path = str(Path(self.temp.name) / "cases.db")
        self.db = Database(self.path)
        for uid, name in [(101, "عضو اول"), (202, "عضو دوم"), (303, "عضو سوم")]:
            self.db.upsert_member(uid, "member" + str(uid), name, None)
        api._conn = sqlite3.connect(self.path, check_same_thread=False)
        api._conn.row_factory = sqlite3.Row
        api._conn.execute("PRAGMA busy_timeout=5000")

    def tearDown(self):
        api._conn.close()
        api._conn = None
        self.db._conn.close()
        self.temp.cleanup()

    def request(self, method, path, data=None, uid=101, signed=True):
        fields = {"auth_date": str(int(cases.utc_now().timestamp())),
                  "user": json.dumps({"id": uid, "first_name": "عضو", "username": "member" + str(uid)})}
        message = "\n".join(k + "=" + fields[k] for k in sorted(fields))
        secret = hmac.new(b"WebAppData", os.environ["BOT_TOKEN"].encode(), hashlib.sha256).digest()
        fields["hash"] = hmac.new(secret, message.encode(), hashlib.sha256).hexdigest() if signed else "forged"
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.request(method, path, json.dumps(data) if data is not None else None,
                     {"X-Init-Data": urlencode(fields), "Content-Type": "application/json"})
        response = conn.getresponse()
        result = response.status, json.load(response)
        conn.close()
        return result

    def create(self):
        status, body = self.request("POST", "/api/strike-vote-start", {"target_id": 202, "reason": "دلیل پرونده"})
        self.assertEqual(status, 200, body)
        return body["vid"]

    def expire(self, vid):
        with self.db._conn:
            self.db._conn.execute("UPDATE strike_votes SET closes_at = ? WHERE id = ?",
                                  (cases.timestamp(cases.utc_now() - timedelta(seconds=1)), vid))

    def test_ordinary_member_can_create_without_becoming_admin(self):
        status, body = self.request("GET", "/api/me")
        self.assertEqual(status, 200)
        self.assertTrue(body["canCreateCase"])
        self.assertFalse(body["isAdmin"])
        vid = self.create()
        case = self.db.get_strike_vote(vid)
        self.assertEqual(case["proposer_id"], 101)
        self.assertEqual(case["target_name"], "عضو دوم")
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM points").fetchone()[0], 0)

    def test_proposer_chooses_voting_length(self):
        def length(vid):
            case = self.db.get_strike_vote(vid)
            return round((cases.parse_time(case["closes_at"]) - cases.parse_time(case["created_at"])).total_seconds() / 60)
        self.assertEqual(length(self.create()), 5)   # default stays five minutes
        status, body = self.request("POST", "/api/strike-vote-start", {"target_id": 303, "minutes": 180})
        self.assertEqual(status, 200, body)
        self.assertEqual(length(body["vid"]), 180)
        for bad in (7, 0, -5, "60", True, 99999):
            self.assertEqual(self.request("POST", "/api/strike-vote-start", {"target_id": 303, "minutes": bad})[0], 400, bad)

    def test_unregistered_and_forged_requests_are_rejected(self):
        payload = {"target_id": 202}
        self.assertEqual(self.request("POST", "/api/strike-vote-start", payload, uid=404)[0], 403)
        self.assertEqual(self.request("POST", "/api/strike-vote-start", payload, signed=False)[0], 401)

    def test_admin_operations_remain_restricted(self):
        for endpoint in ["/api/unstrike", "/api/clearstrikes", "/api/delmember"]:
            self.assertEqual(self.request("POST", endpoint, {"target_id": 202})[0], 403)
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM members").fetchone()[0], 3)

    def test_invalid_target_and_self_case_are_rejected(self):
        for target in [True, "202", 0, None]:
            self.assertEqual(self.request("POST", "/api/strike-vote-start", {"target_id": target})[0], 400)
        self.assertEqual(self.request("POST", "/api/strike-vote-start", {"target_id": 404})[0], 404)
        self.assertEqual(self.request("POST", "/api/strike-vote-start", {"target_id": 101})[0], 400)

    def test_duplicate_case_returns_existing_id(self):
        vid = self.create()
        status, body = self.request("POST", "/api/strike-vote-start", {"target_id": 202}, uid=303)
        self.assertEqual(status, 409)
        self.assertEqual(body["vid"], vid)
        self.assertEqual(len(self.db.open_strike_votes()), 1)

    def test_canonical_member_name_is_used(self):
        status, body = self.request("POST", "/api/strike-vote-start", {"target_id": 202, "target_name": "forged"})
        self.assertEqual(status, 200)
        self.assertEqual(self.db.get_strike_vote(body["vid"])["target_name"], "عضو دوم")

    def test_vote_can_change_but_cannot_duplicate(self):
        vid = self.create()
        for vote in ["strike", "clear"]:
            self.assertEqual(self.request("POST", "/api/strike-vote-vote", {"vid": vid, "vote": vote}, uid=303)[0], 200)
        _, body = self.request("GET", "/api/strike-votes", uid=303)
        case = body["votes"][0]
        self.assertEqual((case["strikes"], case["clears"], case["voters"], case["my_vote"]), (0, 1, 1, "clear"))
        self.assertIn("+00:00", case["closes_at"])

    def test_subject_cannot_vote_and_late_votes_are_rejected(self):
        vid = self.create()
        payload = {"vid": vid, "vote": "strike"}
        self.assertEqual(self.request("POST", "/api/strike-vote-vote", payload, uid=202)[0], 403)
        self.expire(vid)
        self.assertEqual(self.request("POST", "/api/strike-vote-vote", payload, uid=303)[0], 409)

    def test_proposer_cannot_finish_voting_early(self):
        vid = self.create()
        self.assertEqual(self.request("POST", "/api/strike-vote-close", {"vid": vid})[0], 409)
        self.assertEqual(self.db.get_strike_vote(vid)["status"], "open")

    def test_due_case_updates_ledger_and_history_once(self):
        vid = self.create()
        self.request("POST", "/api/strike-vote-vote", {"vid": vid, "vote": "strike"}, uid=303)
        self.expire(vid)
        for _ in range(2):
            status, body = self.request("GET", "/api/strike-votes")
            self.assertEqual(status, 200)
            self.assertEqual(body["votes"], [])
            self.assertEqual(body["history"][0]["winner"], "strike")
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM points WHERE type = 'strike'").fetchone()[0], 1)

    # ---- appeals: the group can vote to remove the strike a finished case gave
    def strike_202(self):
        vid = self.create()   # member 101 opens a case about 202
        self.request("POST", "/api/strike-vote-vote", {"vid": vid, "vote": "strike"}, uid=303)
        self.expire(vid)
        self.request("GET", "/api/strike-votes")
        return vid

    def strikes_of(self, uid):
        return self.db._conn.execute("SELECT COUNT(*) FROM points WHERE type = 'strike' AND target_id = ?", (uid,)).fetchone()[0]

    def test_appeal_removes_exactly_the_strike_that_case_gave(self):
        with self.db._conn:
            self.db._conn.execute("INSERT INTO points(target_id, target_name, chat_id, type, delta, reason, created_at) "
                                  "VALUES (202, 'عضو دوم', 0, 'strike', -3, 'older', '2020-01-01T00:00:00+00:00')")
        orig = self.strike_202()
        self.assertEqual(self.strikes_of(202), 2)
        status, body = self.request("POST", "/api/strike-appeal", {"case_id": orig, "reason": "اشتباه شد", "minutes": 15}, uid=202)
        self.assertEqual(status, 200, body)   # the person with the strike may ask for the appeal...
        appeal = body["vid"]
        self.assertEqual(self.request("POST", "/api/strike-vote-vote", {"vid": appeal, "vote": "clear"}, uid=202)[0], 403)   # ...but not vote
        for uid in (101, 303):
            self.assertEqual(self.request("POST", "/api/strike-vote-vote", {"vid": appeal, "vote": "clear"}, uid=uid)[0], 200)
        _, listed = self.request("GET", "/api/strike-votes")
        self.assertEqual(listed["votes"][0]["appeal_of"], orig)
        self.expire(appeal)
        _, listed = self.request("GET", "/api/strike-votes")
        self.assertEqual(listed["history"][0]["winner"], "clear")
        self.assertEqual(self.strikes_of(202), 1)
        left = self.db._conn.execute("SELECT reason FROM points WHERE type = 'strike' AND target_id = 202").fetchone()
        self.assertEqual(left["reason"], "older")   # the appealed case's strike went, not the older one
        self.assertEqual(self.request("POST", "/api/strike-appeal", {"case_id": orig}, uid=303)[0], 409)   # one appeal per case

    def test_appeal_of_a_strike_from_before_linking_removes_that_one(self):
        old = self.strike_202()
        with self.db._conn:   # as if it was recorded before points.case_id existed
            self.db._conn.execute("UPDATE points SET case_id = NULL, created_at = '2026-11-20T10:00:05+00:00' WHERE case_id = ?", (old,))
            self.db._conn.execute("UPDATE strike_votes SET closes_at = '2026-11-20T10:00:00+00:00' WHERE id = ?", (old,))
        newer = self.strike_202()
        appeal = self.request("POST", "/api/strike-appeal", {"case_id": old}, uid=303)[1]["vid"]
        self.request("POST", "/api/strike-vote-vote", {"vid": appeal, "vote": "clear"}, uid=101)
        self.expire(appeal)
        self.request("GET", "/api/strike-votes")
        left = self.db._conn.execute("SELECT case_id FROM points WHERE type = 'strike' AND target_id = 202").fetchall()
        self.assertEqual([r["case_id"] for r in left], [newer])

    def test_appeal_never_removes_a_different_strike(self):
        # Case A gives a strike; a later forgiven case B takes A's strike away (the "forgiveness
        # removes one earlier strike" rule). Appealing A must then not remove yet another strike.
        a = self.strike_202()
        self.db.add_point(202, "عضو دوم", 0, 999, "مدیر", "strike", "admin")
        self.db.add_point(202, "عضو دوم", 0, 999, "مدیر", "strike", "admin later")
        with self.db._conn:   # forgiveness took A's strike
            self.db._conn.execute("DELETE FROM points WHERE case_id = ?", (a,))
        self.assertEqual(self.strikes_of(202), 2)
        status, body = self.request("POST", "/api/strike-appeal", {"case_id": a}, uid=303)
        self.assertEqual((status, body.get("error")), (409, "no strike to remove"))
        _, listed = self.request("GET", "/api/strike-votes")
        hist = next(h for h in listed["history"] if h["id"] == a)
        self.assertFalse(hist["strike_live"])   # the app hides the appeal button
        # and an appeal opened while the strike existed, whose strike vanished meanwhile, removes nothing
        b = self.strike_202()
        appeal = self.request("POST", "/api/strike-appeal", {"case_id": b}, uid=303)[1]["vid"]
        self.request("POST", "/api/strike-vote-vote", {"vid": appeal, "vote": "clear"}, uid=101)
        with self.db._conn:
            self.db._conn.execute("DELETE FROM points WHERE case_id = ?", (b,))
        self.expire(appeal)
        self.request("GET", "/api/strike-votes")
        self.assertEqual(self.strikes_of(202), 2)

    def test_tied_or_silent_appeal_keeps_the_strike(self):
        orig = self.strike_202()
        appeal = self.request("POST", "/api/strike-appeal", {"case_id": orig}, uid=303)[1]["vid"]
        self.request("POST", "/api/strike-vote-vote", {"vid": appeal, "vote": "clear"}, uid=101)
        self.request("POST", "/api/strike-vote-vote", {"vid": appeal, "vote": "strike"}, uid=303)
        self.expire(appeal)
        _, listed = self.request("GET", "/api/strike-votes")
        self.assertEqual(listed["history"][0]["winner"], "strike")
        self.assertEqual(self.strikes_of(202), 1)
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM points").fetchone()[0], 1)   # no extra strike added

    def test_only_finished_strike_verdicts_can_be_appealed(self):
        open_case = self.create()
        self.assertEqual(self.request("POST", "/api/strike-appeal", {"case_id": open_case})[0], 409)
        self.assertEqual(self.request("POST", "/api/strike-appeal", {"case_id": 9999})[0], 404)
        self.assertEqual(self.request("POST", "/api/strike-appeal", {"case_id": "1"})[0], 400)
        self.expire(open_case)
        self.request("GET", "/api/strike-votes")   # closes with no votes: nothing to appeal
        self.assertEqual(self.request("POST", "/api/strike-appeal", {"case_id": open_case})[0], 409)
        orig = self.strike_202()
        self.assertEqual(self.request("POST", "/api/strike-appeal", {"case_id": orig, "minutes": 7})[0], 400)
        self.assertEqual(self.request("POST", "/api/strike-appeal", {"case_id": orig}, uid=404)[0], 403)
        appeal = self.request("POST", "/api/strike-appeal", {"case_id": orig})[1]["vid"]
        self.expire(appeal)
        self.request("GET", "/api/strike-votes")
        self.assertEqual(self.request("POST", "/api/strike-appeal", {"case_id": appeal})[0], 409)   # no appeal of an appeal

    def test_no_votes_do_not_punish_anyone(self):
        vid = self.create()
        self.expire(vid)
        _, body = self.request("GET", "/api/strike-votes")
        self.assertEqual(body["history"][0]["winner"], "no_vote")
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM points").fetchone()[0], 0)

    def test_two_processes_cannot_apply_result_twice(self):
        vid = self.create()
        self.db.upsert_strike_vote(vid, 303, "عضو سوم", "strike")
        self.expire(vid)
        second = sqlite3.connect(self.path, check_same_thread=False, timeout=5)
        second.row_factory = sqlite3.Row
        results, failures = [], []
        barrier = threading.Barrier(2)
        def finish(conn):
            try:
                barrier.wait()
                results.append(cases.finish_case(conn, vid))
            except Exception as error:
                failures.append(error)
        threads = [threading.Thread(target=finish, args=(conn,)) for conn in [api._conn, second]]
        for thread in threads: thread.start()
        for thread in threads: thread.join(timeout=10)
        second.close()
        self.assertEqual(failures, [])
        self.assertEqual(sum(result is not None for result in results), 1)
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM points").fetchone()[0], 1)

    def test_forgiveness_removes_only_one_existing_strike(self):
        for _ in range(2):
            self.db.add_point(202, "عضو دوم", 0, 999, "مدیر", "strike", "قبلی")
        vid = self.create()
        self.db.upsert_strike_vote(vid, 303, "عضو سوم", "clear")
        self.expire(vid)
        self.request("GET", "/api/strike-votes")
        self.assertEqual(self.db.get_strike_vote(vid)["winner"], "clear")
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM points").fetchone()[0], 1)

    def test_existing_nonempty_tie_rule_is_preserved(self):
        vid = self.create()
        self.db.upsert_strike_vote(vid, 101, "عضو اول", "strike")
        self.db.upsert_strike_vote(vid, 303, "عضو سوم", "clear")
        self.expire(vid)
        self.request("GET", "/api/strike-votes")
        self.assertEqual(self.db.get_strike_vote(vid)["winner"], "strike")

    def test_bot_discovers_new_mini_app_cases_without_restart(self):
        vid = self.create()
        self.db.upsert_strike_vote(vid, 303, "عضو سوم", "strike")
        self.expire(vid)
        send = AsyncMock()
        context = SimpleNamespace(application=SimpleNamespace(bot=SimpleNamespace(send_message=send)))
        with patch.object(bot, "db", self.db):
            asyncio.run(bot.sweep_strike_cases(context))
            asyncio.run(bot.sweep_strike_cases(context))
        self.assertEqual(self.db.get_strike_vote(vid)["status"], "closed")
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM points").fetchone()[0], 1)
        send.assert_not_called()

    def test_telegram_member_can_open_a_voting_case(self):
        reply = AsyncMock(return_value=SimpleNamespace(message_id=123))
        update = SimpleNamespace(
            effective_message=SimpleNamespace(reply_text=reply, sender_chat=None),
            effective_user=SimpleNamespace(id=101, is_bot=False, full_name="عضو اول", username="member101"),
            effective_chat=SimpleNamespace(id=-100123, type="supergroup"),
        )
        context = SimpleNamespace(args=[], application=SimpleNamespace(job_queue=SimpleNamespace(run_once=MagicMock())))
        with patch.object(bot, "db", self.db), patch.object(bot, "is_admin", new=AsyncMock(return_value=False)), \
                patch.object(bot, "resolve_target", return_value=(bot.Target(202, "عضو دوم", None, ["دلیل"]), None)):
            asyncio.run(bot.do_action(update, context, "strike"))
        self.assertEqual(len(self.db.open_strike_votes()), 1)
        self.assertIn("jvote:", str(reply.call_args))
        self.assertEqual(self.db._conn.execute("SELECT COUNT(*) FROM points").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
