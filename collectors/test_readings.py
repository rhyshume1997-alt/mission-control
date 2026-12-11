import struct
import unittest

import readings as R

NOW = 1_800_000_000_000


def build(entries, poll=NOW // 1000, signature=b"HWiS"):
    """A fixture mapping in the documented SM2 layout. entries: (sensor name, type, label, unit, value)."""
    sensors = []
    for sensor, *_ in entries:
        if sensor not in sensors:
            sensors.append(sensor)
    so = R._HEADER.size
    ro = so + R._SENSOR.size * len(sensors)
    out = bytearray(R._HEADER.pack(struct.unpack("<I", signature)[0], 2, 1, poll, so, R._SENSOR.size, len(sensors), ro, R._READING.size, len(entries)))
    for i, name in enumerate(sensors):
        out += R._SENSOR.pack(i, 0, name.encode(), b"")
    for n, (sensor, kind, label, unit, value) in enumerate(entries):
        out += R._READING.pack(kind, sensors.index(sensor), n, label.encode(), b"", unit.encode(), value, value, value, value)
    return bytes(out)


ENTRIES = [
    ("CPU [#0]: AMD Ryzen 9 9950X3D", R.T_TEMP, "CPU (Tctl/Tdie)", "°C", 52.5),
    ("CPU [#0]: AMD Ryzen 9 9950X3D", R.T_TEMP, "CPU Die (average)", "°C", 48.0),
    ("CPU [#0]: AMD Ryzen 9 9950X3D", R.T_POWER, "CPU Package Power", "W", 61.2),
    ("CPU [#0]: AMD Ryzen 9 9950X3D", R.T_CLOCK, "Core Clocks (avg)", "MHz", 4350.0),
    ("GPU [#0]: NVIDIA GeForce RTX 5080", R.T_TEMP, "GPU Hot Spot Temperature", "°C", 55.0),
    ("ASUS ROG (NCT6798D)", R.T_TEMP, "Coolant Temperature", "°C", 31.0),
    ("ASUS ROG (NCT6798D)", R.T_FAN, "AIO Pump", "RPM", 2650.0),
    ("ASUS ROG (NCT6798D)", R.T_FAN, "Chassis1", "RPM", 900.0),
    ("S.M.A.R.T.: Samsung SSD 990 PRO 2TB (S73VNJ0W123456X)", R.T_TEMP, "Drive Temperature", "°C", 38.0),
]


class NvidiaReadings(unittest.TestCase):
    def test_real_shaped_row(self):
        # The shape nvidia-smi prints for this query on an RTX 5080 (driver 616): temperature.memory is not queried.
        g = R.parse_nvidia_readings("NVIDIA GeForce RTX 5080, 46, 2, 40.84, 3938, 16303, 1057, 15001, 0, 42\n", NOW)
        self.assertEqual(g["state"], "live")
        v = g["values"]
        self.assertEqual((v["gpu.temp"], v["gpu.util"], v["gpu.power"]), (46, 2, 40.84))
        self.assertEqual(v["gpu.vram_used"], 3938 * 1024 * 1024)
        self.assertEqual(v["gpu.vram_util"], round(3938 / 16303 * 100, 1))
        self.assertEqual((v["gpu.clock"], v["gpu.clock_mem"], v["gpu.fan"], v["gpu.tlimit"]), (1057, 15001, 0, 42))

    def test_hotspot_is_never_invented(self):
        g = R.parse_nvidia_readings("GPU, 46, 2, 40, 100, 200, 1, 2, 3, 4\n", NOW)
        self.assertIsNone(g["values"]["gpu.hotspot"])
        self.assertEqual(g["missing"]["gpu.hotspot"], "unsupported")

    def test_na_and_not_supported_are_missing_not_zero(self):
        g = R.parse_nvidia_readings("GPU, [N/A], [Not Supported], N/A, 100, 200, [N/A], [N/A], [N/A], [N/A]\n", NOW)
        self.assertIsNone(g["values"]["gpu.temp"])
        self.assertEqual(g["missing"]["gpu.temp"], "unavailable")
        self.assertEqual(g["missing"]["gpu.util"], "unsupported")
        self.assertIsNone(g["values"]["gpu.power"])
        self.assertEqual(g["state"], "live")

    def test_short_or_failed_output_is_unavailable_with_every_key_listed(self):
        for text in ("failed: command not found\n", "", "NVIDIA GeForce RTX 5080, 61, 14\n", "NVIDIA-SMI has failed because it couldn't communicate\n"):
            g = R.parse_nvidia_readings(text, NOW)
            self.assertEqual(g["state"], "unavailable", text)
            self.assertEqual(g["values"], {})
            self.assertIn("gpu.temp", g["missing"])

    def test_legacy_parser_still_reads_the_wider_row(self):
        from parsers import parse_nvidia_smi
        gpu = parse_nvidia_smi("NVIDIA GeForce RTX 5080, 46, 2, 40.84, 3938, 16303, 1057, 15001, 0, 42\n")
        self.assertEqual(gpu["tempC"], 46)
        self.assertEqual(gpu["vramTotalBytes"], 16303 * 1024 * 1024)


class HwinfoShm(unittest.TestCase):
    def test_parses_the_documented_layout(self):
        parsed = R.parse_hwinfo(build(ENTRIES))
        self.assertEqual(parsed["status"], "ok")
        self.assertEqual(len(parsed["readings"]), len(ENTRIES))
        self.assertEqual(parsed["readings"][0]["label"], "CPU (Tctl/Tdie)")

    def test_absent_mapping_says_not_enabled_and_lists_what_is_missing(self):
        g = R.hwinfo_group(lambda: ("absent", None), NOW, "win32")
        self.assertEqual(g["state"], "unavailable")
        self.assertEqual(g["reason"], "HWiNFO shared memory not enabled")
        self.assertEqual(g["values"], {})
        for key in ("cpu.temp", "cpu.power", "cpu.clock", "pump.rpm", "coolant.temp", "gpu.hotspot"):
            self.assertEqual(g["missing"][key], "unavailable")

    def test_other_failures_are_named_and_never_produce_values(self):
        for code, text in (("denied", "may not read"), ("error", "could not be read"), ("unstable", "changed while")):
            g = R.hwinfo_group(lambda c=code: (c, None), NOW, "win32")
            self.assertEqual(g["state"], "unavailable")
            self.assertIn(text, g["reason"])
            self.assertEqual(g["values"], {})

    def test_closed_and_garbled_mappings(self):
        self.assertEqual(R.hwinfo_group(lambda: ("ok", build(ENTRIES, signature=b"DEAD")), NOW, "win32")["state"], "unavailable")
        self.assertEqual(R.hwinfo_group(lambda: ("ok", b"\0" * 200), NOW, "win32")["state"], "unavailable")
        self.assertEqual(R.parse_hwinfo(b"short")["status"], "bad_layout")
        lying = bytearray(build(ENTRIES))
        struct.pack_into("<I", lying, 40, 4000)  # claims 4000 readings in a small buffer
        self.assertEqual(R.parse_hwinfo(bytes(lying))["status"], "bad_layout")

    def test_live_mapping_maps_to_the_right_sensors(self):
        g = R.hwinfo_group(lambda: ("ok", build(ENTRIES)), NOW, "win32")
        self.assertEqual(g["state"], "live")
        v = g["values"]
        self.assertEqual(v["cpu.temp"], 52.5)
        self.assertEqual(v["coolant.temp"], 31.0)
        self.assertNotEqual(v["cpu.temp"], v["coolant.temp"])
        self.assertEqual(v["pump.rpm"], 2650.0)
        self.assertEqual(v["cpu.power"], 61.2)
        self.assertEqual(v["cpu.clock"], 4350.0)
        self.assertEqual(v["gpu.hotspot"], 55.0)
        self.assertEqual(g["at"], NOW // 1000 * 1000, "the time is HWiNFO's poll time, not ours")

    def test_coolant_is_never_a_cpu_temperature(self):
        only_coolant = [("CPU [#0]: X", R.T_TEMP, "CPU Coolant Temperature", "°C", 30.0), ("ASUS", R.T_TEMP, "Water Temperature", "°C", 29.0)]
        g = R.hwinfo_group(lambda: ("ok", build(only_coolant)), NOW, "win32")
        self.assertNotIn("cpu.temp", g["values"])
        self.assertEqual(g["missing"]["cpu.temp"], "unsupported")

    def test_a_pump_is_never_invented(self):
        no_pump = [e for e in ENTRIES if "Pump" not in e[2]]
        g = R.hwinfo_group(lambda: ("ok", build(no_pump)), NOW, "win32")
        self.assertNotIn("pump.rpm", g["values"])
        self.assertEqual(g["missing"]["pump.rpm"], "unsupported")
        # And a plain chassis fan is never promoted to a pump.
        self.assertIn("fan.chassis1", g["values"])

    def test_drive_serials_never_leave(self):
        g = R.hwinfo_group(lambda: ("ok", build(ENTRIES)), NOW, "win32")
        self.assertEqual(g["labels"]["drive.temp.d0"], "Samsung SSD 990 PRO 2TB")
        self.assertNotIn("S73VNJ0W123456X", repr(g))

    def test_poll_time_in_the_future_is_capped(self):
        g = R.hwinfo_group(lambda: ("ok", build(ENTRIES, poll=NOW // 1000 + 9999)), NOW, "win32")
        self.assertEqual(g["at"], NOW)

    def test_not_windows_is_unsupported(self):
        g = R.hwinfo_group(lambda: self.fail("must not open anything"), NOW, "linux")
        self.assertEqual(g["state"], "unsupported")

    def test_real_opener_only_reads(self):
        import sys
        if sys.platform != "win32":
            self.skipTest("Windows only")
        status, _ = R.open_hwinfo_windows()
        self.assertIn(status, ("absent", "denied", "error", "unstable", "ok"))


class ProcessChecks(unittest.TestCase):
    def test_resolve_yes_no_and_game_needs_the_owners_list(self):
        g = R.process_group({"resolve.exe", "chrome.exe"}, (), NOW)
        self.assertEqual(g["values"]["app.resolve"], 1)
        self.assertIsNone(g["values"]["app.game"], "no list configured: unknown, not 'no'")
        self.assertEqual(g["missing"]["app.game"], "unavailable")
        g = R.process_group({"chrome.exe", "eldenring.exe"}, ("eldenring.exe",), NOW)
        self.assertEqual((g["values"]["app.resolve"], g["values"]["app.game"]), (0, 1))

    def test_unreadable_process_list_is_unavailable(self):
        g = R.process_group(None, ("a.exe",), NOW)
        self.assertEqual(g["state"], "unavailable")
        self.assertEqual(g["values"], {})

    def test_game_list_is_validated(self):
        self.assertEqual(R.parse_game_names("Foo.exe, bar.exe, ../evil, nope"), ("bar.exe", "foo.exe"))
        self.assertEqual(R.parse_game_names(None), ())

    def test_real_snapshot_finds_this_python(self):
        import sys
        if sys.platform != "win32":
            self.skipTest("Windows only")
        names = R.process_names_windows()
        self.assertTrue(names and any(n.startswith("python") for n in names))


class WindowsCollectorIntegration(unittest.TestCase):
    def setUp(self):
        import windows_collector
        self.w = windows_collector
        self.w._NVIDIA_LAST.update(mono=None, wall_ms=None, text=None)

    def test_nvidia_smi_is_not_called_in_a_tight_loop(self):
        from unittest.mock import MagicMock, patch
        done = MagicMock(returncode=0, stdout="GPU, 40, 5, 30, 100, 200, 1000, 2000, 0, 40\n", stderr="")
        with patch.object(self.w.subprocess, "run", return_value=done) as run:
            first = self.w._nvidia()
            wall = self.w._NVIDIA_LAST["wall_ms"]
            second = self.w._nvidia()
            third = self.w._nvidia()
        self.assertEqual(run.call_count, 1)
        self.assertEqual((first, second, third), (done.stdout,) * 3)
        self.assertEqual(self.w._NVIDIA_LAST["wall_ms"], wall, "a reused answer keeps its original measurement time")

    def test_the_query_is_read_only_and_fixed(self):
        from unittest.mock import MagicMock, patch
        done = MagicMock(returncode=0, stdout="x", stderr="")
        with patch.object(self.w.subprocess, "run", return_value=done) as run:
            self.w._nvidia()
        argv = run.call_args[0][0]
        self.assertTrue(argv[0].lower().endswith("nvidia-smi.exe"))
        self.assertEqual(argv[1], "--query-gpu=" + R.NVIDIA_QUERY)
        self.assertEqual(len(argv), 3)

    def test_process_list_off_windows_is_unavailable_not_dropped(self):
        from unittest.mock import patch
        with patch.object(R.sys, "platform", "linux"):
            self.assertIsNone(R.process_names_windows())
        group = R.process_group(None, (), 1)
        self.assertEqual((group["source"], group["state"]), ("windows_processes", "unavailable"))

    def test_readings_block_never_raises_and_has_both_sources(self):
        from unittest.mock import patch
        with patch.object(R, "open_hwinfo_windows", return_value=("absent", None)):
            groups = self.w._collect_readings("GPU, 40, 5, 30, 100, 200, 1000, 2000, 0, 40\n")
        self.assertEqual([g["source"] for g in groups], ["nvidia_smi", "windows_processes", "hwinfo"])
        # The collector runs on Windows; on another platform (Linux CI) HWiNFO is honestly reported as Windows-only.
        expected = "HWiNFO shared memory not enabled" if R.sys.platform == "win32" else "HWiNFO is a Windows program"
        self.assertEqual(groups[2]["reason"], expected)
        with patch.object(R, "open_hwinfo_windows", side_effect=OSError("boom")):
            sources = [g["source"] for g in self.w._collect_readings(None)]
        # On Windows the failing HWiNFO reader drops only its own group; elsewhere the reader is never opened.
        self.assertEqual(sources, ["nvidia_smi", "windows_processes"] + ([] if R.sys.platform == "win32" else ["hwinfo"]))


if __name__ == "__main__":
    unittest.main()
