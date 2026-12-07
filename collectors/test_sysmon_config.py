"""The reviewed Sysmon configuration (deploy/sysmon/sysmon-config.xml) against the collector that reads its log and the
schema of a pinned Sysmon version.

FIXTURE CHECK, NOT AN INSTALL: this parses XML and text files only. Sysmon is not installed or run here. The schema
fixture (deploy/sysmon/sysmon-schema-4.90.events.txt) is TRANSCRIBED from Microsoft's documentation, not taken from
`sysmon -s` output; the owner's acceptance check in docs/SYSMON.md runs the same checker on real output.
"""
import re
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

import sysmon_schema_check as sc
from windows_security import USER_WRITABLE

CONFIG = sc.CONFIG
ON = {"NetworkConnect", "DriverLoad"}


def write(text: str, suffix: str, data: bytes | None = None) -> Path:
    f = tempfile.NamedTemporaryFile("wb", suffix=suffix, delete=False)
    f.write(data if data is not None else text.encode("utf-8"))
    f.close()
    return Path(f.name)


# Shaped like `Sysmon64.exe -s` output (banner, then the manifest). A HAND-WRITTEN FIXTURE, not real output.
SYSMON_S = """
System Monitor v15.15 - System activity monitor
By Mark Russinovich and Thomas Garnier

<manifest schemaversion="4.90" binaryversion="15.15">
  <configuration><options><option switch="i" name="Install" argument="optional" /></options></configuration>
  <events>
    <event name="SYSMONEVENT_CREATE_PROCESS" value="1" level="Informational" template="Process Create" rulename="ProcessCreate" ruledefault="include" version="5" />
    <event name="SYSMONEVENT_NETWORK_CONNECT" value="3" level="Informational" template="Network connection detected" rulename="NetworkConnect" version="5" />
    <event name="SYSMONEVENT_SERVICE_STATE_CHANGE" value="4" level="Informational" template="Sysmon service state changed" version="3" />
    <event name="SYSMONEVENT_DRIVER_LOAD" value="6" level="Informational" template="Driver loaded" rulename="DriverLoad" version="4" />
  </events>
</manifest>
"""


class SysmonConfig(unittest.TestCase):
    def setUp(self):
        self.root = ET.parse(CONFIG).getroot()

    def test_records_only_connections_and_drivers(self):
        for element in self.root.iter():
            if element.get("onmatch") is None:
                continue
            if element.tag in ON:
                self.assertTrue(element.tag == "DriverLoad" or len(element), element.tag)
            else:
                self.assertEqual((element.get("onmatch"), len(element)), ("include", 0), f"{element.tag} must record nothing")

    def test_process_creation_is_off_by_default(self):
        """Event 1 carries the full command line, which can hold a secret; it is off unless the owner opts in."""
        creates = list(self.root.iter("ProcessCreate"))
        self.assertEqual(len(creates), 1)
        self.assertEqual((creates[0].get("onmatch"), len(creates[0])), ("include", 0))

    def test_no_clipboard_capture_no_archive_no_dns_lookups(self):
        tags = {e.tag for e in self.root.iter()}
        self.assertNotIn("CaptureClipboard", tags)
        self.assertNotIn("ArchiveDirectory", tags)
        self.assertEqual(self.root.findtext("DnsLookup"), "false")

    def test_every_folder_it_records_is_one_the_collector_counts(self):
        """Whatever Sysmon records for event 3 must count as user-writable at the collector, or it would be lost."""
        conditions = [(c.get("condition"), c.text) for e in self.root.iter("NetworkConnect") for c in e]
        self.assertTrue(conditions)
        for condition, text in conditions:
            path = (text + "x.exe") if condition == "begin with" else "C:" + "\\".join(["", "Users", "someone"]) + text + "x.exe"
            self.assertRegex(path, re.compile(USER_WRITABLE), f"{condition} {text}")

    def test_the_opt_in_block_in_the_comment_uses_the_same_folders(self):
        text = CONFIG.read_text(encoding="utf-8")
        opt_in = re.search(r"<ProcessCreate onmatch=\"include\">(.*?)</ProcessCreate>", text, re.S)
        self.assertIsNotNone(opt_in, "the commented opt-in block is present")
        network = re.search(r"<NetworkConnect onmatch=\"include\">(.*?)</NetworkConnect>", text, re.S)
        squash = lambda s: re.sub(r"\s+", " ", s).strip()
        self.assertEqual(squash(opt_in.group(1)), squash(network.group(1)))


class SchemaCheck(unittest.TestCase):
    def test_the_config_passes_against_the_pinned_schema_fixture(self):
        schema = sc.read_schema(sc.FIXTURE)
        self.assertEqual(schema["schemaversion"], "4.90")
        self.assertEqual(schema["source"], "transcribed", "the fixture says how it was made")
        self.assertEqual(sc.check(schema), [])

    def test_every_config_tag_is_in_the_fixture(self):
        tags = {v for v in sc.read_schema(sc.FIXTURE)["events"].values() if v}
        used = {e.tag for g in ET.parse(CONFIG).getroot().find("EventFiltering") for e in g}
        self.assertLessEqual(used, tags)
        self.assertEqual(len(used), 22)

    def test_reads_sysmon_s_output_with_its_banner_in_utf8_and_utf16(self):
        for data in (SYSMON_S.encode("utf-8"), "﻿".encode("utf-16-le") + SYSMON_S.encode("utf-16-le")):
            schema = sc.read_schema(write("", ".xml", data))
            self.assertEqual((schema["schemaversion"], schema["binaryversion"], schema["source"]), ("4.90", "15.15", "sysmon -s"))
            self.assertEqual(schema["events"], {1: "ProcessCreate", 3: "NetworkConnect", 4: None, 6: "DriverLoad"})

    def test_an_unknown_tag_is_a_problem(self):
        # Against the four-event fixture above, every other tag in the config is unknown.
        problems = sc.check(sc.read_schema(write(SYSMON_S, ".xml")))
        self.assertIn("<FileCreate> is not an event tag in schema 4.90", problems)
        self.assertNotIn("<NetworkConnect> is not an event tag in schema 4.90", problems)

    def test_a_newer_config_schema_is_a_problem(self):
        old = SYSMON_S.replace('schemaversion="4.90"', 'schemaversion="4.83"')
        problems = sc.check(sc.read_schema(write(old, ".xml")))
        self.assertIn("the configuration declares schema 4.90, newer than this Sysmon's 4.83", problems)

    def test_process_creation_switched_on_is_a_problem(self):
        text = CONFIG.read_text(encoding="utf-8").replace('<ProcessCreate onmatch="include" />',
                                                          '<ProcessCreate onmatch="exclude" />')
        problems = sc.check(sc.read_schema(sc.FIXTURE), write(text, ".xml"))
        self.assertEqual(len(problems), 1)
        self.assertIn("<ProcessCreate> records events", problems[0])
        self.assertIn("opting in", problems[0])

    def test_the_fixture_round_trips(self):
        schema = sc.read_schema(write(SYSMON_S, ".xml"))
        out = write("", ".txt")
        self.assertEqual(sc.main([str(write(SYSMON_S, ".xml")), "--write-fixture", str(out)]), 0)
        again = sc.read_schema(out)
        self.assertEqual((again["events"], again["schemaversion"], again["source"]),
                         (schema["events"], "4.90", "sysmon -s"))

    def test_rubbish_is_refused(self):
        with self.assertRaises(sc.SchemaError):
            sc.read_schema(write("hello", ".txt"))
        with self.assertRaises(sc.SchemaError):
            sc.read_schema(write("<manifest schemaversion='4.90'><events/></manifest>", ".xml"))


if __name__ == "__main__":
    unittest.main()
