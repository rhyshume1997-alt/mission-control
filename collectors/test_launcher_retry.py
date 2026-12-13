"""Exercise the retry decision without creating a process or scheduled task."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch


class LauncherRetryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[1] / "deploy/windows/mc-collector-launcher.pyw"
        cls.launcher = runpy.run_path(str(path))

    def setUp(self):  # Each case gets a fresh Windows API substitute.
        self.retry = self.launcher["ready_to_restart"]
        self.api = Mock()

    @patch("time.sleep")
    def test_clean_exit_duplicate_and_exhausted_budget_are_terminal(self, delay):
        for code, attempts in [(0, 0), (3, 0), (1, 3)]:
            self.assertFalse(self.retry(self.api, code, attempts))
        delay.assert_not_called()
        self.api.QueryInformationJobObject.assert_not_called()

    @patch("time.sleep")
    def test_only_the_original_supervisor_may_remain(self, delay):
        for count in (0, 1, 2, 4):
            def query(job, info, pointer, size, returned):
                self.assertEqual(info, 1)
                pointer._obj.ActiveProcesses = count
                return True

            self.api.QueryInformationJobObject.side_effect = query
            self.assertEqual(self.retry(self.api, 0xffffffff, 2), count == 1)
            delay.assert_called_with(60)

    @patch("time.sleep")
    def test_failed_inspection_cannot_authorise_a_retry(self, delay):
        self.api.QueryInformationJobObject.return_value = False
        with patch("ctypes.get_last_error", return_value=5, create=True), \
                patch("ctypes.WinError", return_value=OSError(), create=True):
            with self.assertRaises(OSError):
                self.retry(self.api, 1, 0)
