import unittest

from parsers import (
    cpu_percent,
    parse_df,
    parse_docker_ps,
    parse_meminfo,
    parse_net_delta,
    parse_nvidia_smi,
    parse_thermal,
    parse_uptime,
)


class ParserTests(unittest.TestCase):
    def test_nvidia_smi_keeps_real_fields_and_rejects_na(self):
        text = "NVIDIA GeForce RTX 5080, 61, 14, 86.5, 4096, 16384\n"
        gpu = parse_nvidia_smi(text)
        self.assertEqual(gpu["name"], "NVIDIA GeForce RTX 5080")
        self.assertEqual(gpu["tempC"], 61)
        self.assertEqual(gpu["utilPercent"], 14)
        self.assertEqual(gpu["powerW"], 86.5)
        self.assertEqual(gpu["vramTotalBytes"], 16384 * 1024 * 1024)
        missing = parse_nvidia_smi("NVIDIA GeForce RTX 5080, [N/A], [N/A], [N/A], [N/A], [N/A]\n")
        self.assertIsNone(missing["tempC"])
        self.assertIsNone(missing["utilPercent"])
        self.assertIsNone(missing["powerW"])
        self.assertIsNone(parse_nvidia_smi("failed: command not found\n"))

    def test_meminfo_df_thermal_and_uptime(self):
        memory = parse_meminfo("MemTotal: 8000000 kB\nMemAvailable: 2000000 kB\n")
        self.assertEqual(memory["totalBytes"], 8000000 * 1024)
        self.assertEqual(memory["usedBytes"], 6000000 * 1024)
        self.assertIsNone(parse_meminfo("nope"))
        disks = parse_df("Filesystem 1B-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 400 600 40% /\n")
        self.assertEqual(disks[0]["mount"], "/")
        self.assertIsNone(parse_df("not a table"))
        self.assertEqual(parse_thermal("45000\n"), 45)
        self.assertIsNone(parse_thermal("nope"))
        self.assertEqual(parse_uptime("123.5 400\n"), 123.5)

    def test_cpu_network_and_docker(self):
        first = "cpu  10 0 10 80 0 0 0 0\n"
        second = "cpu  15 0 15 90 0 0 0 0\n"
        self.assertEqual(cpu_percent(first, second), 50)
        self.assertIsNone(cpu_percent("nope", "nope"))
        net_a = "Inter-|   Receive                                                |  Transmit\n face |bytes    packets\n    lo: 9 0 0 0 0 0 0 0 9\n  eth0: 1000 0 0 0 0 0 0 0 100\n"
        net_b = "Inter-|   Receive                                                |  Transmit\n face |bytes    packets\n    lo: 50 0 0 0 0 0 0 0 50\n  eth0: 2000 0 0 0 0 0 0 0 300\n"
        delta = parse_net_delta(net_a, net_b, 2)
        self.assertEqual(delta["rxBytesPerSec"], 500)
        self.assertEqual(delta["txBytesPerSec"], 100)
        self.assertIsNone(parse_docker_ps("failed: permission denied"))
        self.assertEqual(parse_docker_ps(""), [])
        rows = parse_docker_ps('{"Names":"mission","Status":"Up 2 hours","Health":"healthy"}\n')
        self.assertEqual(rows[0]["name"], "mission")
        self.assertEqual(rows[0]["health"], "healthy")


if __name__ == "__main__":
    unittest.main()
