"""Run both collector entry points with fixture sensors and real loopback HTTP."""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

import transport
import ubuntu_collector as ubuntu
import windows_collector as windows


class CollectorSimulation(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.status = 200
        test = self

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                payload = self.rfile.read(int(self.headers["Content-Length"]))
                test.requests.append((self.path, self.headers["Authorization"], json.loads(payload)))
                self.send_response(test.status)
                if test.status == 307:
                    self.send_header("Location", "/should-not-be-called")
                self.end_headers()
                self.wfile.write(b'{"ok":true}')

            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Receiver)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        self.config = {"baseUrl": f"http://127.0.0.1:{server.server_port}", "token": "fixture-token-only-for-localhost", "intervalSec": 30}
        directory = self.enterContext(TemporaryDirectory())
        config = Path(directory) / "collector.json"
        config.write_text(json.dumps(self.config), encoding="utf-8")
        self.enterContext(patch.dict(os.environ, {"MC_COLLECTOR_CONFIG": str(config)}))
        self.enterContext(patch("sys.argv", ["collector", "--once"]))

    def sample(self):
        path, authorization, payload = self.requests[0]
        self.assertEqual(path, "/api/v1/telemetry")
        self.assertEqual(authorization, f"Bearer {self.config['token']}")
        return payload

    def test_windows_collects_fixture_gpu_and_leaves_missing_sensors_empty(self):
        def powershell(command):
            for marker, response in {
                "LoadPercentage": "29",
                "FreePhysicalMemory": '{"TotalVisibleMemorySize": 1000, "FreePhysicalMemory": 250}',
                "Win32_LogicalDisk": '{"DeviceID":"C:","Size":1000,"FreeSpace":200}',
                "Get-NetAdapterStatistics": "failed",
                "COMPUTERNAME": "FIXTURE-PC",
            }.items():
                if marker in command:
                    return response
            self.fail(f"Unexpected command: {command}")

        with patch.object(windows, "_powershell", side_effect=powershell), patch.object(
            windows, "_nvidia", return_value="NVIDIA RTX 5080, 54, 31, 65, 512, 16384"
        ):
            self.assertEqual(windows.main(), 0)
        sample = self.sample()
        self.assertEqual(sample["cpu"], {"percent": 29, "tempC": None})
        self.assertEqual(sample["gpu"]["tempC"], 54)
        self.assertEqual(sample["memory"]["usedBytes"], 750 * 1024)
        self.assertEqual(sample["storage"][0]["mount"], "C:")
        self.assertIsNone(sample["network"]["rxBytesPerSec"])

    def test_ubuntu_collects_fixture_proc_and_reports_missing_docker(self):
        stat = iter(["cpu 100 0 30 870 0", "cpu 150 0 50 900 0"])

        def read(path):
            if path == "/proc/stat":
                return next(stat)
            return {
                "/proc/meminfo": "MemTotal: 8000 kB\nMemAvailable: 2000 kB\n",
                "/proc/uptime": "123.5 234.0",
                "/etc/hostname": "fixture-lenovo",
            }.get(path)

        def command(argv):
            if argv == ["df", "-B1", "-P"]:
                return "Filesystem 1-blocks Used Available Capacity Mounted on\n/dev/sda 1000 100 900 10% /\n"
            if argv == ["docker", "ps", "--format", "{{json .}}"]:
                return "failed: access denied"
            self.fail(f"Unexpected command: {argv}")

        with patch.object(ubuntu, "_read", side_effect=read), patch.object(ubuntu, "_run", side_effect=command), patch.object(
            ubuntu, "_temperatures", return_value=([{"label": "cpu", "celsius": 42}], [])
        ), patch.object(ubuntu.time, "sleep"):
            self.assertEqual(ubuntu.main(), 0)
        sample = self.sample()
        self.assertEqual(sample["cpu"], {"percent": 70, "tempC": 42})
        self.assertEqual(sample["uptimeSec"], 123.5)
        self.assertEqual(sample["storage"][0]["mount"], "/")
        self.assertIsNone(sample["docker"])
        self.assertIn("Docker CLI unavailable or refused", sample["errors"])

    def test_redirect_does_not_forward_bearer_token(self):
        self.status = 307
        with self.assertRaisesRegex(SystemExit, "307"):
            transport.post(self.config, "/api/v1/telemetry", {})
        self.assertEqual(len(self.requests), 1)

    def test_transient_http_failure_returns_nonzero_in_once_mode(self):
        self.status = 503
        with patch("sys.stderr"):
            self.assertEqual(transport.run_collector(lambda: {}, True), 1)
        self.assertEqual(len(self.requests), 1)

    def test_rejects_cleartext_non_loopback(self):
        config = Path(os.environ["MC_COLLECTOR_CONFIG"])
        config.write_text(json.dumps({**self.config, "baseUrl": "http://example.invalid"}), encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "HTTPS"):
            transport.load_config()
