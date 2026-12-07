"""Sys network inventory tests. FIXTURES, NOT LIVE DATA: the /proc tables and the Tailscale status below are written by
hand in the documented formats. Nothing here runs Tailscale or reads this machine's /proc."""

import json
import tempfile
import unittest
from pathlib import Path

import sys_sources as ss
import transport

NOW = 1_796_630_400.0  # 2026-12-07T08:00:00Z
SECTION = {"intervalSec": 300, "tailnet": True, "listeningPorts": True}

TCP = """  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:0CEA 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1 0000000000000000 100 0 0 10 0
   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 2 1 0000000000000000 100 0 0 10 0
   2: 01004064:01BB 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 3 1 0000000000000000 100 0 0 10 0
   3: 0100A8C0:0016 0200A8C0:D431 01 00000000:00000000 02:000A7B3F 00000000     0        0 4 4 0000000000000000 20 4 30 10 -1
   4: 0A01A8C0:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 5 1 0000000000000000 100 0 0 10 0
"""
TCP6 = """  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000000000000000000001000000:0CEA 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 6 1 0000000000000000 100 0 0 10 0
   1: 00000000000000000000000000000000:0050 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 7 1 0000000000000000 100 0 0 10 0
"""
UDP = """   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops
  1: 3500007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000   101        0 8 2 0000000000000000 0
  2: 0100A8C0:A1B2 0101A8C0:0035 01 00000000:00000000 00:00000000 00000000   101        0 9 2 0000000000000000 0
"""
UDP6 = """  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops
"""

STATUS = {
    "BackendState": "Running",
    "Self": {"ID": "nSELF11CNTRL", "HostName": "desktop", "DNSName": "desktop.example.ts.net.", "OS": "windows",
             "Online": True, "Created": "2026-08-01T10:00:00.123456789Z", "PublicKey": "nodekey:secret-shaped",
             "TailscaleIPs": ["100.64.0.1"]},
    "Peer": {
        "nodekey:a": {"ID": "nLENOVO1CNTRL", "HostName": "homelab", "DNSName": "homelab.example.ts.net.", "OS": "linux",
                      "Online": True, "Created": "2026-09-01T10:00:00Z", "RxBytes": 123, "Addrs": ["203.0.113.4:41641"]},
        "nodekey:b": {"ID": "nPHONE11CNTRL", "HostName": "phone\x1b[31m", "DNSName": "phone.example.ts.net.",
                      "OS": "iOS", "Online": False, "Created": "not a date"},
    },
}


class Ports(unittest.TestCase):
    def test_listening_sockets_by_kind_of_address_only(self):
        result = ss.ports_from_proc({"tcp": TCP, "tcp6": TCP6, "udp": UDP, "udp6": UDP6})
        self.assertEqual(result["state"], "ok")
        self.assertEqual(result["ports"], [
            {"protocol": "tcp", "port": 22, "scope": "any"},
            {"protocol": "tcp", "port": 80, "scope": "any"},
            {"protocol": "tcp", "port": 443, "scope": "tailnet"},
            {"protocol": "tcp", "port": 3306, "scope": "loopback"},
            {"protocol": "tcp", "port": 8080, "scope": "private"},
            {"protocol": "udp", "port": 53, "scope": "loopback"},
        ])
        self.assertNotIn("192.168", json.dumps(result), "addresses are never sent")

    def test_an_unreadable_table_is_unavailable_never_empty(self):
        result = ss.ports_from_proc({"tcp": TCP, "tcp6": None, "udp": UDP, "udp6": UDP6})
        self.assertEqual(result, {"state": "unavailable", "ports": [], "truncated": False})

    def test_garbage_is_invalid(self):
        self.assertEqual(ss.ports_from_proc({"tcp": "h\n 0: zz:yy 0 0A", "tcp6": "", "udp": "", "udp6": ""})["state"],
                         "invalid")

    def test_reads_proc_files(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in (("tcp", TCP), ("tcp6", TCP6), ("udp", UDP), ("udp6", UDP6)):
                Path(folder, name).write_text(text, encoding="ascii")
            self.assertEqual(len(ss.read_ports(Path(folder))["ports"]), 6)
            Path(folder, "udp6").unlink()
            self.assertEqual(ss.read_ports(Path(folder))["state"], "unavailable")

    def test_capped(self):
        lines = "h\n" + "".join(f" {i}: 00000000:{i + 1:04X} 00000000:0000 0A x\n" for i in range(ss.MAX_PORTS + 5))
        result = ss.ports_from_proc({"tcp": lines, "tcp6": "", "udp": "", "udp6": ""})
        self.assertEqual((len(result["ports"]), result["truncated"]), (ss.MAX_PORTS, True))


class Tailnet(unittest.TestCase):
    def test_devices_without_keys_addresses_or_counters(self):
        result = ss.tailnet_from_status(json.dumps(STATUS))
        self.assertEqual(result["state"], "ok")
        self.assertEqual(result["devices"], [
            {"id": "nSELF11CNTRL", "name": "desktop", "dnsLabel": "desktop", "os": "windows", "online": True,
             "self": True, "createdAt": "2026-08-01T10:00:00Z"},
            {"id": "nLENOVO1CNTRL", "name": "homelab", "dnsLabel": "homelab", "os": "linux", "online": True,
             "self": False, "createdAt": "2026-09-01T10:00:00Z"},
            {"id": "nPHONE11CNTRL", "name": "phone [31m", "dnsLabel": "phone", "os": "iOS", "online": False,
             "self": False, "createdAt": None},
        ])
        text = json.dumps(result)
        for secret in ("nodekey", "100.64", "203.0.113", "RxBytes"):
            self.assertNotIn(secret, text)

    def test_not_running_or_unreadable(self):
        self.assertEqual(ss.tailnet_from_status(None)["state"], "unavailable")
        self.assertEqual(ss.tailnet_from_status(json.dumps({"BackendState": "Stopped"}))["state"], "unavailable")
        self.assertEqual(ss.tailnet_from_status("not json")["state"], "invalid")
        bad = json.loads(json.dumps(STATUS))
        bad["Peer"]["nodekey:a"]["ID"] = "../../etc"
        self.assertEqual(ss.tailnet_from_status(json.dumps(bad))["state"], "invalid", "a malformed ID is not guessed at")

    def test_runs_tailscale_status_only(self):
        seen = []

        def run(argv, timeout, maximum):
            seen.append(argv[1:])
            return json.dumps(STATUS)

        original = ss._tailscale_binary
        ss._tailscale_binary = lambda: "tailscale"
        try:
            self.assertEqual(ss.read_tailnet(run)["state"], "ok")
        finally:
            ss._tailscale_binary = original
        self.assertEqual(seen, [["status", "--json"]])


class Report(unittest.TestCase):
    def test_off_sections_say_not_configured(self):
        body = ss.report({"intervalSec": 300, "tailnet": True, "listeningPorts": False}, NOW,
                         ss.tailnet_from_status(json.dumps(STATUS)), None)
        self.assertEqual((body["schema"], body["source"], body["observedAt"]), (1, "sys-sources", "2026-12-07T08:00:00Z"))
        self.assertEqual(body["listeningPorts"], {"state": "not_configured", "ports": [], "truncated": False})

    def test_kept_within_budget(self):
        devices = [{"id": f"n{i:010d}", "name": "x" * 60, "dnsLabel": "x" * 60, "os": "linux", "online": True,
                    "self": False, "createdAt": None} for i in range(60)]
        body = ss.report(SECTION, NOW, {"state": "ok", "devices": devices, "truncated": False},
                         {"state": "ok", "ports": [], "truncated": False})
        self.assertLessEqual(len(json.dumps(body, separators=(",", ":"))), ss.MAX_REPORT_BYTES)
        self.assertTrue(body["tailnet"]["truncated"])

    def test_observe_never_raises(self):
        def run(argv, timeout, maximum):
            raise RuntimeError("boom")

        original = ss._tailscale_binary
        ss._tailscale_binary = lambda: "tailscale"
        try:
            body = ss.observe(SECTION, lambda: NOW, run, Path("/does/not/exist"))
        finally:
            ss._tailscale_binary = original
        self.assertEqual(body["tailnet"]["state"], "unavailable")
        self.assertEqual(body["listeningPorts"]["state"], "unavailable")


class Config(unittest.TestCase):
    def test_section(self):
        self.assertIsNone(ss.config_section(None))
        self.assertEqual(ss.config_section({"tailnet": True}), {"intervalSec": 300, "tailnet": True, "listeningPorts": False})
        for bad in ({}, {"tailnet": False}, {"tailnet": "yes"}, {"tailnet": True, "intervalSec": 30}, {"other": 1}, []):
            with self.assertRaises(ValueError):
                ss.config_section(bad)


class Cycle(unittest.TestCase):
    def test_read_after_a_post_and_attached_once(self):
        clock = [0.0]
        cycle = transport.SourcesCycle({"sysSources": SECTION}, lambda section: {"source": "sys-sources"},
                                       lambda: clock[0])
        payload = {}
        self.assertFalse(cycle.attach(payload))
        cycle.read()
        self.assertTrue(cycle.attach(payload))
        self.assertEqual(payload["sysSources"], {"source": "sys-sources"})
        self.assertFalse(cycle.attach({}), "attached once")
        cycle.read()
        self.assertIsNone(cycle.pending, "not due again until the interval passes")
        clock[0] = 301
        cycle.read()
        self.assertIsNotNone(cycle.pending)

    def test_never_pushes_the_request_over_budget(self):
        cycle = transport.SourcesCycle({"sysSources": SECTION}, lambda section: {"big": "x" * 40_000}, lambda: 0.0)
        cycle.read()
        payload = {"core": 1}
        cycle.attach(payload)
        self.assertLessEqual(transport._size(payload), transport.REQUEST_BUDGET_BYTES)
        self.assertEqual(payload["sysSources"]["tailnet"]["state"], "unavailable")

    def test_a_failing_reader_leaves_the_payload_alone(self):
        def boom(section):
            raise RuntimeError("x")

        cycle = transport.SourcesCycle({"sysSources": SECTION}, boom, lambda: 0.0)
        cycle.read()
        payload = {"core": 1}
        self.assertFalse(cycle.attach(payload))
        self.assertEqual(payload, {"core": 1})


if __name__ == "__main__":
    unittest.main()
