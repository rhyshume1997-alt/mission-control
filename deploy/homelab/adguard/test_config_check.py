"""Offline checks for the owner list and AdGuard's independent controls."""
import json
from pathlib import Path
import runpy
import unittest


HERE = Path(__file__).parent
reader = runpy.run_path(str(HERE / "config-check.py"))
SERVER = "100.100.1.5"
PHONE = "100.101.2.9"
PC = "100.101.2.11"


class Devices(unittest.TestCase):
    def test_one_to_eight(self):
        parse = reader["parse_devices"]
        self.assertEqual(parse(f"phone {PHONE}\n", SERVER), {"phone": PHONE})
        eight = "\n".join(f"pc-{n} 100.64.0.{n}" for n in range(1, 9))
        self.assertEqual(len(parse(eight, SERVER)), 8)
        with self.assertRaises(reader["Bad"]):
            parse(eight + f"\nphone {PHONE}", SERVER)

    def test_bad_lines_and_addresses(self):
        for line in ["", " ", "# comment", f"pc  {PC}", f"pc\t{PC}", f"pc {PC} extra",
                     f"../pc {PC}", f"pc {PC}\n", f"phone {PC}", f"pc {PHONE}",
                     f"pc {SERVER}", f"pc {PC}/32", "pc 100.64.0.0/10", "pc 172.18.0.1",
                     "pc 100.100.100.100", "pc 100.128.0.1", "pc 100.63.255.255",
                     "pc 100.64.01.1", "pc ::1", "pc 100.64.1.256"]:
            with self.subTest(line=line), self.assertRaises(reader["Bad"]):
                reader["parse_devices"](f"phone {PHONE}\n{line}\n", SERVER)

    def test_exact_set(self):
        def errors(items):
            dns = {"upstream_dns": ["tls://example.org"], "allowed_clients": items}
            return reader["problems"]({"dns": dns}, f"{PHONE},{PC}", SERVER)[0]

        expected = ["::1", PC, "127.0.0.1", PHONE]
        self.assertFalse(errors(expected))
        for item in expected:
            self.assertTrue(errors([x for x in expected if x != item]))
        for item in [PC, "100.77.1.2", "172.18.0.1", "100.64.0.0/10", PC + "/32"]:
            self.assertTrue(errors(expected + [item]))

    def test_expiry_and_identity(self):
        proof = dict(container="id", volume="data", ts=SERVER, name="phone", device=PHONE,
                     nonce="0123456789ab", checked=100, expires=604900)

        def valid(now, **changes):
            return reader["valid_evidence"](proof | changes, "phone", PHONE, "id", "data", SERVER, now)

        self.assertTrue(valid(604899))
        self.assertFalse(valid(604900))
        self.assertFalse(valid(99))
        for change in [dict(expires=604901), dict(name="pc"), dict(device=PC), dict(nonce="bad"),
                       dict(volume="old"), dict(container="old"), dict(ts=PC), dict(version=2)]:
            self.assertFalse(valid(101, **change))

    def test_dns_protocols_exclusion_and_desktop_ssh(self):
        policy = json.loads((HERE / "tailnet-grants.example.hujson").read_text())
        grant, = policy["grants"]
        server, = grant["dst"]
        clients = reader["parse_devices"]((HERE / "devices.list.example").read_text(), server)
        allowed, denied = set(), set()
        for case in policy["tests"]:
            src, proto = case["src"], case["proto"]
            self.assertIn(proto, ("tcp", "udp"))
            if src == clients["rhysdesktop"]:
                self.assertNotIn(server + ":22", case.get("deny", []))
            if server + ":53" in case.get("accept", []):
                allowed.add((src, proto))
            if server + ":53" in case.get("deny", []):
                denied.add((src, proto))
        self.assertEqual(allowed, {(ip, p) for ip in clients.values() for p in ("tcp", "udp")})
        excluded, = {ip for ip, _ in denied}
        self.assertTrue(reader["tailnet"](excluded))
        self.assertNotIn(excluded, [server, *clients.values()])
        self.assertEqual(denied, {(excluded, "tcp"), (excluded, "udp")})

    def test_partial_records_veto_a_valid_source(self):
        nonce = "0123456789ab"
        row = json.dumps(dict(IP=PHONE, QH=nonce + ".adguard-check.invalid")).encode()
        for broken in [row, b'{"IP":', b'{}\n', b'{"IP":"x"}\n', b'\xff\n']:
            with self.subTest(broken=broken), self.assertRaises((reader["Bad"], ValueError)):
                reader["sources"]([row + b"\n", broken], nonce)

    def test_example_policy_matches_list(self):
        policy = json.loads((HERE / "tailnet-grants.example.hujson").read_text())
        grant, = policy["grants"]
        server, = grant["dst"]
        devices = reader["parse_devices"]((HERE / "devices.list.example").read_text(), server)
        self.assertEqual(grant, dict(src=list(devices.values()), dst=[server], ip=["tcp:53", "udp:53"]))


if __name__ == "__main__":
    unittest.main()
