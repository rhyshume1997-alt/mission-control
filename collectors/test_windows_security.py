"""Windows security reader tests.

FIXTURES, NOT LIVE DATA. `LIVE_SHAPE` copies the shape (and the values) that the real script printed on the owner's
desktop on 7 December 2026, unelevated, recorded in docs/SYS-WINDOWS-SOURCES.md; every other answer is written by hand.
No PowerShell runs in these tests.
"""

import copy
import json
import re
import sys
import unittest

import transport
import windows_security as ws

NOW = 1_796_630_400.0  # a fixed clock: 2026-12-07T08:00:00Z
SECTION = {"intervalSec": 300}
DAY = 86_400


def stamp(seconds_ago):
    return ws.iso(NOW - seconds_ago)


LIVE_SHAPE = {
    "firewall": {"active": "Private, Public", "profiles": [
        {"outbound": "Allow", "name": "Domain", "inbound": "Block", "enabled": "True"},
        {"outbound": "Allow", "name": "Private", "inbound": "Block", "enabled": "True"},
        {"outbound": "Allow", "name": "Public", "inbound": "Block", "enabled": "True"}]},
    "products": {"av": ["Windows Defender", "Norton 360 for Gamers"], "fw": ["Norton 360 for Gamers"]},
    "counts": {"defender:5001": 0, "firewall:2083": 0, "defender:1116": 0, "system:104": 0, "system:7045": 1,
               "system:6008": 0, "defender:1117": 0},
    "logs": {"firewall": {"oldest": stamp(3 * DAY)}, "security": {"error": "needs_admin"},
             "system": {"oldest": stamp(50 * DAY)}, "defender": {"oldest": stamp(110 * DAY)}},
    "defender": {"mode": "Passive Mode", "outOfDate": False, "rtp": False, "full": None, "tamper": True, "quick": None,
                 "sig": stamp(8 * 3600), "service": True, "av": True},
}


def raw(**changes):
    data = copy.deepcopy(LIVE_SHAPE)
    for key, value in changes.items():
        if value is None:
            data.pop(key, None)
        else:
            data[key] = value
    return json.dumps(data)


def rows(report):
    return {(r["log"], r["id"]): r for r in report["events"]}


class Summarise(unittest.TestCase):
    def test_the_recorded_desktop_reading(self):
        report = ws.summarise(raw(), NOW, SECTION)
        self.assertEqual(report["state"], "ok")
        self.assertEqual(report["source"], "windows-security")
        self.assertEqual(report["observedAt"], "2026-12-07T08:00:00Z")
        d = report["defender"]
        self.assertEqual((d["state"], d["realTimeProtection"], d["runningMode"]), ("ok", False, "passive"))
        self.assertIsNone(d["lastQuickScanAt"], "no scan recorded stays null, never a made-up date")
        self.assertEqual(d["signaturesUpdatedAt"], stamp(8 * 3600))
        self.assertEqual(report["products"], {"state": "ok", "antivirus": ["Windows Defender", "Norton 360 for Gamers"],
                                              "firewall": ["Norton 360 for Gamers"]})
        self.assertEqual([(p["name"], p["enabled"], p["inbound"], p["active"]) for p in report["firewall"]["profiles"]],
                         [("domain", True, "block", False), ("private", True, "block", True),
                          ("public", True, "block", True)])
        self.assertEqual([(r["log"], r["id"]) for r in report["events"]], [(k, i) for k, _, i in ws.EVENTS])
        self.assertEqual(rows(report)[("system", 7045)]["count"], 1)
        self.assertEqual(report["counts"], {"counted": 7, "partial": 0, "needsAdmin": 6, "unavailable": 0, "seen": 1})
        self.assertLessEqual(len(json.dumps(report, separators=(",", ":"))), ws.MAX_REPORT_BYTES)

    def test_matches_the_fixture_mission_control_is_tested_against(self):
        from pathlib import Path
        path = Path(__file__).resolve().parent.parent / "src/lib/mission/sys/fixtures/windows-security-reading.json"
        self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["report"], ws.summarise(raw(), NOW, SECTION))

    def test_an_unreadable_log_is_never_counted_as_zero(self):
        report = ws.summarise(raw(), NOW, SECTION)
        for (log, _), row in rows(report).items():
            if log == "security":
                self.assertEqual((row["state"], row["count"]), ("needs_admin", None))
        # Even if PowerShell somehow wrote a count for a log it could not open, it is not believed.
        data = json.loads(raw())
        data["counts"]["security:4625"] = 0
        report = ws.summarise(json.dumps(data), NOW, SECTION)
        self.assertEqual(rows(report)[("security", 4625)]["count"], None)

    def test_a_log_that_does_not_reach_back_24_hours_gives_partial_counts(self):
        logs = {**LIVE_SHAPE["logs"], "firewall": {"oldest": stamp(3600)}, "system": {"oldest": None, "empty": True}}
        report = ws.summarise(raw(logs=logs), NOW, SECTION)
        self.assertEqual(rows(report)[("firewall", 2083)]["state"], "partial")
        self.assertEqual(rows(report)[("system", 104)]["state"], "partial", "an empty log may just have been cleared")
        self.assertEqual(report["counts"]["partial"], 4)

    def test_a_readable_security_log_is_counted(self):
        logs = {**LIVE_SHAPE["logs"], "security": {"oldest": stamp(30 * DAY)}}
        counts = {**LIVE_SHAPE["counts"], **{f"security:{i}": 0 for _, _, i in ws.EVENTS}, "security:4625": 3}
        report = ws.summarise(raw(logs=logs, counts=counts), NOW, SECTION)
        self.assertEqual(rows(report)[("security", 4625)], {"log": "security", "id": 4625, "state": "counted",
                                                            "count": 3, "capped": False})
        self.assertEqual(report["counts"]["needsAdmin"], 0)

    def test_counts_are_capped_and_flagged(self):
        report = ws.summarise(raw(counts={**LIVE_SHAPE["counts"], "system:7045": 1001}), NOW, SECTION)
        self.assertEqual(rows(report)[("system", 7045)], {"log": "system", "id": 7045, "state": "counted",
                                                          "count": 1000, "capped": True})

    def test_a_count_that_failed_or_is_odd_is_unavailable(self):
        counts = {**LIVE_SHAPE["counts"], "system:7045": "unavailable", "system:104": -1, "system:6008": True,
                  "defender:1116": "needs_admin", "defender:1117": None}
        r = rows(ws.summarise(raw(counts=counts), NOW, SECTION))
        self.assertEqual([r[("system", i)]["state"] for i in (7045, 104, 6008)], ["unavailable"] * 3)
        self.assertEqual(r[("defender", 1116)]["state"], "needs_admin")
        self.assertEqual(r[("defender", 1117)]["state"], "unavailable")

    def test_defender_unreadable_or_malformed(self):
        report = ws.summarise(raw(defender=None, defenderError="needs_admin"), NOW, SECTION)
        self.assertEqual(report["defender"]["state"], "needs_admin")
        self.assertIsNone(report["defender"]["realTimeProtection"], "unreadable is never shown as on")
        for bad in ({**LIVE_SHAPE["defender"], "extra": 1}, {**LIVE_SHAPE["defender"], "rtp": "True"},
                    {**LIVE_SHAPE["defender"], "sig": "07/12/2026 00:04:20"},
                    {**LIVE_SHAPE["defender"], "sig": stamp(-3600)}):
            self.assertEqual(ws.summarise(raw(defender=bad), NOW, SECTION)["defender"]["state"], "invalid")

    def test_running_modes(self):
        for mode, expected in (("Normal", "active"), ("SxS Passive Mode", "passive"), ("EDR Block Mode", "edr_block"),
                               ("Not running", "not_running"), ("Something new", "other")):
            defender = {**LIVE_SHAPE["defender"], "mode": mode}
            self.assertEqual(ws.summarise(raw(defender=defender), NOW, SECTION)["defender"]["runningMode"], expected)

    def test_firewall_must_be_exactly_three_known_profiles(self):
        profiles = LIVE_SHAPE["firewall"]["profiles"]
        for bad in ({"active": "Private", "profiles": profiles[:2]},
                    {"active": "Private", "profiles": [*profiles[:2], profiles[1]]},
                    {"active": "Private", "profiles": [*profiles[:2], {**profiles[2], "enabled": "NotConfigured"}]},
                    {"active": "Work", "profiles": profiles},
                    {"active": "Private", "profiles": [*profiles[:2], {**profiles[2], "inbound": "Drop"}]}):
            self.assertEqual(ws.summarise(raw(firewall=bad), NOW, SECTION)["firewall"],
                             {"state": "invalid", "profiles": []})
        off = {"active": "Public", "profiles": [*profiles[:2], {**profiles[2], "enabled": "False"}]}
        public = ws.summarise(raw(firewall=off), NOW, SECTION)["firewall"]["profiles"][2]
        self.assertEqual((public["enabled"], public["active"]), (False, True))

    def test_product_names_are_untrusted_text(self):
        products = {"av": ["Evil\u202e\x07 AV" + "x" * 200, "Evil\u202e\x07 AV" + "x" * 200, "B", "C", "D"], "fw": []}
        names = ws.summarise(raw(products=products), NOW, SECTION)["products"]["antivirus"]
        self.assertEqual(len(names), 4, "duplicates removed and the list capped")
        self.assertTrue(all(n.isprintable() and len(n) <= 60 for n in names))
        self.assertEqual(ws.summarise(raw(products={"av": [1], "fw": []}), NOW, SECTION)["products"]["state"], "invalid")

    def test_the_report_is_cut_to_size_by_dropping_product_names(self):
        wide = "\U0001F512" * 30  # each one costs 12 bytes as JSON escapes
        products = {"av": [str(i) + wide for i in range(5)], "fw": [str(i) + wide for i in range(5)]}
        report = ws.summarise(raw(products=products), NOW, SECTION)
        self.assertLessEqual(len(json.dumps(report, separators=(",", ":"))), ws.MAX_REPORT_BYTES)
        self.assertTrue(report["truncated"])
        self.assertEqual(report["counts"]["counted"], 7, "event counts are never what gets cut")

    def test_unexpected_output_is_invalid(self):
        for text in ("not json", "[]", raw(extra={"x": 1}), raw(logs=None)):
            with self.assertRaises(ws.Invalid):
                ws.summarise(text, NOW, SECTION)


class Observe(unittest.TestCase):
    def test_reader_outcomes(self):
        ok = ws.observe(SECTION, lambda argv, timeout, maximum: (raw(), "measured"), now=lambda: NOW)
        self.assertEqual(ok["state"], "ok")
        cases = {"timeout": (None, "timeout"), "unavailable": (None, "unavailable"), "empty": ("", "measured"),
                 "denied": (None, "permission_denied")}
        for name, answer in cases.items():
            report = ws.observe(SECTION, lambda argv, timeout, maximum, a=answer: a, now=lambda: NOW)
            self.assertEqual(report["state"], "unavailable", name)
            self.assertTrue(report["reason"])
            self.assertEqual((report["defender"], report["firewall"], report["events"]), (None, None, []))
        bad = ws.observe(SECTION, lambda argv, timeout, maximum: ("{}", "measured"), now=lambda: NOW)
        self.assertEqual((bad["state"], bad["reason"]), ("invalid", "PowerShell returned an unexpected shape"))

        def boom(argv, timeout, maximum):
            raise RuntimeError("x")
        self.assertEqual(ws.observe(SECTION, boom, now=lambda: NOW)["state"], "unavailable")

    def test_the_reader_is_bounded(self):
        seen = {}

        def reader(argv, timeout, maximum):
            seen.update(argv=argv, timeout=timeout, maximum=maximum)
            return raw(), "measured"
        ws.observe(SECTION, reader, now=lambda: NOW, powershell="C:/ps.exe")
        self.assertEqual(seen["argv"][:4], ["C:/ps.exe", "-NoProfile", "-NonInteractive", "-Command"])
        self.assertEqual((seen["timeout"], seen["maximum"]), (12, 16 * 1024))


class Script(unittest.TestCase):
    def test_the_script_only_reads(self):
        cmdlets = set(re.findall(r"(?:^|[|({;=\s])([A-Z][A-Za-z]+-(?:Mp|Net|Cim|Win|Object|Json)[A-Za-z]*)", ws.SCRIPT))
        self.assertEqual(cmdlets, {"Get-MpComputerStatus", "Get-CimInstance", "Get-NetFirewallProfile",
                                   "Get-NetFirewallSetting", "Get-WinEvent", "Select-Object", "ForEach-Object",
                                   "ConvertTo-Json"})
        for word in ("Set-", "Add-", "Remove-", "New-", "Start-", "Stop-", "Enable-", "Disable-", "Invoke-", "RunAs",
                     "Message", "Clear-", "Update-"):
            self.assertNotIn(word, ws.SCRIPT)

    def test_every_event_belongs_to_a_known_log(self):
        self.assertEqual({k for k, _, _ in ws.EVENTS}, set(ws.LOG_NAMES))
        self.assertEqual(len(set((k, i) for k, _, i in ws.EVENTS)), len(ws.EVENTS))
        self.assertNotIn("__", ws.SCRIPT, "every placeholder was filled")
        self.assertNotIn("FilterHashtable", ws.SCRIPT, "FilterHashtable hides access denied on the Security log")


class Config(unittest.TestCase):
    def test_section(self):
        self.assertIsNone(ws.config_section(None))
        self.assertEqual(ws.config_section({}), {"intervalSec": 300})
        self.assertEqual(ws.config_section({"intervalSec": 60}), {"intervalSec": 60})
        for bad in ([], {"intervalSec": 59}, {"intervalSec": 3601}, {"intervalSec": True}, {"intervalSec": 300.0},
                    {"other": 1}):
            with self.assertRaises(ValueError):
                ws.config_section(bad)

    def test_an_ubuntu_collector_without_the_module_refuses_the_section(self):
        saved = sys.modules.get("windows_security")
        sys.modules["windows_security"] = None  # import now raises ImportError, as on an Ubuntu install
        try:
            self.assertIsNone(transport._security_section(None))
            with self.assertRaises(ValueError):
                transport._security_section({})
        finally:
            sys.modules["windows_security"] = saved


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class Cycle(unittest.TestCase):
    def config(self):
        return {"windowsSecurity": {"intervalSec": 300}}

    def report(self, section):
        return ws.summarise(raw(), NOW, section)

    def test_attached_on_its_own_cadence(self):
        clock = Clock()
        cycle = transport.SecurityCycle(self.config(), self.report, clock)
        payload = {"hostname": "desktop"}
        self.assertTrue(cycle.attach(payload))
        self.assertEqual(payload["windowsSecurity"]["state"], "ok")
        clock.t += 30
        later = {"hostname": "desktop"}
        self.assertFalse(cycle.attach(later))
        self.assertNotIn("windowsSecurity", later)
        clock.t += 271
        self.assertTrue(cycle.attach(later))

    def test_off_without_a_section_or_an_observer(self):
        payload = {}
        self.assertFalse(transport.SecurityCycle({"windowsSecurity": None}, self.report).attach(payload))
        self.assertFalse(transport.SecurityCycle(self.config(), None).attach(payload))
        self.assertEqual(payload, {})

    def test_never_pushes_the_request_over_budget(self):
        payload = {"hostname": "desktop", "pad": "x" * (transport.REQUEST_BUDGET_BYTES - 1500)}
        self.assertTrue(transport.SecurityCycle(self.config(), self.report).attach(payload))
        self.assertEqual(payload["windowsSecurity"]["state"], "unavailable")
        self.assertIn("did not fit", payload["windowsSecurity"]["reason"])
        self.assertLessEqual(transport._size(payload), transport.REQUEST_BUDGET_BYTES)
        full = {"hostname": "desktop", "pad": "x" * (transport.REQUEST_BUDGET_BYTES - 100)}
        self.assertFalse(transport.SecurityCycle(self.config(), self.report).attach(full))
        self.assertNotIn("windowsSecurity", full)

    def test_a_failing_reader_leaves_the_legacy_payload_alone(self):
        def boom(section):
            raise RuntimeError("x")
        payload = {"hostname": "desktop"}
        self.assertFalse(transport.SecurityCycle(self.config(), boom).attach(payload))
        self.assertEqual(payload, {"hostname": "desktop"})


if __name__ == "__main__":
    unittest.main()
