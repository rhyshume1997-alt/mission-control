"""DEF 002: resource budget, real deadlines and legacy cadence, with fake clocks and no network."""
import io
import json
import os
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import transport
from transport import Budget, Collection, Deadline, HardwareCycle, run_lock


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


class Stop(Exception):
    pass


class CycleTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.config_path = self.directory / "collector.json"
        self.base = {"baseUrl": "http://127.0.0.1:9", "token": "fixture-token-only-for-localhost-test",
                     "intervalSec": 30, "hardwareIntervalSec": 60}
        self.write_config({})
        self.enterContext(patch.dict(os.environ, {"MC_COLLECTOR_CONFIG": str(self.config_path), "MC_HARDWARE_COLLECTOR": "1"}))
        self.clock = Clock()
        self.wall = [86400.0 * 20000]
        self.posts = []
        self.policy = {"enabled": True}
        self.policy_calls = 0
        self.outcome = None
        self.collected = []

    def write_config(self, extra):
        self.config_path.write_text(json.dumps({**self.base, **extra}), encoding="utf-8")

    def hardware(self, size=600):
        def collect(deadline):
            self.collected.append(deadline)
            return {"version": 1, "readings": ["x" * size]}
        return collect

    def loop(self, cycles, hardware, daily=None, collect=None, once_clock=True):
        """Run the real run_collector loop for N cycles with fake time. Returns sleeps."""
        if daily:
            self.write_config({"hardwareDailyBytes": daily})
        sleeps = []

        def sleep(seconds):
            sleeps.append(seconds)
            self.clock.now += seconds
            if len(sleeps) >= cycles:
                raise Stop

        def exchange(config, path, payload=None):
            self.policy_calls += 1
            if isinstance(self.policy, BaseException):
                raise self.policy
            return self.policy

        def post(config, path, payload):
            self.posts.append((self.clock.now, json.loads(json.dumps(payload))))
            return self.outcome or {"ok": True}

        real = HardwareCycle.__init__

        def init(this, config, directory, collector, clock=None, wall=None):
            real(this, config, directory, collector, clock=self.clock, wall=lambda: self.wall[0])

        with patch.object(transport, "exchange", side_effect=exchange), patch.object(transport, "post", side_effect=post), \
                patch.object(HardwareCycle, "__init__", init):
            with self.assertRaises(Stop):
                transport.run_collector(collect or (lambda: {"hostname": "fixture", "errors": []}), False, hardware,
                                        clock=self.clock, sleep=sleep)
        return sleeps

    # --- legacy cadence -------------------------------------------------------------------
    def test_legacy_cadence_is_unchanged_when_hardware_is_enabled(self):
        sleeps = self.loop(10, self.hardware())
        self.assertEqual([when for when, _ in self.posts], [30.0 * i for i in range(10)])
        self.assertEqual(sleeps, [30.0] * 10)
        attached = [when for when, payload in self.posts if "hardware" in payload]
        self.assertEqual(attached, [0.0, 60.0, 120.0, 180.0, 240.0], "hardware rides every second legacy cycle")

    def test_legacy_payload_is_never_modified_by_a_successful_hardware_cycle(self):
        legacy = {"hostname": "fixture", "docker": [{"name": "web"}], "errors": ["kept"]}
        self.loop(2, self.hardware(), collect=lambda: json.loads(json.dumps(legacy)))
        for _, payload in self.posts:
            payload.pop("hardware", None)
            self.assertEqual(payload, legacy)

    def test_reported_cadence_is_the_effective_spacing(self):
        self.write_config({"intervalSec": 45})
        self.loop(3, self.hardware())
        self.assertEqual([p["hardware"]["cadenceSec"] for _, p in self.posts if "hardware" in p], [90, 90])
        self.assertEqual(HardwareCycle({"intervalSec": 30, "hardwareIntervalSec": 30}, self.directory, None).cadence(), 30)
        self.assertEqual(HardwareCycle({"intervalSec": 200, "hardwareIntervalSec": 300}, self.directory, None).cadence(), 300)

    def test_a_slow_cycle_starts_the_next_immediately_without_catch_up_bursts(self):
        def slow():
            self.clock.now += 100  # One very slow legacy collection.
            return {"errors": []}
        sleeps = self.loop(4, None, collect=slow)
        self.assertEqual(sleeps[0], 0.0)
        self.assertEqual(len(sleeps), 4)
        self.assertTrue(all(value == 0.0 for value in sleeps), "each overrun yields exactly one immediate next cycle")
        self.assertEqual(len(self.posts), 4, "no more cycles than loop iterations: nothing is queued")

    # --- budget before collection ---------------------------------------------------------
    def test_exhausted_budget_prevents_any_probe_and_is_reported(self):
        self.loop(1, None)  # Establish the date and state directory.
        state = self.directory / "hardware-usage.json"
        day = int(self.wall[0] // 86400)
        state.write_text(json.dumps({"day": day, "bytes": 10 * 1024 * 1024}))
        self.posts.clear()
        self.clock.now = 0
        self.loop(3, self.hardware(), daily=10 * 1024 * 1024)
        self.assertEqual(self.collected, [], "no hardware probe ran")
        self.assertEqual(len(self.posts), 3, "legacy monitoring continued")
        self.assertIn("Hardware collection skipped: daily payload budget exhausted", self.posts[0][1]["errors"])
        self.assertTrue(all("hardware" not in payload for _, payload in self.posts))

    def test_remaining_budget_below_the_worst_case_report_blocks_collection_up_front(self):
        state = self.directory / "hardware-usage.json"
        day = int(self.wall[0] // 86400)
        budget = 65536
        state.write_text(json.dumps({"day": day, "bytes": budget - (16 * 1024 + 1024) + 1}))
        self.loop(1, self.hardware(), daily=budget)
        self.assertEqual(self.collected, [])
        state.write_text(json.dumps({"day": day, "bytes": budget - (16 * 1024 + 1024)}))
        self.clock.now = 0
        self.loop(1, self.hardware(), daily=budget)
        self.assertEqual(len(self.collected), 1)

    def test_budget_is_spent_across_cycles_exhausts_and_renews_at_the_next_utc_day(self):
        daily = 20_000
        cycle = HardwareCycle({**self.base, "hardwareDailyBytes": daily, "hardwareIntervalSec": 30, "intervalSec": 30},
                              self.directory, self.hardware(2000), self.clock, lambda: self.wall[0])
        sent = 0
        for _ in range(10):
            self.clock.now += 30
            payload = {"errors": []}
            with patch.object(transport, "exchange", return_value={"enabled": True}):
                sent += cycle.attach(payload)
        self.assertGreater(sent, 0)
        self.assertLess(sent, 10, "the budget ran out")
        self.assertLessEqual(Budget(self.directory / "hardware-usage.json", daily, lambda: self.wall[0]).remaining(), 16 * 1024 + 1024)
        # Next UTC day: renewed.
        self.wall[0] += 86400
        self.clock.now += 30
        payload = {"errors": []}
        with patch.object(transport, "exchange", return_value={"enabled": True}):
            self.assertTrue(cycle.attach(payload))
        self.assertIn("hardware", payload)

    def test_budget_survives_restart(self):
        state = self.directory / "hardware-usage.json"
        first = Budget(state, 100_000, lambda: self.wall[0])
        self.assertTrue(first.charge(60_000))
        second = Budget(state, 100_000, lambda: self.wall[0])  # A new process reading the same file.
        self.assertEqual(second.remaining(), 40_000)
        self.assertFalse(second.charge(60_000))
        self.assertTrue(second.charge(40_000))
        self.assertEqual(Budget(state, 100_000, lambda: self.wall[0]).remaining(), 0)

    def test_corrupt_state_fails_closed_then_recovers_at_the_next_day(self):
        state = self.directory / "hardware-usage.json"
        state.write_text("{not json")
        budget = Budget(state, 100_000, lambda: self.wall[0])
        self.assertEqual(budget.remaining(), 0)
        self.assertFalse(budget.charge(1))
        self.assertEqual(json.loads(state.read_text())["bytes"], 100_000, "unreadable state is replaced by an exhausted record")
        self.wall[0] += 86400
        self.assertEqual(budget.remaining(), 100_000)

    def test_clock_rewind_and_far_future_state_cannot_lock_hardware_out_for_years(self):
        state = self.directory / "hardware-usage.json"
        day = int(self.wall[0] // 86400)
        state.write_text(json.dumps({"day": day + 1, "bytes": 1}))
        budget = Budget(state, 100_000, lambda: self.wall[0])
        self.assertEqual(budget.remaining(), 0, "a rewound clock fails closed")
        state.write_text(json.dumps({"day": day + 3650, "bytes": 1}))
        self.assertFalse(budget.charge(1))
        self.assertEqual(budget.remaining(), 0)
        self.wall[0] += 86400
        self.assertEqual(budget.remaining(), 100_000, "a far-future record is replaced and expires tomorrow")

    # --- timeouts, failures and recovery --------------------------------------------------
    def test_a_failing_probe_set_never_stops_legacy_and_recovery_resumes_hardware(self):
        attempts = []

        def flaky(deadline):
            attempts.append(1)
            if len(attempts) <= 2:
                raise TimeoutError("native query timed out")
            return {"version": 1, "readings": []}

        errors = io.StringIO()
        with redirect_stderr(errors):
            self.loop(8, flaky)
        self.assertEqual(len(self.posts), 8)
        failed = [p for _, p in self.posts if "Hardware collection failed this cycle" in p.get("errors", [])]
        recovered = [p for _, p in self.posts if "hardware" in p]
        self.assertEqual(len(failed), 2)
        self.assertGreaterEqual(len(recovered), 1)
        self.assertNotIn("native query timed out", errors.getvalue(), "raw error text is never logged")
        used = json.loads((self.directory / "hardware-usage.json").read_text())["bytes"]
        self.assertLess(used, 3 * 2000, "failed cycles spent no budget")

    def test_every_hardware_cycle_receives_a_real_eight_second_deadline(self):
        self.loop(4, self.hardware())
        self.assertTrue(all(d.seconds == 8.0 for d in self.collected))

    def test_over_cap_report_is_dropped_without_spending_budget(self):
        self.loop(1, self.hardware(size=20_000))
        self.assertNotIn("hardware", self.posts[0][1])
        self.assertIn("Hardware report dropped: daily payload budget exhausted", self.posts[0][1]["errors"])
        self.assertFalse((self.directory / "hardware-usage.json").exists())

    # --- overlap ---------------------------------------------------------------------------
    def test_overlapping_cycles_are_refused_and_reported(self):
        state = self.directory / "hardware-usage.json"
        with run_lock(state):
            self.loop(1, self.hardware())
        self.assertEqual(self.collected, [])
        self.assertIn("Hardware collection skipped: another cycle is running", self.posts[0][1]["errors"])
        self.clock.now = 0
        self.posts.clear()
        self.loop(1, self.hardware())  # Lock released: the next cycle collects normally.
        self.assertEqual(len(self.collected), 1)

    # --- DEF 006: optional failures never stop legacy telemetry ----------------------------
    def assert_legacy_flows(self, cycles=4):
        self.assertEqual(len(self.posts), cycles, "a legacy post was lost")
        self.assertTrue(all(p.get("hostname") == "fixture" for _, p in self.posts))
        self.assertTrue(all("hardware" not in p for _, p in self.posts))

    def test_lock_file_permission_failure_stops_before_any_read_or_post(self):
        with patch.object(transport, "run_lock", side_effect=PermissionError(13, "denied")), redirect_stderr(io.StringIO()):
            with patch.object(transport, "post") as post, patch.object(transport, "exchange") as exchange:
                result = transport.run_collector(lambda: self.fail("telemetry was collected without a lock"),
                                                 False, self.hardware(), clock=self.clock)
                self.assertEqual(result, 3)
                post.assert_not_called()
                exchange.assert_not_called()
        self.assertEqual(self.collected, [])

    def test_missing_state_directory_does_not_stop_legacy_posts(self):
        # The lock file lives beside the budget file. A vanished directory raises FileNotFoundError.
        real = HardwareCycle.__init__

        def vanished(this, config, directory, collector, clock=None, wall=None):
            real(this, config, self.directory / "missing" / "deeper", collector, clock=clock, wall=wall)

        with patch.object(HardwareCycle, "__init__", vanished), redirect_stderr(io.StringIO()):
            self.loop(4, self.hardware())
        self.assert_legacy_flows()

    def test_unwritable_budget_state_does_not_stop_legacy_posts(self):
        with patch.object(transport.os, "replace", side_effect=PermissionError(13, "read-only filesystem")), \
                redirect_stderr(io.StringIO()):
            self.loop(4, self.hardware())
        self.assert_legacy_flows()
        self.assertIn("Hardware report dropped: daily payload budget exhausted", self.posts[0][1]["errors"])

    def test_budget_path_that_is_a_directory_does_not_stop_legacy_posts(self):
        (self.directory / "hardware-usage.json").mkdir()
        with redirect_stderr(io.StringIO()):
            self.loop(4, self.hardware())
        self.assert_legacy_flows()
        self.assertEqual(self.collected, [])

    def test_unexpected_policy_or_probe_faults_are_isolated(self):
        self.policy = OSError("unexpected")
        with redirect_stderr(io.StringIO()):
            self.loop(4, self.hardware())
        self.assert_legacy_flows()
        self.policy = {"enabled": True}
        self.posts.clear()
        self.clock.now = 0

        def broken(deadline):
            raise PermissionError(13, "sensor denied")

        with redirect_stderr(io.StringIO()):
            self.loop(4, broken)
        self.assert_legacy_flows()

    def test_a_late_failure_never_leaves_a_half_built_hardware_section(self):
        # The failure happens after collection succeeded, while charging the budget.
        with patch.object(transport.Budget, "charge", side_effect=OSError("disk error")), redirect_stderr(io.StringIO()):
            self.loop(4, self.hardware())
        self.assert_legacy_flows()
        self.assertGreaterEqual(len(self.collected), 1)

    def test_a_settle_failure_is_ignored(self):
        self.outcome = {"hardware": {"stored": False, "error": "hardware_cadence"}}
        with patch.object(HardwareCycle, "_settle", side_effect=RuntimeError("log failure")):
            self.loop(3, self.hardware())
        self.assertEqual(len(self.posts), 3)

    # --- policy ----------------------------------------------------------------------------
    def test_disabled_grant_launches_no_probe_and_is_rechecked_each_hardware_interval(self):
        self.policy = {"enabled": False}
        self.loop(6, self.hardware())
        self.assertEqual(self.collected, [])
        self.assertEqual(self.policy_calls, 3, "one policy check per 60 s, not per 30 s legacy cycle")
        self.assertEqual(len(self.posts), 6)

    def test_re_enabling_resumes_at_the_next_bounded_cycle(self):
        self.policy = {"enabled": False}
        self.loop(2, self.hardware())
        self.policy = {"enabled": True}
        self.clock.now = 120
        self.loop(2, self.hardware())
        self.assertEqual(len(self.collected), 1)

    def test_older_or_unreachable_host_keeps_the_legacy_envelope_flowing(self):
        for failure in (transport.TemporaryTransportError("down"), SystemExit("HTTP 404")):
            self.policy = failure
            self.collected.clear()
            self.posts.clear()
            self.clock.now = 0
            self.loop(3, self.hardware())
            self.assertEqual(self.collected, [])
            self.assertEqual(len(self.posts), 3)

    def test_without_local_opt_in_the_policy_is_not_even_requested(self):
        with patch.dict(os.environ, {"MC_HARDWARE_COLLECTOR": "0"}):
            self.loop(3, self.hardware())
        self.assertEqual(self.policy_calls, 0)
        self.assertEqual(self.collected, [])

    # --- server rejections -----------------------------------------------------------------
    def test_storage_rejection_backs_off_and_hostile_server_text_is_not_logged(self):
        self.outcome = {"hardware": {"stored": False, "error": "hardware_storage"}}
        errors = io.StringIO()
        with redirect_stderr(errors):
            self.loop(8, self.hardware())
        self.assertIn("Hardware report not stored: hardware_storage", errors.getvalue())
        self.assertEqual(len(self.collected), 1, "back off: no new hardware work for five minutes")
        self.outcome = {"hardware": {"stored": False, "error": "x\nINJECT secret=1"}}
        self.collected.clear()
        self.clock.now = 10_000
        errors = io.StringIO()
        with redirect_stderr(errors):
            self.loop(2, self.hardware())
        self.assertNotIn("INJECT", errors.getvalue())

    def test_cadence_rejection_does_not_back_off_and_duplicates_are_quiet(self):
        self.outcome = {"hardware": {"stored": False, "error": "hardware_cadence"}}
        with redirect_stderr(io.StringIO()):
            self.loop(6, self.hardware())
        self.assertEqual(len(self.collected), 3)
        self.outcome = {"hardware": {"stored": False, "duplicate": True}}
        errors = io.StringIO()
        with redirect_stderr(errors):
            self.loop(2, self.hardware())
        self.assertEqual(errors.getvalue(), "")


class DeadlineTests(unittest.TestCase):
    def test_slice_never_exceeds_the_remaining_time_and_refuses_when_too_little_remains(self):
        clock = Clock()
        deadline = Deadline(8.0, clock)
        self.assertEqual(deadline.slice(4), 4)
        clock.now = 5.0
        self.assertEqual(deadline.slice(4), 3.0)
        clock.now = 7.8
        self.assertIsNone(deadline.slice(4))
        self.assertAlmostEqual(deadline.slice(4, minimum=0.1), 0.2)
        clock.now = 9.0
        self.assertTrue(deadline.expired)
        self.assertEqual(deadline.remaining(), 0.0)
        self.assertEqual(deadline.elapsed(), 9.0)

    def test_collection_report_is_bounded_unique_and_honest_about_elapsed_time(self):
        clock = Clock()
        deadline = Deadline(8.0, clock)
        collection = Collection(deadline)
        for _ in range(3):
            collection.skip("gpu", "deadline")
            collection.timeout("cpu")
        for index in range(40):
            collection.skip("storage", f"r{index}")
        collection.truncate("cores")
        clock.now = 12.34
        report = collection.report()
        self.assertEqual(report["skipped"][0], {"probe": "gpu", "reason": "deadline"})
        self.assertEqual(len(report["skipped"]), 16)
        self.assertEqual(report["timeouts"], ["cpu"])
        self.assertEqual(report["truncated"], ["cores"])
        self.assertEqual(report["elapsedMs"], 12340)
        self.assertEqual(report["deadlineMs"], 8000)


if __name__ == "__main__":
    unittest.main()
