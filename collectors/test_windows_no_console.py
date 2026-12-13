"""Regression coverage for background Windows collector subprocesses."""

import os
import subprocess
import sys
import unittest
from unittest.mock import patch

import windows_collector


class TestNoConsole(unittest.TestCase):
    def test_power_shell_and_gpu_run_without_a_console(self):
        flag = 0x08000000
        result = subprocess.CompletedProcess([], 0, stdout="sample\n", stderr="")
        with (
            patch.object(windows_collector, "_NO_CONSOLE", flag),
            patch.object(windows_collector, "_NVIDIA_LAST", {"mono": None, "wall_ms": None, "text": None}),
            patch.object(windows_collector.subprocess, "run", return_value=result) as run,
        ):
            self.assertEqual(windows_collector._powershell("Write-Output sample"), "sample\n")
            self.assertEqual(windows_collector._nvidia(), "sample\n")
        self.assertEqual([call.kwargs["creationflags"] for call in run.call_args_list], [flag, flag])

    def test_bounded_reader_requests_no_console(self):
        flag = 0x08000000
        argv = ["console-probe.exe"]
        with (
            patch.object(windows_collector, "_NO_CONSOLE", flag),
            patch.object(windows_collector.subprocess, "Popen") as popen,
        ):
            child = popen.return_value.__enter__.return_value
            child.poll.return_value = 0
            child.returncode = 0
            self.assertEqual(windows_collector.windows_read(argv, 5), ("", "measured"))
        self.assertEqual(popen.call_args.args, (argv,))
        self.assertEqual(popen.call_args.kwargs["creationflags"], flag)
        self.assertFalse(popen.call_args.kwargs["shell"])

    @unittest.skipUnless(os.name == "nt", "Windows native console check")
    def test_native_windows_child_has_no_console_and_retains_stdout(self):
        for attempt in range(3):
            with self.subTest(attempt=attempt):
                code = "import ctypes; print(int(bool(ctypes.windll.kernel32.GetConsoleWindow())))"
                text, state = windows_collector.windows_read([sys.executable, "-c", code], 5)
                self.assertEqual(state, "measured")
                self.assertEqual(text.strip(), "0")


if __name__ == "__main__":
    unittest.main()
