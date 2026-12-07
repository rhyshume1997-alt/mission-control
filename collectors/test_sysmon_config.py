"""The reviewed Sysmon configuration (deploy/sysmon/sysmon-config.xml) against the collector that reads its log.

FIXTURE CHECK, NOT AN INSTALL: this parses the XML file only. Sysmon is not installed or run here.
"""
import re
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from windows_security import USER_WRITABLE

CONFIG = Path(__file__).resolve().parent.parent / "deploy" / "sysmon" / "sysmon-config.xml"
ON = {"ProcessCreate", "NetworkConnect", "DriverLoad"}


class SysmonConfig(unittest.TestCase):
    def setUp(self):
        self.root = ET.parse(CONFIG).getroot()

    def test_records_only_process_starts_connections_and_drivers(self):
        for element in self.root.iter():
            if element.get("onmatch") is None:
                continue
            if element.tag in ON:
                self.assertTrue(element.tag == "DriverLoad" or len(element), element.tag)
            else:
                self.assertEqual((element.get("onmatch"), len(element)), ("include", 0), f"{element.tag} must record nothing")

    def test_no_clipboard_capture_no_archive_no_dns_lookups(self):
        tags = {e.tag for e in self.root.iter()}
        self.assertNotIn("CaptureClipboard", tags)
        self.assertNotIn("ArchiveDirectory", tags)
        self.assertEqual(self.root.findtext("DnsLookup"), "false")

    def test_every_folder_it_records_is_one_the_collector_counts(self):
        """Whatever Sysmon records for events 1 and 3 must count as user-writable at the collector, or it would be lost."""
        conditions = [(c.get("condition"), c.text) for tag in ("ProcessCreate", "NetworkConnect") for e in self.root.iter(tag) for c in e]
        self.assertTrue(conditions)
        for condition, text in conditions:
            path = (text + "x.exe") if condition == "begin with" else "C:" + "\\".join(["", "Users", "someone"]) + text + "x.exe"
            self.assertRegex(path, re.compile(USER_WRITABLE), f"{condition} {text}")


if __name__ == "__main__":
    unittest.main()
