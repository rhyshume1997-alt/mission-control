import json
import unittest
from unittest.mock import patch

from parsers import counter_rate, parse_nvidia_hardware
import windows_collector as windows
import ubuntu_collector as ubuntu


class HardwareParserTests(unittest.TestCase):
    def test_gpu_fields_are_independent_and_multiple_devices_keep_identity(self):
        rows = parse_nvidia_hardware(
            "0, RTX 5080, 560.1, N/A, 55, 200, 12000, 16384, 2300, 1000, Not Active, Active\n"
            "1, RTX 5070, 560.1, 60, 15, [Not Supported], 100, 8192, 1700, N/A, N/A, N/A\n"
            "invalid output")
        self.assertEqual({row["resource"] for row in rows}, {"gpu-0", "gpu-1"})
        values = {(row["resource"],row["metric"]):row for row in rows}
        self.assertEqual(values["gpu-0","gpuTemp"]["state"], "unsupported")
        self.assertEqual(values["gpu-0","vramUsed"]["value"],12000*1024**2)
        self.assertEqual(values["gpu-0","gpuPowerLimit"]["value"],1)
        self.assertIsNone(values["gpu-1","gpuPower"]["value"])
        self.assertEqual(values["gpu-1","gpuTemp"]["value"],60)
        self.assertIsNone(values["gpu-0","gpuShared"]["value"])

    def test_windows_native_inventory_missing_driver_and_sleep_restart(self):
        fixture = {"boot":"100", "cpu":[{"Name":"_Total","PercentProcessorTime":97}],
                   "video":["NVIDIA"],"ramTotal":8192,"ramAvailable":64,
                   "network":[{"Name":"private-interface","ReceivedBytes":200,"SentBytes":30}],
                   "volumes":[{"DeviceID":"C:","DriveType":3,"Size":1000,"FreeSpace":900}],
                   "drives":[{"Index":0,"Size":1200,"InterfaceType":"USB"}]}
        def read(argv, timeout):
            if "powershell" in str(argv[0]).lower():
                return json.dumps(fixture), "measured"
            return None, "unavailable"
        with patch.object(windows,"windows_read",side_effect=read), patch.object(
                windows,"_inventory",{"at":float("-inf"),"boot":None}), patch.object(
                windows,"_network_sample",{"at":None,"boot":None,"values":{}}):
            first=windows.collect_hardware()
            fixture["boot"]="200"
            second=windows.collect_hardware()
        self.assertNotEqual(first["hardware"]["boot"],second["hardware"]["boot"])
        self.assertIsNone(second["network"]["rxBytesPerSec"])
        self.assertNotIn("private-interface",json.dumps(second))
        rows=second["hardware"]["readings"]
        self.assertTrue(any(row["metric"]=="gpuUtil" and row["state"]=="unavailable" for row in rows))
        self.assertTrue(any(row["metric"]=="diskHealth" and row["value"] is None for row in rows))
        self.assertEqual(sum(row["metric"]=="diskTotal" for row in rows),2)

    def test_ubuntu_disk_reset_and_replacement_are_unavailable(self):
        start="8 0 sda 1 0 50 0 1 0 190 0 0 0 0"
        end="8 0 sda 1 0 10 0 1 0 198 0 0 0 0\n8 16 sdb 1 0 10 0 1 0 19 0 0 0 0"
        with patch.object(ubuntu,"_read",return_value=None):
            report=ubuntu.hardware_readings(None,None,{},[],None,None,start,end,None,None,2)
        self.assertEqual([row["value"] for row in report if row["metric"]=="diskRead"],[None,None])
        self.assertEqual([row["value"] for row in report if row["metric"]=="diskWrite"],[2048,None])
        self.assertIsNone(counter_rate(30,10,1))
        self.assertEqual(counter_rate(30,50,2),10)

    def test_workload_mapping_is_local_and_only_reports_observed_coarse_categories(self):
        mapping=windows.workload_mapping('{"fixture-game":"game","fixture-model":"ai","C:\\\\private":"game"}')
        self.assertEqual(mapping,{"fixture-game":"game","fixture-model":"ai"})
        engines=[{"Name":"pid_11_luid_fixture","UtilizationPercentage":10},
                 {"Name":"pid_12_luid_fixture","UtilizationPercentage":81}]
        processes=[{"Id":11,"ProcessName":"fixture-game"},{"Id":12,"ProcessName":"fixture-model"}]
        self.assertEqual(windows.workload_classification(engines,processes,mapping),"ai and game")
        self.assertIsNone(windows.workload_classification(engines,processes,{}))
        self.assertEqual(windows.workload_classification(engines[:1],processes,mapping),"game")

    def test_hardware_daily_budget_refuses_additional_reports_and_clock_rewind(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from transport import charge_hardware_payload

        with TemporaryDirectory() as directory:
            state=Path(directory)/"budget.json"
            with patch("transport.time.time",return_value=86401):
                self.assertTrue(charge_hardware_payload(state,{"hardware":"fixture"},1500))
                self.assertFalse(charge_hardware_payload(state,{"hardware":"fixture"},1500))
            with patch("transport.time.time",return_value=1):
                self.assertFalse(charge_hardware_payload(state,{},1500))
