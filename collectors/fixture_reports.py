"""Print deterministic hardware envelopes built by the real collectors from fixture sensors.

Used by the host contract test so the Python producer and the strict TypeScript schema cannot drift.
Reads no real hardware and makes no network call.
"""
import json
from unittest.mock import patch

import ubuntu_collector as ubuntu
import windows_collector as windows
from transport import Deadline

SALT = b"f" * 32


def windows_reports():
    native = {"boot": "100", "cpu": [{"Name": "_Total", "PercentProcessorTime": 97}] + [{"Name": str(i), "PercentProcessorTime": 90} for i in range(12)],
              "video": ["NVIDIA"], "ramTotal": 8192, "ramAvailable": 64, "clock": 3400,
              "mem": {"PercentCommittedBytesInUse": 70, "PagesInputPersec": 1, "PagesOutputPersec": 2},
              "volumes": [{"DeviceID": "C:", "DriveType": 3, "Size": 1000, "FreeSpace": 900, "VolumeSerialNumber": "V1", "FileSystem": "NTFS"}],
              "io": [{"Name": "0 C:", "DiskReadBytesPersec": 10, "DiskWriteBytesPersec": 20}],
              "dfp": [{"Index": 0, "Size": 1200, "PNPDeviceID": "P"}],
              "drives": [{"Index": 0, "Size": 1200, "InterfaceType": "SCSI", "SerialNumber": "S", "Model": "M", "PNPDeviceID": "P"}]}
    gpu = "0, GPU-aaaaaaaa-1111, RTX 5080, 560.1, 55, 76, 200, 9000, 16384, 2300, 1000, Not Active, Active"

    def read(argv, timeout):
        if "powershell" in str(argv[0]).lower():
            return json.dumps(native), "measured"
        return gpu, "measured"

    out = []
    with patch.object(windows, "windows_read", side_effect=read), patch.object(windows, "_salt", return_value=SALT), \
            patch.object(windows, "_inventory", {"at": float("-inf"), "boot": None, "fp": None}), patch.object(windows, "_native", {"seconds": 0.0}):
        out.append(windows.collect_hardware(Deadline(8.0)))
    with patch.object(windows, "windows_read", return_value=(None, "timeout")), patch.object(windows, "_salt", return_value=SALT), \
            patch.object(windows, "_inventory", {"at": float("-inf"), "boot": None, "fp": None, "video": ["NVIDIA"]}), patch.object(windows, "_native", {"seconds": 0.0}):
        out.append(windows.collect_hardware(Deadline(8.0)))
    return out


def ubuntu_reports():
    stat = ["cpu 100 0 30 870 0\ncpu0 50 0 15 435 0\ncpu1 50 0 15 435 0", "cpu 150 0 50 900 0\ncpu0 80 0 25 450 0\ncpu1 70 0 25 450 0"]
    index = iter(range(100))
    files = {"/proc/meminfo": "MemTotal: 8000 kB\nMemAvailable: 2000 kB\n", "/proc/uptime": "123.5 1",
             "/proc/pressure/memory": "some avg10=1.5 avg60=1 avg300=1 total=1\n",
             "/proc/sys/kernel/random/boot_id": "11111111-2222-3333-4444-555555555555",
             "/proc/diskstats": "259 0 nvme0n1 1 0 10 0 1 0 19 0 0 0 0",
             "/sys/block/nvme0n1/device/serial": "SECRET-SERIAL", "/sys/block/nvme0n1/size": "500000"}

    def read(path):
        if path == "/proc/stat":
            return stat[min(next(index) % 2, 1)]
        return files.get(path)

    df = "Filesystem 1-blocks Used Available Capacity Mounted on\n/dev/nvme0n1p2 1000 100 900 10% /\n"
    with patch.object(ubuntu, "_read", side_effect=read), patch.object(ubuntu, "_bounded", return_value=(df, "measured")), \
            patch.object(ubuntu, "_temperatures", return_value=([{"label": "cpu", "celsius": 51}], [])), \
            patch.object(ubuntu, "_salt", return_value=SALT), patch.object(ubuntu, "filesystem_uuids", return_value={}), \
            patch.object(ubuntu.time, "sleep"):
        return [ubuntu.collect_hardware(Deadline(8.0))]


if __name__ == "__main__":
    print(json.dumps({"windows": windows_reports(), "ubuntu": ubuntu_reports()}))


def representative():
    """Realistic cardinality for both machines, produced by the real collector code on fixture sensors.

    Desktop: Ryzen with 32 logical processors, three volumes, two physical drives, one RTX 5080.
    Lenovo: i5-1235U with 12 logical processors, three local volumes, one NVMe drive.
    """
    native = {"boot": "100", "cpu": [{"Name": "_Total", "PercentProcessorTime": 41}] + [{"Name": str(i), "PercentProcessorTime": 20 + i} for i in range(32)],
              "video": ["NVIDIA", "Advanced Micro Devices"], "ramTotal": 33554432, "ramAvailable": 16000000, "clock": 4200, "power": "2",
              "mem": {"PercentCommittedBytesInUse": 61, "PagesInputPersec": 3, "PagesOutputPersec": 1},
              "volumes": [{"DeviceID": f"{letter}:", "DriveType": 3, "Size": 10**12, "FreeSpace": 4 * 10**11, "VolumeSerialNumber": f"V{letter}", "FileSystem": "NTFS"} for letter in "CDE"],
              "io": [{"Name": f"{i} X:", "DiskReadBytesPersec": 1000 + i, "DiskWriteBytesPersec": 2000 + i} for i in range(2)],
              "dfp": [{"Index": i, "Size": 10**12, "PNPDeviceID": f"P{i}"} for i in range(2)],
              "drives": [{"Index": i, "Size": 10**12, "InterfaceType": "SCSI", "SerialNumber": f"S{i}", "Model": "M", "PNPDeviceID": f"P{i}"} for i in range(2)]}
    gpu = "0, GPU-aaaaaaaa-1111, NVIDIA GeForce RTX 5080, 570.86.16, 61, 46, 180.52, 9000, 16303, 2640, 14001, Not Active, Not Active"

    def wread(argv, timeout):
        return (json.dumps(native), "measured") if "powershell" in str(argv[0]).lower() else (gpu, "measured")

    with patch.object(windows, "windows_read", side_effect=wread), patch.object(windows, "_salt", return_value=SALT), \
            patch.object(windows, "_inventory", {"at": float("-inf"), "boot": None, "fp": None}), patch.object(windows, "_native", {"seconds": 0.0}):
        desktop = windows.collect_hardware(Deadline(8.0))
    cpus = "".join(f"cpu{i} {100 + i} 0 {30 + i} {870 + i} 0\n" for i in range(12))
    stat = ["cpu 100 0 30 870 0\n" + cpus, "cpu 150 0 50 900 0\n" + cpus.replace("cpu0 100", "cpu0 180")]
    index = iter(range(1000))
    files = {"/proc/meminfo": "MemTotal: 7900000 kB\nMemAvailable: 2000000 kB\n", "/proc/uptime": "123.5 1",
             "/proc/pressure/memory": "some avg10=1.5 avg60=1 avg300=1 total=1\n",
             "/proc/sys/kernel/random/boot_id": "11111111-2222-3333-4444-555555555555",
             "/proc/diskstats": "259 0 nvme0n1 1 0 10 0 1 0 19 0 0 0 0", "/sys/block/nvme0n1/device/serial": "SECRET",
             "/sys/block/nvme0n1/size": "500000000", "/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq": "2400000"}

    def lread(path):
        if path == "/proc/stat":
            return stat[min(next(index) % 2, 1)]
        return files.get(path)

    df = ("Filesystem 1-blocks Used Available Capacity Mounted on\n/dev/nvme0n1p2 200000000000 100 900 10% /\n"
          "/dev/nvme0n1p1 500000000 100 900 10% /boot/efi\n/dev/nvme0n1p3 1000000000 100 900 10% /boot\n")
    with patch.object(ubuntu, "_read", side_effect=lread), patch.object(ubuntu, "_bounded", return_value=(df, "measured")), \
            patch.object(ubuntu, "_temperatures", return_value=([{"label": "cpu", "celsius": 51}], [])), \
            patch.object(ubuntu, "_salt", return_value=SALT), patch.object(ubuntu, "filesystem_uuids", return_value={}), \
            patch.object(ubuntu.time, "sleep"):
        lenovo = ubuntu.collect_hardware(Deadline(8.0))
    return {"desktop": desktop, "lenovo": lenovo}
