import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from parsers import counter_rate, identity_token, local_salt, parse_nvidia_hardware, hardware_envelope
from transport import Deadline
import windows_collector as windows
import ubuntu_collector as ubuntu

SALT = b"s" * 32
GPU = "{index}, GPU-{uuid}, RTX {name}, 560.1, {temp}, 55, 200, 12000, 16384, 2300, 1000, Not Active, Active"


def gpu_line(index, uuid, name="5080", temp="N/A"):
    return GPU.format(index=index, uuid=uuid, name=name, temp=temp)


class FakeClock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


class HardwareParserTests(unittest.TestCase):
    def test_gpu_fields_are_independent_and_multiple_devices_keep_identity(self):
        identities = {}
        rows = parse_nvidia_hardware(
            gpu_line(0, "aaaaaaaa-1111-2222", temp="N/A") + "\n"
            "1, GPU-bbbbbbbb-3333-4444, RTX 5070, 560.1, 60, 15, [Not Supported], 100, 8192, 1700, N/A, N/A, N/A\n"
            "invalid output", SALT, identities)
        resources = sorted({row["resource"] for row in rows})
        self.assertEqual(len(resources), 2)
        self.assertTrue(all(name.startswith("gpu-") and len(name) == 20 for name in resources))
        self.assertEqual(set(identities.values()), {"hardware"})
        model = lambda name: next(row["resource"] for row in rows if row["metric"] == "gpuModel" and row["value"] == name)
        first = {(row["resource"], row["metric"]): row for row in rows if row["resource"] == model("RTX 5080")}
        second = {(row["resource"], row["metric"]): row for row in rows if row["resource"] == model("RTX 5070")}
        by_metric = lambda group, metric: next(row for (_, name), row in group.items() if name == metric)
        self.assertEqual(by_metric(first, "gpuTemp")["state"], "unsupported")
        self.assertEqual(by_metric(first, "vramUsed")["value"], 12000 * 1024**2)
        self.assertEqual(by_metric(first, "gpuPowerLimit")["value"], 1)
        self.assertIsNone(by_metric(second, "gpuPower")["value"])
        self.assertEqual(by_metric(second, "gpuTemp")["value"], 60)
        self.assertIsNone(by_metric(first, "gpuShared")["value"])
        self.assertNotIn("aaaaaaaa", json.dumps(rows))

    def test_gpu_identity_follows_the_card_not_the_index_and_replacement_changes_it(self):
        def ids(text):
            found = {}
            parse_nvidia_hardware(text, SALT, found)
            return found
        original = ids(gpu_line(0, "aaaaaaaa-1111"))
        moved = ids(gpu_line(1, "aaaaaaaa-1111"))
        replaced = ids(gpu_line(0, "cccccccc-9999"))
        self.assertEqual(original, moved, "same card after an index remap keeps its resource id")
        self.assertNotEqual(set(original), set(replaced), "a different card in the same slot gets a new id")
        other_install = {}
        parse_nvidia_hardware(gpu_line(0, "aaaaaaaa-1111"), b"t" * 32, other_install)
        self.assertNotEqual(set(original), set(other_install), "ids cannot be recomputed without the private salt")

    def test_gpu_without_uuid_or_salt_is_labelled_slot_based(self):
        found = {}
        parse_nvidia_hardware(gpu_line(0, "x").replace("GPU-x", "N/A"), SALT, found)
        self.assertEqual(list(found.values()), ["slot"])
        found = {}
        rows = parse_nvidia_hardware(gpu_line(2, "aaaaaaaa-1"), None, found)
        self.assertEqual(found, {"gpu-2": "slot"})
        self.assertTrue(all(row["resource"] == "gpu-2" for row in rows))

    def test_more_than_four_gpus_are_truncated_and_reported(self):
        notes = set()
        text = "\n".join(gpu_line(i, f"{i:08x}-1") for i in range(6))
        rows = parse_nvidia_hardware(text, SALT, {}, notes)
        self.assertEqual(len({row["resource"] for row in rows}), 4)
        self.assertEqual(notes, {"gpus"})

    def test_local_salt_is_private_stable_and_never_in_reports(self):
        with TemporaryDirectory() as directory:
            salt = local_salt(directory)
            self.assertEqual(len(salt), 32)
            self.assertEqual(local_salt(directory), salt)
            path = Path(directory) / "hardware-identity.key"
            if os.name != "nt":
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            (path).write_bytes(b"short")
            self.assertIsNone(local_salt(directory), "a truncated salt is not trusted")
        self.assertEqual(identity_token(SALT, "drive", "SER"), identity_token(SALT, "drive", "SER"))
        self.assertNotEqual(identity_token(SALT, "drive", "SER"), identity_token(SALT, "volume", "SER"))


def native(drop=(), **changes):
    base = {"boot": "100", "cpu": [{"Name": "_Total", "PercentProcessorTime": 97}],
            "video": ["NVIDIA"], "ramTotal": 8192, "ramAvailable": 64,
            "volumes": [{"DeviceID": "C:", "DriveType": 3, "Size": 1000, "FreeSpace": 900,
                         "VolumeSerialNumber": "VOLSER-C", "FileSystem": "NTFS"}],
            "io": [{"Name": "0 C:", "DiskReadBytesPersec": 10, "DiskWriteBytesPersec": 20}],
            "dfp": [{"Index": 0, "Size": 1200, "PNPDeviceID": "SCSI\\PRIVATE\\ONE"}],
            "drives": [{"Index": 0, "Size": 1200, "InterfaceType": "SCSI", "SerialNumber": "SER-AAA",
                        "Model": "Fixture SSD", "PNPDeviceID": "SCSI\\PRIVATE\\ONE"}]}
    base.update(changes)
    for key in drop:  # PowerShell omits an inventory key entirely when no inventory is due.
        base.pop(key, None)
    return base


class WindowsHardwareTests(unittest.TestCase):
    def collect(self, fixtures, deadline=None, nvidia=None):
        """Run one cycle against fixtures. `fixtures` is the native JSON and/or an inventory refresh."""
        calls = []

        def read(argv, timeout):
            calls.append((str(argv[0]), timeout))
            if "powershell" in str(argv[0]).lower():
                script = argv[-1]
                if "Win32_OperatingSystem" in script:
                    value = fixtures["main"]
                else:
                    value = fixtures.get("inventory")
                if value == "timeout":
                    return None, "timeout"
                return (None, "unavailable") if value is None else (json.dumps(value), "measured")
            if nvidia is not None:
                return nvidia(argv, timeout)
            return None, "unavailable"

        with patch.object(windows, "windows_read", side_effect=read), patch.object(windows, "_salt", return_value=SALT):
            return windows.collect_hardware(deadline), calls

    def setUp(self):
        self.enterContext(patch.object(windows, "_inventory", {"at": float("-inf"), "boot": None, "fp": None}))
        self.enterContext(patch.object(windows, "_native", {"seconds": 0.0}))

    def by(self, report, metric):
        return [row for row in report["readings"] if row["metric"] == metric]

    def test_inventory_missing_driver_restart_and_no_raw_identifiers(self):
        first, _ = self.collect({"main": native()})
        second, _ = self.collect({"main": native(boot="200")})
        self.assertNotEqual(first["boot"], second["boot"])
        text = json.dumps([first, second])
        for private in ("SER-AAA", "VOLSER-C", "PRIVATE", "Fixture SSD", "C:"):
            self.assertNotIn(private, text)
        self.assertTrue(any(row["metric"] == "gpuUtil" and row["state"] == "unavailable" for row in second["readings"]))
        self.assertTrue(all(row["value"] is None for row in self.by(second, "diskHealth")))
        self.assertEqual(len(self.by(second, "diskTotal")), 2)
        self.assertEqual(second["run"], first["run"])
        self.assertEqual({item["basis"] for item in second["identities"]}, {"hardware"})

    def test_replacement_drive_with_reused_index_gets_a_new_private_identity(self):
        first, _ = self.collect({"main": native()})
        swapped = {"Index": 0, "Size": 1200, "InterfaceType": "SCSI", "SerialNumber": "SER-BBB",
                   "Model": "Fixture SSD", "PNPDeviceID": "SCSI\\PRIVATE\\TWO"}
        # Same index and capacity. The per-cycle fingerprint differs, forcing an immediate inventory.
        second, calls = self.collect({
            "main": native(drop=("drives",), dfp=[{"Index": 0, "Size": 1200, "PNPDeviceID": "SCSI\\PRIVATE\\TWO"}]),
            "inventory": {"drives": [swapped]}})
        self.assertEqual(sum("powershell" in name.lower() for name, _ in calls), 2, "inventory refreshed in-cycle")
        drives = lambda report: {row["resource"] for row in report["readings"] if row["resource"].startswith("drive-")}
        self.assertTrue(drives(first) and drives(second))
        self.assertFalse(drives(first) & drives(second))
        reads = [row["value"] for row in self.by(second, "diskRead")]
        self.assertEqual(reads, [10], "counters follow the new disk's own id")

    def test_unverifiable_drive_mapping_is_withheld_not_guessed(self):
        self.collect({"main": native()})
        report, _ = self.collect({
            "main": native(drop=("drives",), dfp=[{"Index": 0, "Size": 1200, "PNPDeviceID": "SCSI\\PRIVATE\\TWO"}]),
            "inventory": None})
        self.assertEqual([row for row in report["readings"] if row["resource"].startswith("drive-")], [])
        self.assertIn({"probe": "storage", "reason": "cached"}, report["collection"]["skipped"])
        self.assertTrue(self.by(report, "diskFree"), "volumes are still reported")

    def test_drive_letter_remapping_does_not_combine_volumes(self):
        def volume(letter, serial):
            return [{"DeviceID": letter, "DriveType": 3, "Size": 500, "FreeSpace": 100,
                     "VolumeSerialNumber": serial, "FileSystem": "NTFS"}]
        resources = lambda report: sorted({row["resource"] for row in self.by(report, "diskFree")})
        one, _ = self.collect({"main": native(volumes=volume("D:", "SER-1"))})
        moved, _ = self.collect({"main": native(volumes=volume("E:", "SER-1"))})
        reused, _ = self.collect({"main": native(volumes=volume("D:", "SER-2"))})
        self.assertEqual(resources(one), resources(moved), "the same volume keeps its id under a new letter")
        self.assertNotEqual(resources(one), resources(reused), "a different volume reusing a letter is a new resource")

    def test_cloned_volume_serials_do_not_collide(self):
        twin = [{"DeviceID": letter, "DriveType": 3, "Size": 500, "FreeSpace": 100,
                 "VolumeSerialNumber": "SAME", "FileSystem": "NTFS"} for letter in ("D:", "E:")]
        report, _ = self.collect({"main": native(volumes=twin)})
        self.assertEqual(len({row["resource"] for row in self.by(report, "diskFree")}), 2)

    def test_native_timeout_leaves_values_unavailable_never_zero_and_is_reported(self):
        report, calls = self.collect({"main": "timeout"})
        self.assertEqual({row["state"] for row in self.by(report, "ramAvailable")}, {"unavailable"})
        self.assertTrue(all(row["value"] is None for row in report["readings"] if row["state"] != "measured"))
        self.assertTrue({"cpu", "memory", "storage"} <= set(report["collection"]["timeouts"]))
        self.assertEqual(report["collection"]["deadlineMs"], 8000)

    def test_deadline_prevents_optional_probes_from_starting(self):
        clock = FakeClock()
        deadline = Deadline(8.0, clock)

        def nvidia(argv, timeout):
            self.fail("nvidia-smi must not start with no time remaining")

        def advance(argv, timeout):
            clock.now = 7.9  # The grouped native query consumed almost the whole budget.
            return json.dumps(native()), "measured"

        with patch.object(windows, "windows_read", side_effect=lambda argv, timeout: (advance(argv, timeout) if "powershell" in str(argv[0]).lower() else nvidia(argv, timeout))), \
                patch.object(windows, "_salt", return_value=SALT):
            report = windows.collect_hardware(deadline)
        self.assertIn({"probe": "gpu", "reason": "deadline"}, report["collection"]["skipped"])
        self.assertTrue(any(row["metric"] == "gpuUtil" and row["state"] == "unavailable" for row in report["readings"]))

    def test_each_probe_receives_only_the_remaining_slice(self):
        clock = FakeClock()
        deadline = Deadline(8.0, clock)
        timeouts = []

        def read(argv, timeout):
            timeouts.append(timeout)
            clock.now += timeout  # Every probe uses its full allowance.
            return (None, "timeout")

        with patch.object(windows, "windows_read", side_effect=read), patch.object(windows, "_salt", return_value=SALT):
            windows._inventory.update(video=["NVIDIA"])
            report = windows.collect_hardware(deadline)
        self.assertLessEqual(sum(timeouts), 8.0 + 1e-9)
        self.assertEqual(timeouts[0], 4)
        self.assertEqual(timeouts[1], 3)
        self.assertIn("gpu", report["collection"]["timeouts"])
        self.assertLessEqual(report["collection"]["elapsedMs"], 8000)

    def test_truncation_is_reported_for_cores_volumes_and_readings(self):
        cores = [{"Name": "_Total", "PercentProcessorTime": 50}] + [{"Name": str(i), "PercentProcessorTime": 1} for i in range(65)]
        report, _ = self.collect({"main": native(cpu=cores)})
        self.assertIn("cores", report["collection"]["truncated"])
        many = [{"DeviceID": chr(68 + i % 20) + ":", "DriveType": 3, "Size": 5, "FreeSpace": 1,
                 "VolumeSerialNumber": f"S{i}", "FileSystem": "NTFS"} for i in range(17)]
        report, _ = self.collect({"main": native(volumes=many)})
        self.assertIn("volumes", report["collection"]["truncated"])

    def test_windows_commit_percentage_is_never_physical_utilisation(self):
        report, _ = self.collect({"main": native(mem={"PercentCommittedBytesInUse": 83, "PagesInputPersec": 3, "PagesOutputPersec": 4})})
        pressure = self.by(report, "memoryPressure")[0]
        self.assertEqual((pressure["value"], pressure["source"]), (83, "windows_counters"))
        self.assertEqual(self.by(report, "ramUsed")[0]["value"], (8192 - 64) * 1024)
        self.assertEqual(self.by(report, "paging")[0]["value"], 7)

    def test_workload_probe_is_dropped_after_a_slow_cycle(self):
        with patch.dict(os.environ, {"MC_HARDWARE_WORKLOADS": '{"fixture-model":"ai"}'}):
            windows._native["seconds"] = 3.5
            report, _ = self.collect({"main": native()})
        self.assertIn({"probe": "workload", "reason": "deadline"}, report["collection"]["skipped"])

    def test_workload_mapping_is_local_and_only_reports_observed_coarse_categories(self):
        mapping = windows.workload_mapping('{"fixture-game":"game","fixture-model":"ai","C:\\\\private":"game"}')
        self.assertEqual(mapping, {"fixture-game": "game", "fixture-model": "ai"})
        engines = [{"Name": "pid_11_luid_fixture", "UtilizationPercentage": 10},
                   {"Name": "pid_12_luid_fixture", "UtilizationPercentage": 81}]
        processes = [{"Id": 11, "ProcessName": "fixture-game"}, {"Id": 12, "ProcessName": "fixture-model"}]
        self.assertEqual(windows.workload_classification(engines, processes, mapping), "ai and game")
        self.assertIsNone(windows.workload_classification(engines, processes, {}))
        self.assertEqual(windows.workload_classification(engines[:1], processes, mapping), "game")


class UbuntuHardwareTests(unittest.TestCase):
    def test_disk_reset_and_replacement_are_unavailable(self):
        start = "8 0 sda 1 0 50 0 1 0 190 0 0 0 0"
        end = "8 0 sda 1 0 10 0 1 0 198 0 0 0 0\n8 16 sdb 1 0 10 0 1 0 19 0 0 0 0"
        with patch.object(ubuntu, "_read", return_value=None):
            report = ubuntu.hardware_readings(None, None, {}, [], None, None, start, end, None, None, 2)
        self.assertEqual([row["value"] for row in report if row["metric"] == "diskRead"], [None, None])
        self.assertEqual([row["value"] for row in report if row["metric"] == "diskWrite"], [2048, None])
        self.assertIsNone(counter_rate(30, 10, 1))
        self.assertEqual(counter_rate(30, 50, 2), 10)

    def sysfs(self, serial):
        files = {"/sys/block/sda/device/serial": serial, "/sys/block/sda/device/model": "Fixture SSD",
                 "/sys/block/sda/size": "1000"}
        return lambda path: files.get(path)

    def drive_rows(self, serial, salt=SALT, ident=None):
        text = "8 0 sda 1 0 10 0 1 0 19 0 0 0 0"
        with patch.object(ubuntu, "_read", side_effect=self.sysfs(serial)):
            return ubuntu.hardware_readings(None, None, {}, [], None, None, text, text, None, None, 1,
                                            salt=salt, identities=ident)

    def test_replaced_disk_with_the_same_device_name_is_a_new_resource_and_serials_stay_local(self):
        one, two = {}, {}
        first = self.drive_rows("SER-LINUX-1", ident=one)
        second = self.drive_rows("SER-LINUX-2", ident=two)
        names = lambda rows: {row["resource"] for row in rows if row["resource"].startswith("drive-")}
        self.assertEqual(len(names(first)), 1)
        self.assertFalse(names(first) & names(second))
        self.assertEqual(list(one.values()), ["hardware"])
        self.assertNotIn("SER-LINUX", json.dumps([first, second]))
        self.assertEqual(names(first), names(self.drive_rows("SER-LINUX-1")), "stable across cycles")

    def test_disk_without_serial_or_salt_is_labelled_slot_based(self):
        ident = {}
        self.drive_rows("", ident=ident)
        self.assertEqual(list(ident.values()), ["slot"])
        ident = {}
        rows = self.drive_rows("", salt=None, ident=ident)
        self.assertEqual(list(ident.values()), ["slot"])
        self.assertTrue(any(row["resource"].startswith("drive-") for row in rows))

    def test_volume_identity_survives_remount_but_not_filesystem_replacement(self):
        def rows(mount, uuid_map, fs="/dev/sda2"):
            storage = [{"filesystem": fs, "mount": mount, "usedBytes": 10, "totalBytes": 100}]
            with patch.object(ubuntu, "_read", return_value=None), patch.object(ubuntu, "filesystem_uuids", return_value=uuid_map), \
                    patch.object(ubuntu.os.path, "realpath", side_effect=lambda value: value):
                return {row["resource"] for row in ubuntu.hardware_readings(None, None, {}, storage, None, None, None, None, None, None, 1, salt=SALT)
                        if row["resource"].startswith("volume-")}
        original = rows("/data", {"/dev/sda2": "uuid-one"})
        self.assertEqual(original, rows("/mnt/elsewhere", {"/dev/sda2": "uuid-one"}), "remount keeps the volume")
        self.assertNotEqual(original, rows("/data", {"/dev/sda2": "uuid-two"}), "new filesystem at the same path is new")

    def test_hardware_df_is_local_only_and_never_opens_docker(self):
        commands = []

        def bounded(argv, timeout):
            commands.append(list(argv))
            return "Filesystem 1-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 100 900 10% /\n", "measured"

        with patch.object(ubuntu, "_read", return_value=None), patch.object(ubuntu, "_bounded", side_effect=bounded), \
                patch.object(ubuntu, "_temperatures", return_value=(None, [])), patch.object(ubuntu, "_salt", return_value=SALT), \
                patch.object(ubuntu, "filesystem_uuids", return_value={}), patch.object(ubuntu.time, "sleep"):
            report = ubuntu.collect_hardware(Deadline(8.0))
        self.assertEqual(len(commands), 1)
        self.assertIn("-l", commands[0])
        for pseudo in ("tmpfs", "squashfs", "overlay"):
            self.assertIn(pseudo, commands[0])
        self.assertFalse(any("docker" in " ".join(command) for command in commands))
        self.assertEqual(report["collection"]["deadlineMs"], 8000)

    def test_df_timeout_is_reported_and_other_probes_continue(self):
        with patch.object(ubuntu, "_read", return_value=None), patch.object(ubuntu, "_bounded", return_value=(None, "timeout")), \
                patch.object(ubuntu, "_temperatures", return_value=(None, [])), patch.object(ubuntu, "_salt", return_value=SALT), \
                patch.object(ubuntu.time, "sleep"):
            report = ubuntu.collect_hardware(Deadline(8.0))
        self.assertIn("storage", report["collection"]["timeouts"])
        self.assertTrue(any(row["metric"] == "uptime" for row in report["readings"]))

    def test_expired_deadline_skips_optional_reads_and_reports_them(self):
        clock = FakeClock()
        deadline = Deadline(8.0, clock)
        clock.now = 9.0
        with patch.object(ubuntu, "_read", return_value=None), patch.object(ubuntu, "_salt", return_value=SALT), \
                patch.object(ubuntu, "_bounded", side_effect=AssertionError("df must not run after the deadline")), \
                patch.object(ubuntu.time, "sleep") as sleep:
            report = ubuntu.collect_hardware(deadline)
        sleep.assert_not_called()
        reasons = {(item["probe"], item["reason"]) for item in report["collection"]["skipped"]}
        self.assertIn(("storage", "deadline"), reasons)
        self.assertIn(("sensors", "deadline"), reasons)
        self.assertTrue(all(row["value"] is None for row in report["readings"] if row["metric"] in ("cpuUtil", "paging")))

    def test_pressure_labels_stall_time_and_is_not_utilisation(self):
        files = {"/proc/pressure/memory": "some avg10=12.50 avg60=1.00 avg300=0.50 total=1\nfull avg10=0.00 avg60=0 avg300=0 total=0\n"}
        with patch.object(ubuntu, "_read", side_effect=lambda path: files.get(path)):
            rows = ubuntu.hardware_readings(None, None, {"totalBytes": 8, "usedBytes": 2}, [], None, None, None, None, None, None, 1, salt=SALT)
        pressure = next(row for row in rows if row["metric"] == "memoryPressure")
        self.assertEqual((pressure["value"], pressure["source"]), (12.5, "procfs"))
        self.assertEqual(next(row for row in rows if row["metric"] == "ramUsed")["value"], 2)

    def test_legacy_collection_is_unchanged_and_still_reports_docker(self):
        stat = iter(["cpu 100 0 30 870 0", "cpu 150 0 50 900 0"])

        def read(path):
            if path == "/proc/stat":
                return next(stat)
            return {"/proc/meminfo": "MemTotal: 8000 kB\nMemAvailable: 2000 kB\n", "/proc/uptime": "9 9"}.get(path)

        def command(argv):
            if argv[0] == "docker":
                return '{"Names":"web","Status":"Up","Health":"healthy"}'
            return "Filesystem 1-blocks Used Available Capacity Mounted on\n/dev/sda 1000 100 900 10% /\n"

        with patch.object(ubuntu, "_read", side_effect=read), patch.object(ubuntu, "_run", side_effect=command), \
                patch.object(ubuntu, "_temperatures", return_value=(None, [])), patch.object(ubuntu.time, "sleep"):
            sample = ubuntu.collect()
        self.assertEqual(sample["docker"], [{"name": "web", "status": "Up", "health": "healthy"}])
        self.assertNotIn("hardware", sample)


class EnvelopeTests(unittest.TestCase):
    def test_envelope_reports_honest_duration_and_truncation(self):
        rows = [{"metric": "cpuUtil", "resource": "cpu", "source": "procfs", "state": "measured", "value": 1}] * 200
        report = hardware_envelope(rows, "boot", 12.5, {"deadlineMs": 8000, "elapsedMs": 12500, "skipped": [],
                                                       "timeouts": [], "truncated": []}, "a" * 16, {"gpu-1": "slot"})
        self.assertLess(len(report["readings"]), 180, "the byte cap trims before the row cap")
        self.assertLessEqual(len(json.dumps(report, separators=(",", ":")).encode()), 15500)
        self.assertEqual(report["windowMs"], 8000)
        self.assertEqual(report["collection"]["elapsedMs"], 12500, "elapsed time is never clamped")
        self.assertIn("readings", report["collection"]["truncated"])
        self.assertEqual(report["identities"], [])  # An identity is reported only with a surviving reading.


if __name__ == "__main__":
    unittest.main()
