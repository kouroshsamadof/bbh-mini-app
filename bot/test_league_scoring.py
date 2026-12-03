import unittest

import league_scoring as s

H = ["water", "read", "move", "journal", "sleep"]


class LeagueScoring(unittest.TestCase):
    def test_weeks_are_fixed_blocks(self):
        self.assertEqual([s.week_of(d) for d in (1, 7, 8, 14, 15, 21, 22, 30, 31)], [1, 1, 2, 2, 3, 3, 4, 4, 4])
        self.assertEqual(s.week_range(4, 29), (22, 29))
        self.assertEqual(s.week_range(2, 31), (8, 14))

    def test_single_habit_and_streak_bonus(self):
        checks = {1: {"water"}, 2: {"water"}, 3: {"water"}}
        self.assertEqual(s.day_points(checks, set(), H, 1), 10)
        self.assertEqual(s.day_points(checks, set(), H, 3), 12)

    def test_streak_bonus_caps_at_five(self):
        checks = {d: {"water"} for d in range(1, 11)}
        self.assertEqual(s.day_points(checks, set(), H, 10), 15)

    def test_freeze_keeps_streak_and_missing_day_breaks_it(self):
        checks = {1: {"read"}, 3: {"read"}}
        self.assertEqual(s.streak_len(checks, {2}, "read", 3), 2)
        self.assertEqual(s.streak_len(checks, set(), "read", 3), 1)

    def test_perfect_day_bonus(self):
        checks = {1: set(H)}
        self.assertEqual(s.day_points(checks, set(), H, 1), 5 * 10 + 10)

    def test_last_week_doubles(self):
        checks = {22: {"water"}}
        self.assertEqual(s.day_points(checks, set(), H, 22), 20)

    def test_habits_outside_the_season_list_are_ignored(self):
        self.assertEqual(s.day_points({1: {"family"}}, set(), H, 1), 0)

    def test_duel_bonus(self):
        duels = [
            {"a_id": 1, "b_id": 2, "winner_id": 1},
            {"a_id": 1, "b_id": 3, "winner_id": None},
            {"a_id": 1, "b_id": None, "winner_id": None},
            {"a_id": 2, "b_id": 1, "winner_id": 2},
        ]
        self.assertEqual(s.duel_bonus(1, duels), 30 + 15 + 15)
        self.assertEqual(s.duel_bonus(2, duels), 30)

    def test_week_points_stop_at_today(self):
        checks = {d: {"water"} for d in range(1, 15)}
        self.assertEqual(s.week_points(checks, set(), H, 2, 30, 9), s.day_points(checks, set(), H, 8) + s.day_points(checks, set(), H, 9))

    def test_best_streak_counts_yesterday_until_checked_today(self):
        checks = {1: {"water"}, 2: {"water"}}
        self.assertEqual(s.best_streak(checks, set(), H, 3), 2)
        self.assertEqual(s.best_streak({}, set(), H, 1), 0)

    def test_last_place_rules(self):
        rows = lambda pts: [{"user_id": i, "points": p} for i, p in enumerate(pts, 1)]
        self.assertEqual(s.last_place_outcome(rows([30, 20, 10])), {"kind": "single", "ids": [3]})
        self.assertEqual(s.last_place_outcome(rows([30, 10, 10])), {"kind": "coin", "ids": [2, 3]})
        self.assertEqual(s.last_place_outcome(rows([30, 0, 0, 0])), {"kind": "split", "ids": [2, 3, 4]})
        self.assertEqual(s.last_place_outcome(rows([5, 5])), {"kind": "coin", "ids": [1, 2]})
        self.assertEqual(s.last_place_outcome(rows([5])), {"kind": "none", "ids": []})

    def test_short_season_has_fewer_weeks_and_doubles_the_last(self):
        self.assertEqual(s.n_weeks(18), 3)
        self.assertEqual(s.week_range(3, 18), (15, 18))
        self.assertEqual(s.week_of(18, 18), 3)
        self.assertEqual(s.n_weeks(31), 4)
        self.assertEqual(s.n_weeks(7), 1)
        checks = {15: {"water"}, 14: {"read"}}
        self.assertEqual(s.day_points(checks, set(), H, 15, 18), 20)   # last week of an 18-day season
        self.assertEqual(s.day_points(checks, set(), H, 14, 18), 10)

    def test_shared_champions(self):
        rows = [{"user_id": 1, "points": 50}, {"user_id": 2, "points": 50}, {"user_id": 3, "points": 10}]
        self.assertEqual(s.top_tied(rows), [1, 2])


if __name__ == "__main__":
    unittest.main()
