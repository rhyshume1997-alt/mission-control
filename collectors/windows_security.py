"""Windows security reading for Sys. Optional, off unless collector.json has a `windowsSecurity` section.

Read-only and unelevated: the collector runs as the signed-in user with a limited token, and nothing here asks for more.
One fixed PowerShell script reads, without changing anything:
  Defender     Get-MpComputerStatus (real-time protection, running mode, signature date, last scans)
  products     the antivirus and firewall products registered with Windows Security Center: names, and each antivirus
               product's productState number (whether it is on and its definitions current; decoded by Mission Control)
  firewall     Get-NetFirewallProfile and Get-NetFirewallSetting from the active policy store
  events       counts over the last 24 hours of a small fixed set of event IDs (EVENTS below)
  threats      Get-MpThreatDetection: Defender's detection history, as counts only (schema 2)
  sysmon       Sysmon's Operational log, if Sysmon is installed (schema 2): counts of process starts and network
               connections by programs in user-writable folders, unsigned driver loads, and at most 8 program paths.
               Only the event ID, Image and Signed values are rendered (an EventLogReader property selector); command
               lines, hashes, users and addresses are never rendered or read.
Nothing is taken from configuration into the script, and apart from the Sysmon program paths the script never reads
event text: only counts leave here.

What could not be read is reported as such and never as secure. Two traps found on the real desktop are handled:
  - `Get-WinEvent -FilterHashtable` on the Security log without admin says "no matching events", not "access denied",
    which would read as zero failed sign-ins. Each log is therefore opened first (`-Oldest -MaxEvents 1`), which fails
    honestly with access denied, and counts use `-FilterXPath`, which also fails honestly.
  - A log that does not reach back 24 hours (it wrapped, or was cleared) can only give a lower bound: those counts are
    marked `partial`, never `counted`. A log that is turned off keeps its old records but writes nothing new, so its
    rows are `disabled`, never a zero.
Windows PowerShell writes redirected output in the OEM code page, so the script escapes everything beyond ASCII before
printing, and dates are formatted with the invariant culture so the PC's language settings cannot change them.
The collector counts in code. Mission Control re-validates every field and re-counts the summary.
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone

from kuma import clean_name

SCHEMA = 2
SOURCE = "windows-security"
WINDOW_HOURS = 24
TIMEOUT_SEC = 12
MAX_OUTPUT_BYTES = 16 * 1024
# Rides in the telemetry request beside hardware and any Kuma report, under the host's 32,000-byte limit.
MAX_REPORT_BYTES = 6 * 1024
MAX_PRODUCTS = 4
COUNT_CAP = 1000
FUTURE_SKEW_SEC = 300
DEFAULT_INTERVAL_SEC = 300

LOGS = (
    ("system", "System"),
    ("defender", "Microsoft-Windows-Windows Defender/Operational"),
    ("firewall", "Microsoft-Windows-Windows Firewall With Advanced Security/Firewall"),
    ("security", "Security"),
)
LOG_NAMES = dict(LOGS)
# (log key, provider, event id). Fixed, small and in this order at both ends (src/lib/mission/sys/windows-security.ts).
# On this desktop without admin, every `security` row is unreadable (access denied); the rest are readable.
EVENTS = (
    ("system", "Service Control Manager", 7045),            # a service was installed
    ("system", "Microsoft-Windows-Eventlog", 104),          # an event log was cleared
    ("system", "EventLog", 6008),                           # the previous shutdown was unexpected
    ("defender", "Microsoft-Windows-Windows Defender", 1116),  # malware or unwanted software detected
    ("defender", "Microsoft-Windows-Windows Defender", 1117),  # action taken against malware
    ("defender", "Microsoft-Windows-Windows Defender", 5001),  # real-time protection turned off
    ("firewall", "Microsoft-Windows-Windows Firewall With Advanced Security", 2083),  # a firewall setting changed
    ("security", "Microsoft-Windows-Security-Auditing", 4625),  # a sign-in failed
    ("security", "Microsoft-Windows-Security-Auditing", 4740),  # an account was locked out
    ("security", "Microsoft-Windows-Security-Auditing", 4720),  # a user account was created
    ("security", "Microsoft-Windows-Security-Auditing", 4732),  # a member was added to a local security group
    ("security", "Microsoft-Windows-Security-Auditing", 4719),  # audit policy was changed
    ("security", "Microsoft-Windows-Eventlog", 1102),       # the audit log was cleared
)
SECTION_STATES = ("ok", "needs_admin", "unavailable", "invalid")
ROW_STATES = ("counted", "partial", "disabled", "needs_admin", "unavailable")
PROFILES = ("domain", "private", "public")
ACTIONS = {"Block": "block", "Allow": "allow", "NotConfigured": "not_configured"}
UTC = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")
SYSMON_LOG = "Microsoft-Windows-Sysmon/Operational"
SYSMON_STATES = ("ok", "not_installed", "disabled", "needs_admin", "unavailable", "invalid")
MAX_IMAGES = 8
SYSMON_READ_CAP = 2000
IMAGE_MAX = 200
# Folders a standard user can write to. A program started from one is not proof of anything (many installers and
# updaters live in AppData), so Sys calls it unusual activity, never a confirmed threat.
USER_WRITABLE = (r"^[A-Za-z]:\\(Users\\[^\\]+\\(AppData|Downloads|Desktop|Documents)\\|Users\\Public\\|"
                 r"Windows\\Temp\\|ProgramData\\|PerfLogs\\|\$Recycle\.Bin\\)")
# Defender ThreatStatusID values that mean the threat was not dealt with: detected only, or an action that failed.
UNRESOLVED_STATUS = (1, 102, 103, 104, 105, 107)


def _ps_list(rows) -> str:
    return "@(" + ",".join("@(" + ",".join(f"'{v}'" if isinstance(v, str) else str(v) for v in row) + ")"
                           for row in rows) + ")"


# Every value interpolated below is a constant from this file; none contains a quote. Event text is never read.
SCRIPT = r"""
$ErrorActionPreference='Stop'
$r=@{}
function Why($e){ if($e.Exception -is [UnauthorizedAccessException] -or $e.Exception.InnerException -is [UnauthorizedAccessException] -or $e.CategoryInfo.Category -eq 'PermissionDenied'){'needs_admin'}else{'unavailable'} }
function Utc($d){ if($d -is [datetime] -and $d.Year -gt 1601){$d.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ',[Globalization.CultureInfo]::InvariantCulture)}else{$null} }
function None($e){ $e.FullyQualifiedErrorId -like 'NoMatchingEventsFound*' }
try {$m=Get-MpComputerStatus
$r.defender=@{rtp=$m.RealTimeProtectionEnabled;service=$m.AMServiceEnabled;av=$m.AntivirusEnabled;mode=[string]$m.AMRunningMode;tamper=$m.IsTamperProtected;sig=(Utc $m.AntivirusSignatureLastUpdated);outOfDate=$m.DefenderSignaturesOutOfDate;quick=(Utc $m.QuickScanEndTime);full=(Utc $m.FullScanEndTime)}} catch {$r.defenderError=(Why $_)}
try {$avs=@(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | Select-Object -First 5)
$av=@($avs | ForEach-Object {[string]$_.displayName}); $avState=@($avs | ForEach-Object {[int64]$_.productState})
$fw=@(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName FirewallProduct | Select-Object -First 5 | ForEach-Object {[string]$_.displayName})
$r.products=@{av=$av;avState=$avState;fw=$fw}} catch {$r.productsError=(Why $_)}
try {$p=@(Get-NetFirewallProfile -PolicyStore ActiveStore | Select-Object -First 4 | ForEach-Object {@{name=[string]$_.Name;enabled=[string]$_.Enabled;inbound=[string]$_.DefaultInboundAction;outbound=[string]$_.DefaultOutboundAction}})
$r.firewall=@{profiles=$p;active=[string](Get-NetFirewallSetting -PolicyStore ActiveStore).ActiveProfile}} catch {$r.firewallError=(Why $_)}
$names=__NAMES__
$r.logs=@{}
foreach($l in __LOGS__){
 $e=@{}
 try {$o=@(Get-WinEvent -LogName $l[1] -Oldest -MaxEvents 1); $e.oldest=(Utc $o[0].TimeCreated)}
 catch { if(None $_){$e.oldest=$null;$e.empty=$true} else {$e.error=(Why $_)} }
 if(-not $e.ContainsKey('error')){ try {$e.enabled=[bool](Get-WinEvent -ListLog $l[1]).IsEnabled} catch {$e.enabled=$null} }
 $r.logs[$l[0]]=$e
}
$r.counts=@{}
foreach($q in __EVENTS__){
 $log=$r.logs[$q[0]]
 if($log.ContainsKey('error')){continue}
 $x="*[System[Provider[@Name='"+$q[1]+"'] and (EventID="+$q[2]+") and TimeCreated[timediff(@SystemTime) <= __WINDOW_MS__]]]"
 # Firewall 2083 with SettingType 2 is Windows recording which network profile is in use, several times a day. Nobody changed a setting.
 if($q[2] -eq 2083){$x+="[EventData[Data[@Name='SettingType']!='2']]"}
 try {$r.counts[$q[0]+':'+$q[2]]=@(Get-WinEvent -LogName $names[$q[0]] -FilterXPath $x -MaxEvents __MAX__).Count}
 catch { if(None $_){$r.counts[$q[0]+':'+$q[2]]=0} else {$r.counts[$q[0]+':'+$q[2]]=(Why $_)} }
}
# Defender's detection history, as counts only: no threat names, paths or users.
try {$t=@(Get-MpThreatDetection); $since=[datetime]::UtcNow.AddHours(-__WINDOW_H__)
$r.threats=@{total=$t.Count;recent=@($t | Where-Object {$_.InitialDetectionTime -is [datetime] -and $_.InitialDetectionTime.ToUniversalTime() -ge $since}).Count;unresolved=@($t | Where-Object {__UNRESOLVED__ -contains [int]$_.ThreatStatusID}).Count;failed=@($t | Where-Object {$_.ActionSuccess -eq $false}).Count;latest=(Utc (@($t | Sort-Object InitialDetectionTime -Descending | Select-Object -First 1).InitialDetectionTime))}} catch {$r.threatsError=(Why $_)}
# Sysmon, if installed. Only three values are rendered from each event (its ID, Image and Signed), through an
# EventLogReader with a property selector: the rest of the record (command lines, hashes, users, addresses) is never
# rendered, formatted or held by this script. Get-WinEvent is not used here because it formats each event's message.
$sm=@{}
try {$sm.enabled=[bool](Get-WinEvent -ListLog '__SYSMON__').IsEnabled} catch { if($_.FullyQualifiedErrorId -like 'NoMatchingLogsFound*'){$sm.missing=$true} else {$sm.error=(Why $_)} }
if(-not $sm.ContainsKey('missing') -and -not $sm.ContainsKey('error')){
 try {
  $sel=New-Object System.Diagnostics.Eventing.Reader.EventLogPropertySelector(,[string[]]@("Event/System/EventID","Event/EventData/Data[@Name='Image']","Event/EventData/Data[@Name='Signed']"))
  $q=New-Object System.Diagnostics.Eventing.Reader.EventLogQuery('__SYSMON__',[System.Diagnostics.Eventing.Reader.PathType]::LogName,"*[System[(EventID=1 or EventID=3 or EventID=6) and TimeCreated[timediff(@SystemTime) <= __WINDOW_MS__]]]")
  $q.ReverseDirection=$true
  $rd=New-Object System.Diagnostics.Eventing.Reader.EventLogReader($q)
  $c=0;$p=0;$n=0;$d=0;$img=[ordered]@{}
  while($c -lt __SYSMON_MAX__ -and ($e=$rd.ReadEvent()) -ne $null){ $c++
   try {$v=$e.GetPropertyValues($sel)} finally {$e.Dispose()}
   $id=[int]$v[0]
   if($id -eq 6){ if([string]$v[2] -eq 'false'){$d++}; continue }
   $i=[string]$v[1]; if($i -and $i -match '__USER_WRITABLE__'){ if($id -eq 1){$p++}else{$n++}; if($img.Count -le __IMAGES__ -and -not $img.Contains($i)){$img[$i]=1} } }
  $rd.Dispose()
  $sm.read=$c;$sm.process=$p;$sm.network=$n;$sm.drivers=$d;$sm.images=@($img.Keys)
 } catch {$sm.error=(Why $_)}
}
$r.sysmon=$sm
# Windows PowerShell writes redirected output in the OEM code page, so anything beyond ASCII is escaped first.
$j=$r | ConvertTo-Json -Depth 5 -Compress
[regex]::Replace($j,'[^\x00-\x7F]',{param($c) '\u{0:x4}' -f [int][char]$c.Value})
"""
_NAMES = "@{" + ";".join(f"{key}='{name}'" for key, name in LOGS) + "}"
SCRIPT = (SCRIPT.replace("__LOGS__", _ps_list(LOGS)).replace("__EVENTS__", _ps_list(EVENTS))
          .replace("__NAMES__", _NAMES).replace("__WINDOW_MS__", str(WINDOW_HOURS * 3_600_000))
          .replace("__MAX__", str(COUNT_CAP + 1)).replace("__WINDOW_H__", str(WINDOW_HOURS))
          .replace("__UNRESOLVED__", "@(" + ",".join(str(v) for v in UNRESOLVED_STATUS) + ")")
          .replace("__SYSMON__", SYSMON_LOG).replace("__SYSMON_MAX__", str(SYSMON_READ_CAP + 1))
          .replace("__USER_WRITABLE__", USER_WRITABLE).replace("__IMAGES__", str(MAX_IMAGES)))


class Invalid(Exception):
    """PowerShell answered, but not in the shape this script writes."""


def config_section(raw) -> dict | None:
    """Validate the optional `windowsSecurity` section of collector.json. None when absent. Raises ValueError when wrong."""
    if raw is None:
        return None
    if not isinstance(raw, dict) or set(raw) - {"intervalSec"}:
        raise ValueError("windowsSecurity must be an object, optionally with intervalSec")
    interval = raw.get("intervalSec", DEFAULT_INTERVAL_SEC)
    if not isinstance(interval, int) or isinstance(interval, bool) or not 60 <= interval <= 3600:
        raise ValueError("windowsSecurity.intervalSec must be a whole number of seconds from 60 to 3600")
    return {"intervalSec": interval}


def iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _when(value, now: float, what: str) -> float | None:
    """A UTC time the script wrote, or None. Raises Invalid for anything else, including a time in the future."""
    if value is None:
        return None
    if not isinstance(value, str) or not UTC.fullmatch(value):
        raise Invalid(f"{what} is not a UTC time")
    try:
        seconds = datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
    except ValueError:
        raise Invalid(f"{what} is not a UTC time") from None
    if seconds > now + FUTURE_SKEW_SEC:
        raise Invalid(f"{what} is in the future")
    return seconds


def _flag(value, what: str) -> bool | None:
    if value is None or isinstance(value, bool):
        return value
    raise Invalid(f"{what} is not true or false")


def _error(value) -> str:
    return value if value in ("needs_admin", "unavailable") else "invalid"


def _defender(raw, error, now: float) -> dict:
    empty = {"realTimeProtection": None, "antivirusEnabled": None, "serviceEnabled": None, "runningMode": None,
             "tamperProtected": None, "signaturesUpdatedAt": None, "signaturesOutOfDate": None,
             "lastQuickScanAt": None, "lastFullScanAt": None}
    if raw is None:
        return {"state": _error(error), **empty}
    try:
        if not isinstance(raw, dict) or set(raw) != {"rtp", "service", "av", "mode", "tamper", "sig", "outOfDate",
                                                     "quick", "full"}:
            raise Invalid("Defender status")
        mode = raw["mode"]
        if not isinstance(mode, str) or len(mode) > 40:
            raise Invalid("Defender running mode")
        stamps = {key: _when(raw[key], now, f"Defender {key}") for key in ("sig", "quick", "full")}
        return {
            "state": "ok",
            "realTimeProtection": _flag(raw["rtp"], "real-time protection"),
            "antivirusEnabled": _flag(raw["av"], "antivirus enabled"),
            "serviceEnabled": _flag(raw["service"], "service enabled"),
            # Documented values: Normal, Passive Mode, SxS Passive Mode, EDR Block Mode, Not running.
            "runningMode": ("active" if mode == "Normal" else "passive" if "Passive" in mode
                            else "edr_block" if mode == "EDR Block Mode" else "not_running" if mode == "Not running"
                            else "other"),
            "tamperProtected": _flag(raw["tamper"], "tamper protection"),
            "signaturesUpdatedAt": iso(stamps["sig"]) if stamps["sig"] is not None else None,
            "signaturesOutOfDate": _flag(raw["outOfDate"], "signatures out of date"),
            "lastQuickScanAt": iso(stamps["quick"]) if stamps["quick"] is not None else None,
            "lastFullScanAt": iso(stamps["full"]) if stamps["full"] is not None else None,
        }
    except Invalid:
        return {"state": "invalid", **empty}


def _names(values) -> tuple[list[str], bool]:
    """Cleaned, de-duplicated names, at most MAX_PRODUCTS, and whether any were left out (the script reads one more)."""
    if not isinstance(values, list) or len(values) > MAX_PRODUCTS + 1 or not all(isinstance(v, str) for v in values):
        raise Invalid("product names")
    names = []
    for value in values:
        name = clean_name(value)
        if name and name not in names:
            names.append(name)
    return names[:MAX_PRODUCTS], len(names) > MAX_PRODUCTS


PRODUCT_STATE_MAX = 0xFFFFFF


def _products(raw, error) -> tuple[dict, bool]:
    """Product names, and each antivirus product's Security Center productState (a number; Mission Control decodes it)."""
    if raw is None:
        return {"state": _error(error), "antivirus": [], "antivirusStates": None, "firewall": []}, False
    try:
        if not isinstance(raw, dict) or set(raw) not in ({"av", "fw"}, {"av", "avState", "fw"}):
            raise Invalid("products")
        states = raw.get("avState")
        if states is not None:
            if (not isinstance(states, list) or not isinstance(raw["av"], list) or len(states) != len(raw["av"])
                    or not all(type(v) is int and 0 <= v <= PRODUCT_STATE_MAX for v in states)):
                raise Invalid("product states")
        (antivirus, cut_av), (firewall, cut_fw) = _names(raw["av"]), _names(raw["fw"])
        paired = None
        if states is not None:
            # The state of each kept name: the first raw entry that cleans to it.
            first = {}
            for value, state in zip(raw["av"], states):
                first.setdefault(clean_name(value), state)
            paired = [first[name] for name in antivirus]
        return {"state": "ok", "antivirus": antivirus, "antivirusStates": paired, "firewall": firewall}, cut_av or cut_fw
    except Invalid:
        return {"state": "invalid", "antivirus": [], "antivirusStates": None, "firewall": []}, False


def _firewall(raw, error) -> dict:
    if raw is None:
        return {"state": _error(error), "profiles": []}
    try:
        if not isinstance(raw, dict) or set(raw) != {"profiles", "active"} or not isinstance(raw["profiles"], list):
            raise Invalid("firewall")
        active = raw["active"]
        if not isinstance(active, str) or len(active) > 40:
            raise Invalid("active profiles")
        tokens = {t.strip().lower() for t in active.split(",") if t.strip()}
        if tokens - set(PROFILES) - {"none"}:
            raise Invalid("active profiles")
        rows = {}
        for item in raw["profiles"]:
            if not isinstance(item, dict) or set(item) != {"name", "enabled", "inbound", "outbound"}:
                raise Invalid("firewall profile")
            name = item["name"].lower() if isinstance(item["name"], str) else None
            if name not in PROFILES or name in rows or item["enabled"] not in ("True", "False") \
                    or item["inbound"] not in ACTIONS or item["outbound"] not in ACTIONS:
                raise Invalid("firewall profile")
            rows[name] = {"name": name, "enabled": item["enabled"] == "True", "inbound": ACTIONS[item["inbound"]],
                          "outbound": ACTIONS[item["outbound"]], "active": name in tokens}
        if set(rows) != set(PROFILES):
            raise Invalid("firewall profiles")
        return {"state": "ok", "profiles": [rows[name] for name in PROFILES]}
    except Invalid:
        return {"state": "invalid", "profiles": []}


def _events(logs, counts, now: float) -> list[dict]:
    if not isinstance(logs, dict) or not isinstance(counts, dict):
        raise Invalid("event counts")
    since = now - WINDOW_HOURS * 3600
    coverage = {}
    for key, _ in LOGS:
        log = logs.get(key)
        coverage[key] = "unavailable"  # anything not recognised below
        if isinstance(log, dict) and set(log) == {"error"}:
            coverage[key] = "needs_admin" if log["error"] == "needs_admin" else "unavailable"
        elif isinstance(log, dict) and set(log) in ({"oldest", "enabled"}, {"oldest", "empty", "enabled"}) \
                and log["enabled"] in (True, False, None):
            if log["enabled"] is False:
                coverage[key] = "disabled"  # old records remain, but nothing new is being written: zero means nothing
                continue
            if "empty" in log:
                if log["oldest"] is None and log["empty"] is True:
                    coverage[key] = "partial"  # empty, perhaps just cleared: zero proves nothing about the window
                continue
            try:
                oldest = _when(log["oldest"], now, f"{key} log start")
            except Invalid:
                continue  # a log dated in the future is not believed, but the other logs still are
            # Whether the log is still recording could not be confirmed (enabled null): a number, but not a proven zero.
            covered = oldest is not None and oldest <= since and log["enabled"] is True
            coverage[key] = "counted" if covered else "partial"
    rows = []
    for key, _, ident in EVENTS:
        row = {"log": key, "id": ident, "state": coverage[key], "count": None, "capped": False}
        if row["state"] in ("counted", "partial"):
            value = counts.get(f"{key}:{ident}")
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                row["count"] = min(value, COUNT_CAP)
                row["capped"] = value > COUNT_CAP
            else:
                row["state"] = "needs_admin" if value == "needs_admin" else "unavailable"
        rows.append(row)
    return rows


def tally(rows: list[dict]) -> dict:
    """The summary Mission Control re-computes and compares."""
    return {"counted": sum(r["state"] == "counted" for r in rows), "partial": sum(r["state"] == "partial" for r in rows),
            "disabled": sum(r["state"] == "disabled" for r in rows),
            "needsAdmin": sum(r["state"] == "needs_admin" for r in rows),
            "unavailable": sum(r["state"] == "unavailable" for r in rows),
            "seen": sum(r["count"] or 0 for r in rows)}


def _count(value, what: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise Invalid(f"{what} is not a count")
    return value


def _threats(raw, error, now: float) -> dict:
    """Defender's detection history, counts only. `capped` when the history holds more than COUNT_CAP records."""
    empty = {"total": None, "recent": None, "unresolved": None, "failed": None, "latestAt": None, "capped": False}
    if raw is None:
        return {"state": _error(error), **empty}
    try:
        if not isinstance(raw, dict) or set(raw) != {"total", "recent", "unresolved", "failed", "latest"}:
            raise Invalid("threat history")
        total = _count(raw["total"], "threat total")
        parts = {k: _count(raw[k], f"threat {k}") for k in ("recent", "unresolved", "failed")}
        if any(v > total for v in parts.values()):
            raise Invalid("threat counts")
        latest = _when(raw["latest"], now, "latest detection")
        if total == 0 and latest is not None:
            raise Invalid("a detection time without a detection")
        return {"state": "ok", "total": min(total, COUNT_CAP), **{k: min(v, COUNT_CAP) for k, v in parts.items()},
                "latestAt": iso(latest) if latest is not None else None, "capped": total > COUNT_CAP}
    except Invalid:
        return {"state": "invalid", **empty}


_PROFILE = re.compile(r"^[A-Za-z]:\\Users\\[^\\]+\\", re.I)


def image_path(value) -> str | None:
    """A program path from Sysmon, with the user folder replaced (it names the account) and control characters removed."""
    if not isinstance(value, str):
        return None
    text = _PROFILE.sub(r"%USERPROFILE%\\", "".join(c for c in value if c.isprintable()).strip())
    return text[:IMAGE_MAX] or None


def _sysmon(raw) -> dict:
    empty = {"processUserWritable": None, "networkUserWritable": None, "unsignedDrivers": None, "capped": False,
             "images": [], "imagesTruncated": False}
    if raw == {"missing": True}:
        return {"state": "not_installed", **empty}
    if not isinstance(raw, dict):
        return {"state": "invalid", **empty}
    if "error" in raw and set(raw) - {"error", "enabled"} == set():
        return {"state": _error(raw["error"]), **empty}
    try:
        if set(raw) != {"enabled", "read", "process", "network", "drivers", "images"} or not isinstance(raw["enabled"], bool):
            raise Invalid("Sysmon")
        if raw["enabled"] is False:
            return {"state": "disabled", **empty}  # old records may remain, but nothing new is written: not a zero
        read = _count(raw["read"], "Sysmon events read")
        counts = {k: _count(raw[k], f"Sysmon {k}") for k in ("process", "network", "drivers")}
        if sum(counts.values()) > read or not isinstance(raw["images"], list) or len(raw["images"]) > MAX_IMAGES + 1:
            raise Invalid("Sysmon counts")
        images = []
        for value in raw["images"]:
            path = image_path(value)
            if path and path not in images:
                images.append(path)
        if len(images) > counts["process"] + counts["network"]:
            raise Invalid("Sysmon images")
        return {"state": "ok", "processUserWritable": min(counts["process"], COUNT_CAP),
                "networkUserWritable": min(counts["network"], COUNT_CAP), "unsignedDrivers": min(counts["drivers"], COUNT_CAP),
                "capped": read > SYSMON_READ_CAP or any(v > COUNT_CAP for v in counts.values()),
                "images": images[:MAX_IMAGES], "imagesTruncated": len(images) > MAX_IMAGES}
    except Invalid:
        return {"state": "invalid", **empty}


def _base(section: dict, now: float, state: str, reason: str | None) -> dict:
    return {"schema": SCHEMA, "source": SOURCE, "observedAt": iso(now), "intervalSec": section["intervalSec"],
            "windowHours": WINDOW_HOURS, "state": state, "reason": reason, "defender": None, "products": None,
            "firewall": None, "events": [], "counts": tally([]), "threats": None, "sysmon": None, "truncated": False}


def summarise(text: str, now: float, section: dict) -> dict:
    """The report for one reading. Raises Invalid when the output is not the shape SCRIPT writes."""
    try:
        data = json.loads(text)
    except (TypeError, ValueError):
        raise Invalid("PowerShell did not return JSON") from None
    known = {"defender", "defenderError", "products", "productsError", "firewall", "firewallError", "logs", "counts",
             "threats", "threatsError", "sysmon"}
    if not isinstance(data, dict) or set(data) - known or "logs" not in data or "counts" not in data:
        raise Invalid("PowerShell returned an unexpected shape")
    rows = _events(data["logs"], data["counts"], now)
    products, cut = _products(data.get("products"), data.get("productsError"))
    report = {**_base(section, now, "ok", None),
              "defender": _defender(data.get("defender"), data.get("defenderError"), now),
              "products": products,
              "firewall": _firewall(data.get("firewall"), data.get("firewallError")),
              "events": rows, "counts": tally(rows),
              "threats": _threats(data.get("threats"), data.get("threatsError"), now),
              "sysmon": _sysmon(data.get("sysmon")), "truncated": cut}
    # Product names go first if the report would not fit, then Sysmon's program paths (their counts stay).
    while len(json.dumps(report, separators=(",", ":"))) > MAX_REPORT_BYTES:
        products, sysmon = report["products"], report["sysmon"]
        if products["antivirus"] or products["firewall"]:
            if products["firewall"]:
                products["firewall"].pop()
            else:
                products["antivirus"].pop()
                if products["antivirusStates"]:
                    products["antivirusStates"].pop()
            report["truncated"] = True
        elif sysmon["images"]:
            sysmon["images"].pop()
            sysmon["imagesTruncated"] = True
        else:
            raise Invalid("the report is too large")
    return report


def unavailable(section: dict, now: float, reason: str) -> dict:
    return _base(section, now, "unavailable", reason)


def observe(section: dict, read, now=None, powershell: str = "powershell.exe") -> dict:
    """One bounded reading. Never raises. `read(argv, timeout, maximum)` returns (text, state) as windows_read does."""
    at = (now or time.time)()
    try:
        text, state = read([powershell, "-NoProfile", "-NonInteractive", "-Command", SCRIPT], TIMEOUT_SEC,
                           MAX_OUTPUT_BYTES)
        if state == "timeout":
            return unavailable(section, at, f"PowerShell did not finish within {TIMEOUT_SEC} seconds")
        if state != "measured" or not text:
            return unavailable(section, at, "PowerShell could not be run, or its answer was too large")
        return summarise(text, at, section)
    except Invalid:
        # A fixed reason: Mission Control accepts only the reasons this file can write.
        return _base(section, at, "invalid", "PowerShell answered in an unexpected shape")
    except Exception as error:  # an optional source must never stop the collector
        return unavailable(section, at, f"the reading failed ({type(error).__name__})")
