# Install on the Windows 11 desktop (collector)

The desktop runs a collector only. It does not run the dashboard. You run each step yourself.

1. Install Python 3.11 or later from python.org. The collector uses only the standard library.
2. In the dashboard (on the Lenovo), enrol the device to obtain a one-time token. Copy `collectors\collector.json.example` to a private file, set the exact private HTTPS origin and the token.
3. In PowerShell run `deploy\install-windows-collector.ps1 -ConfigPath C:\path\to\collector.json`. It restricts the configuration folder to your account and SYSTEM and registers the collector. The task runs the collector under `mc-supervisor.ps1` (the same supervisor as the desktop worker, see `docs/DESKTOP-WORKER.md`): stopping the task ends the collector and everything it started, there is no console window to close, and a second copy exits with code 3. Re-running the installer stops the running collector first. Supervisor start and exit lines are in `%LOCALAPPDATA%\MissionControlCollector\logs\supervisor-collector.log`.
4. Check once with `python collectors\windows_collector.py --once` (add `--dry-run` to see sensor output without any network call).
5. Optional hardware collection is off unless the host policy grants it **and** the local environment sets `MC_HARDWARE_COLLECTOR=1`. Commissioning it is a separate decision recorded in Settings.

Nothing here changes Windows security settings beyond the collector's own folder. Keep the collector configuration out of backups you share.
