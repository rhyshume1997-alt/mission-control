# Mission Control collectors

Use the [equipment guide](../docs/INSTALL.md) to enrol, verify, and schedule a
collector for Windows 11 or Ubuntu. Install Python 3.11 or later. The collectors
use the standard library and run directly on the monitored machine.

Supply a protected `collector.json` using the example in this directory.
Use the exact private HTTPS origin and the one-time device token. Cleartext
HTTP is accepted only on loopback for tests. A redirect is rejected. A temporary
transport failure retries at the configured interval. For enrollment checks,
use `--once`. For sensor output without a network call, use `--dry-run`.

```sh
python3 -m unittest discover -s collectors
```

The suite uses temporary sensor fixtures and a loopback receiver. Windows
PowerShell and NVIDIA output, Linux procfs and thermal readings, and Docker
CLI results are simulated.
