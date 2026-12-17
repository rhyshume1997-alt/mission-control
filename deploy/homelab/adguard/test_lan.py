"""Offline policy and lifecycle tests. No host, network or Docker operations."""
import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import stat
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

HERE = Path(__file__).parent
app = runpy.run_path(str(HERE / "lan.py"))
C, Y = app["C"], app["Y"]
ADDRESS = "192.168.1.210"
CONF = (HERE / "lan.conf.example").read_text()
MAC = "12:34:56:78:9a:bc"
LINK = dict(ifname=C.LINK, operstate="UP", address=MAC, flags=["LOWER_UP"],
            addr_info=[dict(family="inet", local=ADDRESS, prefixlen=24)])
ROUTES = [dict(dst="default", gateway=C.ROUTER, dev=C.LINK),
          dict(dst=str(C.LAN), dev=C.LINK, scope="link", prefsrc=ADDRESS)]
ROUTER = dict(dst=C.ROUTER, dev=C.LINK, lladdr="aa:bb:cc:dd:ee:ff", state=["REACHABLE"])
IDENTITY = C.identity(ADDRESS, [LINK], ROUTES, [ROUTER])
PROOF = dict(network=IDENTITY, client="192.168.1.20", name="phone", nonce="abcdef123456",
             version=2, checked=1)
DNS = "Global: 9.9.9.9\nLink 2 (wlp2s0): 1.1.1.1\nLink 4 (other):"
STUB = "nameserver 127.0.0.53\n"
FALLBACK = "[Resolve]\nFallbackDNS=9.9.9.9 1.1.1.1"
STATUS = "Global\n    Fallback DNS Servers: 9.9.9.9\n                          1.1.1.1\n\nLink 2 (wlp2s0)"
CONFIG = """filtering:
  protection_enabled: true
  filtering_enabled: true
  protection_disabled_until: null
filters:
  - enabled: true
    url: https://example.org/list
    name: Example
http:
  address: 127.0.0.1:3000
users:
  - name: owner
    password: fixture
dhcp:
  enabled: false
querylog:
  enabled: true
  file_enabled: true
dns:
  port: 5353
  upstream_dns:
    - https://dns.quad9.net/dns-query
    - tls://one.one.one.one
  bootstrap_dns:
    - 9.9.9.9
    - 1.1.1.1
  allowed_clients:
    - ::1
    - 192.168.1.0/24
    - 127.0.0.1
"""
PORTS = {f"5353/{p}": [{"HostIp": ADDRESS, "HostPort": "53"}] for p in ("tcp", "udp")}


ROW = dict(Id="lan-only", Image="sha256:" + "a"*64, HostConfig=dict(PortBindings=PORTS))
VOLUME = dict(CreatedAt="2026-01-01T00:00:00Z")
META = SimpleNamespace(st_ino=12, st_ctime_ns=34)
MARKER = "a"*64
with patch.dict(app["service_identity"].__globals__, protected=lambda path: "policy",
                volume_file=lambda *_: (CONFIG, META)):
    SERVICE = app["service_identity"](ROW, VOLUME)
SERVICE["generation"] = dict(marker=MARKER, inode=12, changed=34)
PROOF["service"] = SERVICE


class Policy(unittest.TestCase):
    @unittest.skipUnless(os.open in os.supports_dir_fd, "Linux volume inspection")
    def test_local_volume_restore_and_symlink(self):
        with tempfile.TemporaryDirectory() as root:
            volume = dict(Mountpoint=root)
            conf = Path(root) / "conf"
            conf.mkdir()
            path = conf / ".lan-generation"
            path.write_text(MARKER)
            old = app["generation"](volume)
            path.rename(conf / "backup")
            path.write_text(MARKER)
            self.assertNotEqual(old, app["generation"](volume))
            path.unlink()
            path.symlink_to(conf / "backup")
            with self.assertRaises(OSError):
                app["generation"](volume)

    def test_disabled_protection(self):
        for text in [CONFIG.replace("protection_enabled: true", "protection_enabled: false"),
                     CONFIG.replace("until: null", "until: 2030-01-01T00:00:00Z")]:
            with self.assertRaises(Y.Bad):
                Y.check_lan(text)

    def test_disabled_filtering(self):
        for key in ("filtering_enabled", "- enabled"):
            with self.assertRaises(Y.Bad):
                Y.check_lan(CONFIG.replace(key + ": true", key + ": false"))

    def test_changed_upstream_or_bootstrap(self):
        for key in ("one.one.one.one", "9.9.9.9"):
            with self.assertRaises(Y.Bad):
                Y.check_lan(CONFIG.replace(key, "8.8.8.8"))

    def test_fallback_missing_router_self_and_ambiguous(self):
        reset = "[Resolve]\nFallbackDNS=192.168.1.1\nFallbackDNS=\n"
        C.resolver(DNS, STUB, {C.LINK}, reset + FALLBACK, STATUS)
        for server in (ADDRESS, C.ROUTER, "127.0.0.1", "100.78.237.15", "fe80::1"):
            for config, status in [(FALLBACK + "\nFallbackDNS=" + server, STATUS),
                                   (FALLBACK, STATUS.replace("1.1.1.1", server))]:
                with self.assertRaises(ValueError):
                    C.resolver(DNS, STUB, {C.LINK}, config, status)
        for config, status in [("", STATUS), (FALLBACK, ""), (FALLBACK, STATUS + STATUS),
                               (FALLBACK, STATUS.replace("1.1.1.1", "9.9.9.9"))]:
            with self.assertRaises(ValueError):
                C.resolver(DNS, STUB, {C.LINK}, config, status)

    def test_root_only_file(self):
        for mode, uid, links in [(0o644, 0, 1), (0o600, 1000, 1), (0o600, 0, 2), (0o600, 0, 1)]:
            meta = SimpleNamespace(st_mode=stat.S_IFREG | mode, st_uid=uid, st_nlink=links)
            path = SimpleNamespace(lstat=lambda: meta, read_bytes=lambda: CONF.encode())
            if (mode, uid, links) == (0o600, 0, 1):
                self.assertEqual(app["protected"](path), CONF)
            else:
                with self.assertRaises(ValueError):
                    app["protected"](path)

    def test_simulated_docker_saved_and_active_mapping(self):
        cfg = dict(User=app["USER"], Entrypoint=["/binary"], Cmd=[
            "--no-check-update", "-c", "/data/conf/AdGuardHome.yaml", "-w", "/data/work"])
        host = dict(PortBindings=PORTS, NetworkMode=C.NET, RestartPolicy={"Name": "no"},
                    Privileged=False, Devices=[], CapAdd=[], Sysctls={}, CapDrop=["ALL"],
                    SecurityOpt=["no-new-privileges:true"])
        row = dict(HostConfig=host, Config=cfg, Image="fixture", State=dict(Running=True),
                   Mounts=[dict(Type="volume", Name=C.VOLUME, Destination="/data", RW=True)],
                   NetworkSettings=dict(Ports=PORTS, Networks={C.NET: dict(IPAddress=C.PRIVATE, IPAMConfig=dict(IPv4Address=C.PRIVATE))}))
        labels = {"homelab.owner": C.OWNER}
        docker = {
            "network": dict(Name=C.NET, Driver="bridge", EnableIPv6=False, Containers={}, Labels=labels,
                            IPAM=dict(Config=[dict(Subnet=C.BRIDGE, Gateway="172.30.53.1")])),
            "volume": dict(Labels=labels, Driver="local", Options={}),
            "image": dict(Config=dict(Entrypoint=cfg["Entrypoint"], Labels={"homelab.base-digest": app["LABEL"]})),
        }
        check = app["inspect_instance"]
        with patch.dict(check.__globals__, info=lambda *args: [docker[args[1]]]):
            check(row, ADDRESS)
            for bad in [dict(HostConfig=host | dict(PortBindings={})),
                        dict(NetworkSettings=row["NetworkSettings"] | dict(Ports={})),
                        dict(Mounts=[row["Mounts"][0] | dict(Name="adguard_adguard-data")]),
                        dict(HostConfig=host | dict(Privileged=True))]:
                with self.assertRaises(ValueError):
                    check(row | bad, ADDRESS)
            # Docker 29 omits empty Sysctls; a set one is still refused.
            docker29 = {k: v for k, v in host.items() if k != "Sysctls"}
            check(row | dict(HostConfig=docker29), ADDRESS)
            for bad in [docker29 | dict(Sysctls={"net.ipv4.ip_forward": "1"}), docker29 | dict(CapAdd=["NET_ADMIN"])]:
                with self.assertRaises(ValueError):
                    check(row | dict(HostConfig=bad), ADDRESS)

    def test_only_the_approved_wifi_and_one_host(self):
        self.assertEqual(C.parse_conf(CONF), ADDRESS)
        for bad in ["0.0.0.0", "*", "100.64.0.1", "127.0.0.1", "8.8.8.8", "172.17.0.1",
                    "192.168.1.0", C.ROUTER, "192.168.1.255", "192.168.1.9/24", "::1", "192.168.2.10"]:
            with self.assertRaises(ValueError, msg=bad):
                C.parse_conf(CONF.replace(ADDRESS, bad))
        for bad in [CONF.replace(C.LINK, "tailscale0"), CONF.replace("/24", "/25"),
                    CONF.replace("/24", "/16"), CONF + "subnet=192.168.1.0/24\n",
                    CONF + "enabled=yes\n", CONF.replace(str(C.LAN), "100.64.0.0/10")]:
            with self.assertRaises(ValueError):
                C.parse_conf(bad)

    def test_mac_router_binding_routes_and_ordinary_reboot(self):
        self.assertTrue(C.proof_ok(PROOF, IDENTITY, SERVICE))  # commissioned at epoch + 1, still valid
        for key in IDENTITY:
            self.assertFalse(C.proof_ok(PROOF, IDENTITY | {key: "changed"}, SERVICE))
        for route in [dict(dst="192.168.0.0/16", dev="docker0"), dict(dst="192.168.1.4", dev="tailscale0"),
                      ROUTES[0], dict(dst=str(C.LAN), dev=C.LINK, gateway="192.168.1.5")]:
            with self.assertRaises(ValueError):
                C.identity(ADDRESS, [LINK], ROUTES + [route], [ROUTER])
        for link in [LINK | dict(operstate="DOWN"), LINK | dict(ifname="eth0"), LINK | dict(addr_info=[])]:
            with self.assertRaises(ValueError):
                C.identity(ADDRESS, [link], ROUTES, [ROUTER])

    def test_router_neighbour_as_ip_prints_it(self):
        # Real `ip -j neigh show to 192.168.1.1 dev wlp2s0` output has no "dev" key.
        real = {k: v for k, v in ROUTER.items() if k != "dev"}
        self.assertEqual(C.identity(ADDRESS, [LINK], ROUTES, [real]), IDENTITY)
        for bad in [ROUTER | dict(dev="eth0"), real | dict(state=["FAILED"]), real | dict(state=[]),
                    real | dict(dst="192.168.1.5")]:
            with self.assertRaises(ValueError):
                C.identity(ADDRESS, [LINK], ROUTES, [bad])

    def test_lan_bridge_as_docker_29_prints_it(self):
        base = dict(Name=C.NET, Driver="bridge", EnableIPv6=False, Containers={},
                    Labels={"homelab.owner": C.OWNER})
        pool = dict(Subnet=C.BRIDGE, IPRange="", Gateway="172.30.53.1")
        C.networks([base | dict(IPAM=dict(Config=[pool]))])
        for bad in [pool | dict(IPRange="172.30.53.0/30"), pool | dict(AuxiliaryAddresses={"x": "172.30.53.3"}),
                    pool | dict(Gateway="172.30.53.6")]:
            with self.assertRaises(ValueError):
                C.networks([base | dict(IPAM=dict(Config=[bad]))])

    def test_docker_overlap_and_gateway(self):
        for pool in [dict(Subnet="192.168.0.0/16"), dict(Subnet="192.168.1.128/25"),
                     dict(Subnet="172.17.0.0/16", Gateway=ADDRESS)]:
            with self.assertRaises(ValueError):
                C.networks([dict(IPAM=dict(Config=[pool]), Driver="bridge", Name="other")])

    def test_exact_disjoint_sets_and_no_dhcp(self):
        Y.check_lan(CONFIG)
        self.assertTrue(Y.problems(Y.parse(CONFIG), "100.99.103.28", "100.78.237.15")[0])
        for item in ["100.64.0.0/10", "100.99.103.28", "172.30.53.1", str(C.LAN), "192.168.1.2"]:
            with self.assertRaises(Y.Bad):
                Y.check_lan(CONFIG + "    - " + item + "\n")
        for item in ["::1", "127.0.0.1", str(C.LAN)]:
            with self.assertRaises(Y.Bad):
                Y.check_lan(CONFIG.replace("    - " + item + "\n", ""))
        with self.assertRaises(Y.Bad):
            Y.check_lan(CONFIG.replace("enabled: false", "enabled: true"))

    def test_resolver_global_other_link_router_and_stub(self):
        C.resolver(DNS, STUB, {C.LINK}, FALLBACK, STATUS)
        for server in [ADDRESS, "127.0.0.1:53", "100.78.237.15", "fe80::1%wlp2s0", C.ROUTER, "2001:db8::1"]:
            for report in [DNS + " " + server, DNS.replace("9.9.9.9", server), DNS.replace("1.1.1.1", server)]:
                with self.assertRaises(ValueError):
                    C.resolver(report, STUB, {C.LINK}, FALLBACK, STATUS)
        for text in ["", "Global: 9.9.9.9", DNS + "\n???"]:
            with self.assertRaises(ValueError):
                C.resolver(text, STUB, {C.LINK}, FALLBACK, STATUS)
        with self.assertRaises(ValueError):
            C.resolver(DNS, STUB + "nameserver " + C.ROUTER, {C.LINK}, FALLBACK, STATUS)

    def test_simulated_ingress_and_ipv6_bindings(self):
        base = dict(family="ip", table=C.TABLE)
        table = [{"table": dict(family="ip", name=C.TABLE)},
                 {"chain": dict(**base, name="guard", type="filter", hook="prerouting", prio=-150, policy="accept")}]
        entries = [{"rule": dict(**base, chain="guard", expr=e)} for e in C.rules(ADDRESS)]
        C.firewall(dict(nftables=table + entries), ADDRESS)
        for i in range(len(entries)):
            with self.assertRaises(ValueError):
                C.firewall(dict(nftables=table + entries[:i] + entries[i+1:]), ADDRESS)
        # Evaluate the simulated kernel predicates against packets, not just rule counts.
        def drops(dev, dest, client, proto, port):
            fields = {"daddr": dest, "saddr": client, "iifname": dev, "dport": port}

            def matches(term):
                test = term["match"]
                left, = test["left"].values()
                if left.get("protocol") in ("tcp", "udp") and left["protocol"] != proto:
                    return False
                value = fields[left.get("field", left.get("key"))]
                expected = test["right"]
                equal = value.startswith("192.168.1.") if isinstance(expected, dict) else value == expected
                return equal == (test["op"] == "==")
            return any(all(matches(t) for t in e[:-1]) and e[-1] == {"drop": None} for e in C.rules(ADDRESS))

        for proto in ("tcp", "udp"):
            self.assertFalse(drops(C.LINK, ADDRESS, PROOF["client"], proto, 53))
            for interface in ["tailscale0", "docker0", "br-example"]:
                self.assertTrue(drops(interface, ADDRESS, PROOF["client"], proto, 53))
            for source in [C.ROUTER, "192.168.2.90", "100.64.1.10"]:
                self.assertTrue(drops(C.LINK, ADDRESS, source, proto, 53))
            self.assertTrue(drops(C.LINK, C.PRIVATE, PROOF["client"], proto, 5353))
        C.bindings(PORTS, ADDRESS)
        for other in ["::", "2001:db8::1234", "0.0.0.0", "192.168.1.2", "100.64.0.1"]:
            with self.assertRaises(ValueError):
                C.bindings(PORTS | {"5353/tcp": [{"HostIp": other, "HostPort": "53"}]}, ADDRESS)


class SimulatedLifecycle(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.proof = self.root / "commissioned.json"
        self.config = self.root / "lan.conf"
        self.config.write_text(CONF)
        self.row = ROW | dict(State=dict(Running=False, Status="exited", Health=dict(Status="starting")))
        self.volume = VOLUME.copy()
        self.policy = self.root / "lan-guard.nft"
        self.policy.write_text("policy")
        self.yaml = CONFIG
        self.marker = MARKER
        self.meta = META

        def read_volume(volume, name):
            self.assertIs(volume, self.volume)
            if name == "AdGuardHome.yaml":
                return self.yaml, META
            self.assertEqual(name, ".lan-generation")
            return self.marker, self.meta

        self.events = []
        self.identity = IDENTITY
        self.source = PROOF["client"]

        def fake_run(*args, data=None):
            self.events.append(args)
            if args[0] == "tailscale":
                raise FileNotFoundError("Tailscale unavailable")
            if args[:2] == ("docker", "start"):
                self.assertEqual(args[2], "lan-only")
                self.row["State"].update(Running=True, Status="running")
            if args[:2] == ("docker", "stop"):
                self.row["State"].update(Running=False, ExitCode=0, Status="exited")
            if args[:2] == ("docker", "run"):
                if ".lan-generation" in args[-1]:
                    self.marker = data.decode()
                return "abcdef123456"
            return ""

        def observed(observe=False):
            C.parse_conf(self.config.read_text())
            return self.identity

        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.stack.enter_context(patch.dict(app["manage"].__globals__, ROOT=self.root, PAUSE=self.root / "paused",
            PROOF=self.proof, run=fake_run, current=lambda: self.row, network=observed,
            protected=lambda p: p.read_text(), volume_file=read_volume,
            inspect_instance=lambda row, address: C.bindings(row["HostConfig"]["PortBindings"], address) or self.volume,
            scan=lambda nonce: {self.source}, secrets=type("Random", (), {"token_hex": lambda n: "abcdef123456" if n == 6 else MARKER}),
            time=type("Clock", (), {"sleep": lambda _: None, "time": lambda: 123})))

    def test_replacement_never_started(self):
        self.proof.write_text(json.dumps(PROOF))
        self.row["Id"] = "replacement"
        with self.assertRaisesRegex(ValueError, "identity changed"):
            app["supervise"]("--health", ())
        self.assertFalse(any(call[1] == "start" for call in self.events))

    def test_volume_restore_image_policy_and_v1_refused(self):
        self.proof.write_text(json.dumps(PROOF))
        for target, key, value in [(self.volume, "CreatedAt", "later"), (self.row, "Image", "changed"),
                                   (vars(self), "marker", "b"*64), (vars(self), "marker", ""),
                                   (vars(self), "meta", SimpleNamespace(st_ino=12, st_ctime_ns=35)),
                                   (vars(self), "yaml", CONFIG.replace("/list", "/other"))]:
            with patch.dict(target, {key: value}), self.assertRaises(ValueError):
                app["supervise"]("--health", ())
        self.policy.write_text("different")
        with self.assertRaises(ValueError):
            app["supervise"]("--health", ())
        self.policy.write_text("policy")
        self.proof.write_text(json.dumps(PROOF | dict(version=1)))
        with self.assertRaises(ValueError):
            app["supervise"]("--health", ())
        self.assertFalse(any(call[1] == "start" for call in self.events))

    def test_lan_boot_without_tailscale_and_filter_refresh(self):
        self.proof.write_text(json.dumps(PROOF))
        self.yaml = CONFIG.replace("name: Example", "name: Updated") + "statistics:\n  enabled: true\n"
        app["supervise"]("--health", ())
        self.assertIn(("docker", "start", "lan-only"), self.events)
        self.assertTrue(self.row["State"]["Running"])
        self.assertFalse(any("tailscale" in a for args in self.events for a in args))

    def status(self, expected):
        before = len(self.events)
        with contextlib.redirect_stdout(io.StringIO()) as out:
            if expected.startswith("FAIL"):
                with self.assertRaisesRegex(ValueError, expected[5:]):
                    app["supervise"]("--validate-lan", ())
            else:
                if expected == "OK":
                    app["supervise"]("--validate-lan", ())
                else:
                    with self.assertRaises(SystemExit) as exit:
                        app["supervise"]("--validate-lan", ())
                    self.assertNotEqual(exit.exception.code, 0)
                self.assertEqual(out.getvalue().strip(), expected)
        self.assertEqual(len(self.events), before)

    def test_observational_status_only_healthy_succeeds(self):
        self.config.unlink()
        self.status("OFF")
        self.config.write_text(CONF)
        self.status("NOT COMMISSIONED")
        self.proof.write_text(json.dumps(PROOF | dict(version=1)))
        self.status("NOT COMMISSIONED")
        self.proof.write_text(json.dumps(PROOF))
        self.status("FAIL unexpectedly stopped")
        app["supervise"]("--health", ())
        self.status("NOT READY")
        self.row["State"]["Health"]["Status"] = "unhealthy"
        self.status("FAIL unhealthy")
        self.row["State"]["Health"]["Status"] = "healthy"
        self.status("OK")
        app["supervise"]("--stop-lan", ())
        self.status("PAUSED")

    def test_lan_failure_stops_only_lan(self):
        self.proof.write_text(json.dumps(PROOF))
        app["supervise"]("--health", ())
        self.yaml = CONFIG.replace("one.one.one.one", "other.example")
        with self.assertRaises(Y.Bad):
            app["supervise"]("--health", ())
        self.assertEqual([a for a in self.events if a[1] == "stop"], [("docker", "stop", "lan-only")])
        self.assertFalse(self.row["State"]["Running"])

    def test_interrupted_health_reports_failure_and_stops_only_lan(self):
        self.proof.write_text(json.dumps(PROOF))
        supervise = app["supervise"]
        with patch.dict(supervise.__globals__, network=unittest.mock.Mock(side_effect=[
                IDENTITY, IDENTITY, KeyboardInterrupt()])):
            with self.assertRaises(KeyboardInterrupt):
                supervise("--health", ())
        self.assertEqual([a for a in self.events if a[1] == "stop"], [("docker", "stop", "lan-only")])
        self.status("FAIL unexpectedly stopped")

    def test_tailnet_and_lan_matrix(self):
        # LAN has no expiry. An old valid proof survives. Legacy expiring records do not qualify.
        for ts in ("valid", "expired", "missing"):
            for lan in ("valid", "missing", "legacy-expired", "changed", "off"):
                with self.subTest(ts=ts, lan=lan):
                    self.config.write_text(CONF)
                    self.proof.unlink(missing_ok=True)
                    self.row["State"]["Running"] = False
                    if lan == "valid":
                        self.proof.write_text(json.dumps(PROOF))
                    elif lan == "changed":
                        self.proof.write_text(json.dumps(PROOF | dict(network={})))
                    elif lan == "legacy-expired":
                        self.proof.write_text('{"expires":1}')
                    elif lan == "off":
                        self.config.unlink()
                    record = dict(name="phone", device="100.64.1.2", ts="100.64.1.3", container="ts-only",
                                  volume="ts-data", nonce="123456789abc", checked=1, expires=604801)
                    if lan in ("valid", "off"):
                        app["manage"]("--health", ())
                    else:
                        with self.assertRaises((ValueError, FileNotFoundError)):
                            app["manage"]("--health", ())
                    self.assertEqual(self.row["State"]["Running"], lan == "valid")
                    self.assertEqual(Y.valid_evidence(record if ts != "missing" else None,
                        "phone", record["device"], "ts-only", "ts-data", record["ts"],
                        604801 if ts == "expired" else 42), ts == "valid")

    def test_commission_flush_then_independent_reboot_and_pause(self):
        self.marker = ""
        app["manage"]("--check-clients-lan", ("phone", self.source))
        self.assertEqual(self.marker, MARKER)
        self.assertTrue(self.row["State"]["Running"])
        self.assertTrue(C.proof_ok(json.loads(self.proof.read_text()), IDENTITY, SERVICE))
        self.assertEqual([a[1] for a in self.events if a[1] in ("start", "stop")], ["start", "stop", "start"])
        self.assertLess(next(i for i, a in enumerate(self.events) if a[0] == "resolvectl"),
                        self.events.index(("docker", "start", "lan-only")))
        self.row["State"]["Running"] = False
        app["manage"]("--health", ())
        self.assertTrue(self.row["State"]["Running"])
        app["manage"]("--stop-lan", ())
        app["manage"]("--health", ())
        self.assertFalse(self.row["State"]["Running"])
        self.assertFalse(any("tailscale" in arg for call in self.events for arg in call))

    def test_changed_router_closes_lan_and_recovers_after_outage(self):
        self.proof.write_text(json.dumps(PROOF))
        supervise = app["supervise"]
        supervise("--health", ())
        self.assertTrue(self.row["State"]["Running"])
        with patch.dict(supervise.__globals__, network=unittest.mock.Mock(side_effect=OSError("router down"))):
            with self.assertRaises(OSError):
                supervise("--health", ())
        self.assertFalse(self.row["State"]["Running"])
        self.assertTrue(self.proof.exists())
        supervise("--health", ())
        self.assertTrue(self.row["State"]["Running"])
        self.identity = IDENTITY | {"router_mac": "12:11:22:33:44:55"}
        with self.assertRaises(ValueError):
            supervise("--health", ())
        self.assertFalse(self.row["State"]["Running"])
        self.assertFalse(self.proof.exists())
        self.identity = IDENTITY
        self.proof.write_text(json.dumps(PROOF))
        supervise("--health", ())
        self.assertTrue(self.row["State"]["Running"])
        self.config.write_text(CONF.replace(C.LINK, "tailscale0"))
        with self.assertRaises(ValueError):
            supervise("--health", ())
        self.assertFalse(self.row["State"]["Running"])

    def test_interrupted_probe_uses_verified_id(self):
        with patch.dict(app["supervise"].__globals__, network=unittest.mock.Mock(side_effect=[
                IDENTITY, IDENTITY, OSError("link lost")])):
            with self.assertRaises(OSError):
                app["supervise"]("--check-clients-lan", ("phone", self.source))
        self.assertIn(("docker", "stop", "lan-only"), self.events)
        self.assertFalse(self.row["State"]["Running"])
        self.assertFalse(self.proof.exists())

    def test_masked_client_never_commissions(self):
        self.source = "172.30.53.1"
        with self.assertRaises(ValueError):
            app["manage"]("--check-clients-lan", ("phone", PROOF["client"]))
        self.assertFalse(self.proof.exists())
        self.assertFalse(self.row["State"]["Running"])


if __name__ == "__main__":
    unittest.main()
