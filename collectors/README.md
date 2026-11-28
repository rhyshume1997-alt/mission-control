# Collectors

These programs run on the computer they measure. Mission Control does not start them.

1. Sign in as the operator.
2. On Fleet, issue a token for Windows or Ubuntu and link it to the workstation or Lenovo record.
3. Copy `collector.json.example` to `collector.json` on that machine. Put the token in it. Do not commit that file.
4. Run once, then leave it in a loop.

Windows:

```sh
python windows_collector.py --dry-run
python windows_collector.py --once
```

Reports CPU load, RAM, fixed disks, and network rates when Windows PowerShell returns them. GPU temperature, utilisation, power, and VRAM come from `nvidia-smi` when it succeeds. CPU temperature is always omitted. A failed sensor is an error string and a null field, not a zero invented to fill the card.

Ubuntu, on the host rather than inside the dashboard container:

```sh
python3 ubuntu_collector.py --dry-run
python3 ubuntu_collector.py --once
```

Reports CPU from `/proc/stat`, RAM from `/proc/meminfo`, disks from `df`, temperatures from `/sys/class/thermal` when those files exist, uptime, and network rates. `docker ps` is attempted. If the CLI is missing or refused, container health is null. The script does not open `/var/run/docker.sock` itself.

`reference_agent.py` is the earlier stdout-only sketch. Use the collectors above.

```sh
python3 test_parsers.py
```
