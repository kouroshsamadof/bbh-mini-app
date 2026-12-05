"""League service tests on a throwaway SQLite file (no Telegram, no network)."""
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
import sqlite3
import tempfile
import unittest

import league as L


def at(day, hour=12):
    """UTC datetime for a local (league TZ) day and hour."""
    return datetime.combine(day, time(hour), tzinfo=L.TZ).astimezone(timezone.utc)


class LeagueService(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = sqlite3.connect(str(Path(self.tmp.name) / "league.db"), isolation_level=None, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        self.conn.execute("CREATE TABLE members (user_id INTEGER PRIMARY KEY, full_name TEXT)")
        self.conn.executemany("INSERT INTO members VALUES (?, ?)", [(1, "آریان"), (2, "سپهر"), (3, "نیما"), (4, "پارسا"), (5, "مهراد")])
        L.ensure_schema(self.conn)
        # A reference month: the one after "today", so sign-up opens in the last days of this month.
        _, _, _, last = L.period_of(datetime(2026, 12, 3).date())
        self.month_before_last = last
        _, _, self.start, self.end = L.period_of(last + timedelta(days=1))

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def day(self, n):
        return self.start + timedelta(days=n - 1)

    def open_signup(self, players=(1, 2, 3)):
        L.advance(self.conn, at(self.month_before_last - timedelta(days=1)))
        for p in players:
            L.vote_habits(self.conn, p, ["water", "read", "move", "journal", "sleep"], at(self.month_before_last))

    def start_season(self, players=(1, 2, 3)):
        self.open_signup(players)
        events = L.advance(self.conn, at(self.day(1), 0))
        return L.season_by_phase(self.conn, "active"), events

    # ------------------------------------------------------------ sign-up

    def test_signup_opens_only_in_last_three_days(self):
        self.assertEqual(L.advance(self.conn, at(self.month_before_last - timedelta(days=5))), [])
        events = L.advance(self.conn, at(self.month_before_last - timedelta(days=2)))
        self.assertEqual(events[0]["type"], "signup_open")
        self.assertEqual(L.advance(self.conn, at(self.month_before_last)), [])  # idempotent

    def test_season_needs_three_players(self):
        self.open_signup(players=(1, 2))
        events = L.advance(self.conn, at(self.day(1), 0))
        self.assertEqual(events[0]["type"], "skipped")
        self.assertIsNone(L.season_by_phase(self.conn, "active"))

    def test_kickoff_picks_most_voted_habits_and_pairs_week_one(self):
        self.open_signup(players=(1, 2))
        L.vote_habits(self.conn, 3, ["family", "water"], at(self.month_before_last))
        s, events = self.start_season.__func__(self, players=())  # third player already voted above
        self.assertIn("kickoff", [e["type"] for e in events])
        habits = L.season_habits(self.conn, s["id"])
        self.assertEqual(habits[0], "water")          # 3 votes
        self.assertEqual(len(habits), 5)
        duels = self.conn.execute("SELECT * FROM league_duels WHERE season_id = ? AND week = 1", (s["id"],)).fetchall()
        self.assertEqual(sum(1 for d in duels if d["b_id"] is None), 1)   # 3 players -> one bye
        self.assertEqual(len({d["a_id"] for d in duels} | {d["b_id"] for d in duels if d["b_id"]}), 3)

    def test_no_late_joining(self):
        self.start_season()
        with self.assertRaises(L.LeagueError):
            L.join(self.conn, 4, at(self.day(2)))

    # ------------------------------------------------------------ check-ins

    def test_checkin_today_only_and_recheck(self):
        s, _ = self.start_season()
        cid = L.check_in(self.conn, 1, "water", at(self.day(3)))
        self.assertEqual(L.check_in(self.conn, 1, "water", at(self.day(3))), cid)
        with self.assertRaises(L.LeagueError):
            L.check_in(self.conn, 1, "family", at(self.day(3)))       # not a season habit
        with self.assertRaises(L.LeagueError):
            L.check_in(self.conn, 4, "water", at(self.day(3)))        # not a player
        L.uncheck(self.conn, 1, "water", at(self.day(3)))
        self.assertEqual(L.check_in(self.conn, 1, "water", at(self.day(3))), cid)
        rows = L.compute_standings(self.conn, s, 3)
        self.assertEqual(next(r for r in rows if r["user_id"] == 1)["points"], 10)

    def test_two_freezes_per_season(self):
        self.start_season()
        L.freeze_today(self.conn, 1, at(self.day(2)))
        L.freeze_today(self.conn, 1, at(self.day(3)))
        with self.assertRaises(L.LeagueError):
            L.freeze_today(self.conn, 1, at(self.day(4)))

    # ------------------------------------------------------------ call cap

    def test_cap_majority_removes_checkin_and_tie_keeps_it(self):
        s, _ = self.start_season(players=(1, 2, 3, 4))
        now = at(self.day(2))
        a = L.check_in(self.conn, 1, "water", now)
        b = L.check_in(self.conn, 1, "read", now)
        with self.assertRaises(L.LeagueError):
            L.raise_cap(self.conn, 1, a, now)                   # can't cap yourself
        cap_a = L.raise_cap(self.conn, 2, a, now)
        L.vote_cap(self.conn, 3, cap_a, "cap", now)
        L.vote_cap(self.conn, 4, cap_a, "real", now)            # 2 cap vs 1 real
        cap_b = L.raise_cap(self.conn, 2, b, now)
        L.vote_cap(self.conn, 3, cap_b, "real", now)            # 1 vs 1 -> stays
        with self.assertRaises(L.LeagueError):
            L.uncheck(self.conn, 1, "water", now)              # cap still open
        L.advance(self.conn, now + timedelta(minutes=6))
        status = {r["id"]: r["status"] for r in self.conn.execute("SELECT id, status FROM league_checkins")}
        self.assertEqual(status[a], "capped")
        self.assertEqual(status[b], "active")
        with self.assertRaises(L.LeagueError):
            L.check_in(self.conn, 1, "water", now + timedelta(minutes=7))

    def test_cap_only_same_day(self):
        self.start_season()
        cid = L.check_in(self.conn, 1, "water", at(self.day(2)))
        with self.assertRaises(L.LeagueError):
            L.raise_cap(self.conn, 2, cid, at(self.day(3)))

    # ------------------------------------------------------------ weeks & season end

    def test_week_closes_awards_duel_and_pairs_next(self):
        s, _ = self.start_season(players=(1, 2, 3, 4))
        for d in range(1, 8):
            L.check_in(self.conn, 1, "water", at(self.day(d)))
        events = L.advance(self.conn, at(self.day(8), 0))
        self.assertIn({"type": "week_closed", "season_id": s["id"], "week": 1}, events)
        w1 = self.conn.execute("SELECT * FROM league_duels WHERE season_id = ? AND week = 1 AND (a_id = 1 OR b_id = 1)", (s["id"],)).fetchone()
        self.assertEqual(w1["winner_id"], 1)
        self.assertTrue(self.conn.execute("SELECT 1 FROM league_duels WHERE season_id = ? AND week = 2", (s["id"],)).fetchone())
        self.assertEqual(L.advance(self.conn, at(self.day(8), 1)), [])   # nothing twice

    def test_finish_two_tied_last_flip_coin_and_auto_flip(self):
        s, _ = self.start_season(players=(1, 2, 3))
        L.check_in(self.conn, 1, "water", at(self.day(1), 10))
        after = at(self.end + timedelta(days=1), 0)
        events = L.advance(self.conn, after)
        self.assertIn("finished", [e["type"] for e in events])
        done = L.season(self.conn, s["id"])
        self.assertEqual(done["beer_kind"], "coin")
        self.assertIsNone(done["beer_ids"])
        with self.assertRaises(L.LeagueError):
            L.coin_flip(self.conn, 1, s["id"])                          # winner can't flip
        events = L.advance(self.conn, after + timedelta(hours=25))
        self.assertEqual([e["type"] for e in events if e["type"] == "coin"], ["coin"])
        self.assertIn(L._ids(L.season(self.conn, s["id"])["beer_ids"])[0], (2, 3))

    def test_three_tied_split_and_shared_champion(self):
        s, _ = self.start_season(players=(1, 2, 3, 4, 5))
        L.check_in(self.conn, 1, "water", at(self.day(1)))
        L.check_in(self.conn, 2, "water", at(self.day(1)))
        L.advance(self.conn, at(self.end + timedelta(days=1), 0))
        done = L.season(self.conn, s["id"])
        rows = L.compute_standings(self.conn, done, L.n_days(done))
        self.assertEqual(L._ids(done["champion_ids"]), L.scoring.top_tied(rows))
        outcome = L.scoring.last_place_outcome(rows)
        self.assertEqual(done["beer_kind"], outcome["kind"])
        if outcome["kind"] != "coin":
            self.assertEqual(sorted(L._ids(done["beer_ids"])), sorted(outcome["ids"]))
        # four closed weeks with 5 players -> 4 byes spread over 4 different people
        byes = [r[0] for r in self.conn.execute("SELECT a_id FROM league_duels WHERE season_id = ? AND b_id IS NULL", (s["id"],))]
        self.assertEqual(len(byes), 4)
        self.assertEqual(len(set(byes)), 4)

    def test_player_can_flip_once(self):
        s, _ = self.start_season(players=(1, 2, 3))
        L.check_in(self.conn, 1, "water", at(self.day(1)))
        L.advance(self.conn, at(self.end + timedelta(days=1), 0))
        loser = L.coin_flip(self.conn, 2, s["id"])
        self.assertEqual(L.coin_flip(self.conn, 3, s["id"]), loser)

    # ------------------------------------------------------------ trial season

    def test_trial_season_starts_tomorrow_and_runs_to_month_end(self):
        now = at(self.start + timedelta(days=9))           # day 10 of a month
        sid = L.start_trial(self.conn, now)
        s = L.season(self.conn, sid)
        self.assertEqual(s["phase"], "signup")
        self.assertEqual(s["starts_on"], (self.start + timedelta(days=10)).isoformat())
        self.assertEqual(s["ends_on"], self.end.isoformat())
        with self.assertRaises(L.LeagueError):
            L.start_trial(self.conn, now)                   # already open
        for p in (1, 2, 3):
            L.vote_habits(self.conn, p, ["water"], now)
        L.advance(self.conn, at(self.start + timedelta(days=10), 0))
        active = L.season_by_phase(self.conn, "active")
        self.assertEqual(active["id"], sid)
        weeks = L.scoring.n_weeks(L.n_days(active))
        L.advance(self.conn, at(self.end + timedelta(days=1), 0))
        closed = self.conn.execute("SELECT COUNT(DISTINCT week) FROM league_duels WHERE season_id = ? AND status = 'closed'", (sid,)).fetchone()[0]
        self.assertEqual(closed, weeks)
        self.assertEqual(L.season(self.conn, sid)["phase"], "finished")

    def test_trial_refused_near_month_end(self):
        with self.assertRaises(L.LeagueError):
            L.start_trial(self.conn, at(self.end - timedelta(days=3)))

    # ------------------------------------------------------------ announcements & state

    def test_announcements_are_marked_once(self):
        s, _ = self.start_season()
        pending = L.pending_announcements(self.conn)
        self.assertIn((s["id"], "kickoff"), pending)
        L.mark_announced(self.conn, s["id"], "kickoff")
        self.assertNotIn((s["id"], "kickoff"), L.pending_announcements(self.conn))

    def test_state_for_player(self):
        s, _ = self.start_season(players=(1, 2, 3, 4))
        L.check_in(self.conn, 1, "water", at(self.day(2)))
        st = L.state(self.conn, 1, at(self.day(2)))
        self.assertEqual(st["season"]["phase"], "active")
        self.assertEqual(st["season"]["day"], 2)
        self.assertEqual(len(st["season"]["habits"]), 5)
        self.assertEqual(st["season"]["me"]["today"][0]["habit"], "water")
        self.assertEqual(st["season"]["standings"][0]["userId"], 1)
        self.assertIsNotNone(st["season"]["duel"])
        outsider = L.state(self.conn, 5, at(self.day(2)))
        self.assertFalse(outsider["season"]["joined"])
        self.assertIsNone(outsider["season"]["me"])

class LeagueFeedAndSignupDate(unittest.TestCase):
    setUp, tearDown, day = LeagueService.setUp, LeagueService.tearDown, LeagueService.day
    open_signup, start_season = LeagueService.open_signup, LeagueService.start_season

    def test_feed_groups_checkins_by_day_newest_first_and_pages(self):
        s, _ = self.start_season()
        for n in (1, 2, 3, 6):
            L.check_in(self.conn, 1, "water", at(self.day(n)))
        L.check_in(self.conn, 2, "read", at(self.day(6), 9))
        L.check_in(self.conn, 2, "water", at(self.day(6), 10))
        f = L.feed(self.conn, now=at(self.day(6), 20))
        self.assertEqual([d["day"] for d in f["days"]], [self.day(n).isoformat() for n in (6, 5, 4, 3)])
        today = f["days"][0]["entries"]
        self.assertEqual([e["userId"] for e in today], [2, 1])           # most ticks first
        self.assertEqual(f["days"][1]["entries"], [])                    # quiet day still listed
        self.assertTrue(f["more"])
        older = L.feed(self.conn, before=f["days"][-1]["day"], now=at(self.day(6), 20))
        self.assertEqual([d["day"] for d in older["days"]], [self.day(2).isoformat(), self.day(1).isoformat()])
        self.assertFalse(older["more"])

    def test_next_signup_date_is_the_first_signup_day(self):
        st = L.state(self.conn, 1, now=at(self.start + timedelta(days=3)))
        _, _, _, last = L.period_of(self.start)
        self.assertEqual(st["nextSignup"]["opensOn"], (last - timedelta(days=L.SIGNUP_DAYS - 1)).isoformat())
        self.assertGreater(st["nextSignup"]["daysLeft"], 0)


if __name__ == "__main__":
    unittest.main()
