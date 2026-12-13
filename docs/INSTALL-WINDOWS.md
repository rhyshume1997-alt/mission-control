# Install on the Windows 11 desktop (collector)

The desktop runs a collector only. It does not run the dashboard. You run each step yourself.

1. Install Python 3.11 or later from python.org, including its windowless `pythonw.exe` executable. The collector uses only the standard library.
2. In the dashboard (on the Lenovo), enrol the device to obtain a one-time token. Copy `collectors\collector.json.example` to a private file, set the exact private HTTPS origin and the token.
3. In PowerShell run `deploy\install-windows-collector.ps1 -ConfigPath C:\path\to\collector.json`. It restricts the configuration folder to your account and SYSTEM and registers the collector. The interactive task starts `mc-collector-launcher.pyw` with the installed Python interpreter’s `pythonw.exe`, without a PowerShell startup window. The launcher enters a named kill-on-close Windows Job Object before starting the collector and refuses to start it without that protection. Stopping the task ends the collector and everything it started. The collector still rejects a second instance with exit code 3. This does not change the separate desktop worker task. On replacement, the installer disables and stops the existing task and checks that its collector processes exited before writing configuration, ACLs, modules or supervisor files. It runs the one-off enrolment check before enabling the replacement. If the previous task or its processes cannot be verified as stopped, it aborts and leaves the old task disabled. An ambiguous legacy relative Python invocation must be resolved by the owner before retrying. Supervisor start and exit lines are in `%LOCALAPPDATA%\MissionControlCollector\logs\supervisor-collector.log`.
4. Check once with `python collectors\windows_collector.py --once` (add `--dry-run` to see sensor output without any network call).
5. Optional hardware collection is off unless the host policy grants it **and** the local environment sets `MC_HARDWARE_COLLECTOR=1`. Commissioning it is a separate decision recorded in Settings.

Nothing here changes Windows security settings beyond the collector's own folder. Keep the collector configuration out of backups you share.
