"""One long-running collector per configuration folder, released by the OS the instant its owner ends."""

import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

import transport

HERE = Path(__file__).resolve().parent


class Stop(Exception):
    pass


class InstanceLockTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.config = self.dir / "collector.json"
        self.config.write_text(json.dumps({"baseUrl": "http://127.0.0.1:9", "token": "fixture-token-only-for-localhost-test", "intervalSec": 30}))
        env = patch.dict(os.environ, {"MC_COLLECTOR_CONFIG": str(self.config)})
        env.start()
        self.addCleanup(env.stop)

    def run_forever(self, collect=lambda: {"hostname": "fixture", "errors": []}):
        def sleep(_seconds):
            raise Stop
        with patch.object(transport, "post", return_value={"ok": True}), patch.object(transport, "exchange", return_value={}):
            return transport.run_collector(collect, False, clock=time.monotonic, sleep=sleep)

    def test_a_second_collector_for_the_same_folder_exits_with_code_3_and_does_not_collect(self):
        collected = []
        with transport.run_lock(self.dir / "collector-instance.json"):
            err = io.StringIO()
            with redirect_stderr(err):
                code = transport.run_collector(lambda: collected.append(1) or {}, False)
        self.assertEqual(code, 3)
        self.assertEqual(collected, [])
        self.assertIn("already running", err.getvalue())

    def test_the_lock_is_released_when_the_loop_ends_so_a_restart_runs(self):
        with self.assertRaises(Stop):
            self.run_forever()
        with self.assertRaises(Stop):
            self.run_forever()

    def test_once_does_not_take_the_lock_so_the_installer_check_runs_beside_the_service(self):
        with transport.run_lock(self.dir / "collector-instance.json"):
            with patch.object(transport, "post", return_value={"ok": True}), patch.object(transport, "exchange", return_value={}):
                self.assertEqual(transport.run_collector(lambda: {"hostname": "fixture", "errors": []}, True), 0)

    def test_a_folder_that_cannot_be_locked_refuses_to_collect(self):
        err = io.StringIO()
        with patch.object(transport, "run_lock", side_effect=PermissionError(13, "denied")), redirect_stderr(err):
            with patch.object(transport, "_collect_loop") as loop:
                self.assertEqual(transport.run_collector(lambda: {}, False), 3)
                loop.assert_not_called()
        self.assertIn("refusing to start", err.getvalue())

    def test_a_killed_holder_leaves_nothing_stale(self):
        code = ("import sys, time; sys.path.insert(0, %r); import transport; from pathlib import Path\n"
                "with transport.run_lock(Path(%r)):\n    print('held', flush=True); time.sleep(60)\n") % (str(HERE), str(self.dir / "collector-instance.json"))
        holder = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(holder.stdout.readline().strip(), "held")
            with self.assertRaises(FileExistsError):
                with transport.run_lock(self.dir / "collector-instance.json"):
                    pass
            holder.kill()  # TerminateProcess on Windows: no cleanup runs
            holder.wait(timeout=10)
            with transport.run_lock(self.dir / "collector-instance.json"):
                pass
        finally:
            holder.kill()
            holder.wait(timeout=10)
            holder.stdout.close()


if __name__ == "__main__":
    unittest.main()
