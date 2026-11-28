import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import network_collector as agent


class NetworkCollectorTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "config.json"

    def load(self, targets):
        self.path.write_text(json.dumps(targets))
        return agent.load_targets(self.path)

    def test_disabled_exits_before_any_file_or_transport_access(self):
        with patch.dict("os.environ", {}, clear=True), patch("sys.argv", ["network", "--once"]), patch.object(agent, "load_config") as config:
            self.assertEqual(agent.main(), 0)
            config.assert_not_called()

    def test_target_rules_refuse_urls_metadata_shell_syntax_and_cross_scope(self):
        for target in (
            {"kind": "gateway", "method": "icmp", "ip": "8.8.8.8"},
            {"kind": "internet", "method": "tcp", "ip": "192.168.1.1", "port": 443},
            {"kind": "dns", "method": "dns", "ip": "169.254.169.254"},
            {"kind": "internet", "method": "icmp", "ip": "8.8.8.8 & whoami"},
            {"kind": "internet", "method": "icmp", "ip": "224.0.0.1"},
            {"kind": "speed", "method": "https_transfer", "ip": "8.8.8.8", "host": "https://example.com"},
            {"kind": "device", "method": "tcp", "ip": "192.168.1.1", "port": True},
        ):
            with self.subTest(target=target), self.assertRaises(ValueError):
                self.load({"site": target})
        self.assertIn("site", self.load({"site": {"kind": "gateway", "method": "icmp", "ip": "192.168.1.1"}}))

    def test_ping_reports_loss_and_jitter_only_among_adjacent_responses(self):
        with patch.object(agent, "command", side_effect=[
            "Reply from 192.168.1.1: bytes=32 time=12ms TTL=64",
            "Reply from 192.168.1.1: bytes=32 time=30ms TTL=64", "Request timed out."]) as cmd:
            result = agent.probe({"method": "icmp", "ip": "192.168.1.1"}, 3)
        self.assertEqual(result, {"status": "ok", "packet": {"sent": 3, "received": 2, "pairs": 1, "jitterMs": 18}, "rttMs": 21})
        self.assertEqual(cmd.call_args.args[1][:4], ["-4", "-n", "1", "-w"])
        self.assertEqual(cmd.call_args.args[1][-1], "192.168.1.1")

    def test_permission_unknown_is_not_a_failed_check(self):
        with patch.object(agent, "command", return_value="Access is denied."):
            self.assertEqual(agent.probe({"method": "icmp", "ip": "192.168.1.1"}, 3)["status"], "unavailable")
        with patch.object(agent.socket, "socket", side_effect=PermissionError):
            self.assertEqual(agent.probe({"method": "dns", "ip": "192.168.1.1"}, 3),
                             {"status": "unavailable", "reason": "permission"})

    def test_dns_failure_and_malformed_dns(self):
        with patch.object(agent.socket, "socket") as factory, patch.object(agent.os, "urandom", return_value=b"AB"):
            client = factory.return_value.__enter__.return_value
            client.recv.return_value = b"AB\x81\x82\x00\x01\x00\x00\x00\x00\x00\x00" + agent.DNS_QUESTION
            spec = {"method": "dns", "ip": "192.168.1.1"}
            result = agent.probe(spec, 3)
            self.assertEqual((result["status"], result["reason"]), ("failed", "dns_servfail"))
            client.connect.assert_called_with(("192.168.1.1", 53))
            client.recv.return_value = b"ZZ" + client.recv.return_value[2:]
            self.assertEqual(agent.probe(spec, 3)["status"], "unavailable")

    def test_tailscale_status_is_passive_and_strips_sensitive_details(self):
        spec = {"method": "tailscale_status", "host": "device.example.ts.net"}
        peer = {"DNSName": "device.example.ts.net.", "Online": True, "Relay": "lhr", "Active": True}
        def run():
            payload = {"BackendState": "Running", "Peer": {"private-id": peer}}
            with patch.object(agent, "command", return_value=json.dumps(payload)) as cmd:
                result = agent.probe(spec, 3)
                self.assertEqual(cmd.call_args.args[1], ["status", "--json"])
                return result
        self.assertEqual(run(), {"status": "ok", "path": "relay"})
        peer["CurAddr"] = "192.168.1.2:1234"
        self.assertEqual(run(), {"status": "ok", "path": "direct"})
        peer["Active"] = False
        self.assertEqual(run(), {"status": "ok", "path": "unknown"})
        peer["Online"] = False
        self.assertEqual(run(), {"status": "failed", "reason": "peer_offline"})

    def test_speed_timeout_charges_full_budget_and_has_exclusive_persistent_limit(self):
        spec = {"ip": "8.8.8.8", "host": "example.com"}
        with patch.object(agent, "socket") as network:
            raw = network.socket.return_value.__enter__.return_value
            raw.connect.side_effect = TimeoutError()
            self.assertEqual(agent.transfer(spec, 1024, 5),
                             {"status": "failed", "reason": "timeout", "transferredBytes": 2048})
            raw.connect.assert_called_once_with(("8.8.8.8", 443))
        state = self.path.with_name("budget.json")
        with agent.run_lock(state):
            with self.assertRaises(FileExistsError):
                with agent.run_lock(state):
                    self.fail("overlapping speed test")
            self.assertTrue(agent.reserve(state, 2048, 4096, 100000))
        with agent.run_lock(state):
            self.assertFalse(agent.reserve(state, 2048, 4096, 100001))
            self.assertTrue(agent.reserve(state, 2048, 4096, 122000))
            self.assertFalse(agent.reserve(state, 2048, 4096, 144000))

    def test_only_intersection_of_local_targets_and_server_grant_is_probed(self):
        targets = {name: {"kind": "device", "method": "tcp", "ip": "192.168.1.1", "port": 443}
                   for name in ("listed", "unlisted")}
        policy = {"enabled": True, "intervalSec": 300, "timeoutMs": 1500, "concurrency": 2,
                  "targets": [{"id": "listed", "kind": "device"}, {"id": "unlisted", "kind": "gateway"}]}
        with patch.object(agent, "exchange", side_effect=[{"enabled": False}, policy, {}]) as wire, patch.object(
            agent, "probe", return_value={"status": "failed", "reason": "timeout"}
        ) as run:
            agent.cycle({}, targets, False, self.path)
            run.assert_not_called()
            agent.cycle({}, targets, False, self.path)
            run.assert_called_once()
            samples = wire.call_args.args[2]["samples"]
            self.assertEqual(samples, [{"target": "listed", "kind": "device", "method": "tcp",
                                        "status": "failed", "reason": "timeout"}])

    def test_speed_requires_matching_recent_server_admission(self):
        targets = {"speed": {"kind": "speed", "method": "https_transfer", "ip": "8.8.8.8", "host": "example.com"}}
        policy = {"enabled": True, "speedEnabled": True, "intervalSec": 300, "speedTimeoutSec": 5,
                  "speedBytesPerDirection": 1024, "speedDailyBytes": 4096,
                  "targets": [{"id": "speed", "kind": "speed"}]}
        calls = []

        def wire(_config, path, body=None):
            calls.append((path, body))
            if path.endswith("collector-policy"):
                return policy
            if path.endswith("speed-admission"):
                return {"id": body["id"], "windowMs": 35000}
            return {}

        with patch.object(agent, "exchange", side_effect=[policy, {"id": "forged", "windowMs": 35000}]), patch.object(
            agent, "transfer"
        ) as transfer:
            agent.cycle({}, targets, True, self.path.with_name("refused.json"))
            transfer.assert_not_called()
        with patch.object(agent, "exchange", side_effect=wire), patch.object(
            agent, "transfer", return_value={"status": "failed", "reason": "timeout", "transferredBytes": 2048}
        ) as transfer:
            agent.cycle({}, targets, True, self.path.with_name("accepted.json"))
            transfer.assert_called_once_with(targets["speed"], 1024, 5)
        self.assertEqual(calls[1][1]["id"], calls[2][1]["id"])
