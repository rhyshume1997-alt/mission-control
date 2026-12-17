#!/usr/bin/env python3
"""Wi-Fi soak: read-only collector for the Lenovo host. Python 3 standard library only.

It OBSERVES and writes JSON lines. It never restarts, reconfigures or repairs anything: no networkctl, no ip, no iw, no
wpa_cli, no systemctl, no driver or power setting. It reads:
  /sys/class/net/<iface>/carrier and operstate      every 10 s   ("link" lines)
  /proc/net/wireless (link, level, noise, missed)   every 5 min  ("signal" lines)
  the systemd journal, for wpa_supplicant and systemd-networkd only, followed continuously ("wifi_event" lines with reason codes)
It does not read any DNS, AdGuard, Docker or browsing data, and it stores no SSID, MAC address or message text beyond the
parsed event name and reason code.

Needs NO root. The journal is readable by members of the systemd-journal group; the example unit adds that group to a
dedicated unprivileged user. /proc and /sys are world-readable.

  lenovo-collector.py run [--iface wlp2s0] [--log-dir DIR]       run until stopped (the systemd service does this)
  lenovo-collector.py once  [...]                                one link line and one signal line, then exit
  lenovo-collector.py parse-journal                              read journalctl -o json lines on stdin, print the events (a test aid)
Options: --link-interval 10 --signal-interval 300 --max-bytes 8388608 --keep 5 --no-journal --proc-root /proc --sys-root /sys
"""
import argparse, json, os, re, signal, subprocess, sys, threading, time
from datetime import datetime, timezone

VERSION = 1
UNITS = ["systemd-networkd.service", "netplan-wpa-wlp2s0.service", "wpa_supplicant.service"]

# IEEE 802.11 reason codes that wpa_supplicant reports, in plain words.
REASONS = {
    1: "unspecified reason", 2: "previous authentication no longer valid", 3: "deauthenticated, sender is leaving",
    4: "disassociated due to inactivity", 5: "access point cannot handle all stations", 6: "class 2 frame from non-authenticated station",
    7: "class 3 frame from non-associated station", 8: "disassociated, station is leaving", 9: "station not authenticated",
    13: "invalid information element", 14: "message integrity check failure", 15: "4-way handshake timeout",
    16: "group key handshake timeout", 17: "handshake information element mismatch", 23: "IEEE 802.1X authentication failed",
    34: "disassociated, too many frames lost (poor signal)", 39: "TDLS teardown unreachable",
}

def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % int((t % 1) * 1000)

# ---------- append-only JSON lines with bounded rotation (same rules as soak-lib.mjs) ----------
_lock = threading.Lock()
def append_jsonl(path, obj, max_bytes=8 * 1024 * 1024, keep=5):
    line = json.dumps(obj, separators=(",", ":")) + "\n"
    with _lock:
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        try:
            size = os.path.getsize(path)
        except OSError:
            size = 0
        if size > 0 and size + len(line.encode()) > max_bytes:
            rotate(path, keep)
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o640)
        try:
            os.write(fd, line.encode())
        finally:
            os.close(fd)

def rotate(path, keep):
    if os.path.exists("%s.%d" % (path, keep)):
        os.remove("%s.%d" % (path, keep))
    for i in range(keep - 1, 0, -1):
        if os.path.exists("%s.%d" % (path, i)):
            os.replace("%s.%d" % (path, i), "%s.%d" % (path, i + 1))
    os.replace(path, path + ".1")

# ---------- readers ----------
def read_carrier(sys_root, iface):
    base = os.path.join(sys_root, "class", "net", iface)
    def get(name):
        try:
            with open(os.path.join(base, name)) as f:
                return f.read().strip()
        except OSError:
            return None
    c = get("carrier")  # reading carrier fails with EINVAL while the interface is administratively down
    return {"carrier": int(c) if c in ("0", "1") else None, "operstate": get("operstate")}

def read_signal(proc_root, iface):
    try:
        with open(os.path.join(proc_root, "net", "wireless")) as f:
            lines = f.read().splitlines()
    except OSError:
        return None
    for l in lines:
        if l.strip().startswith(iface + ":"):
            v = l.split(":", 1)[1].split()
            num = lambda s: float(s.rstrip("."))
            try:
                noise = num(v[3])
                return {"link": num(v[1]), "level": num(v[2]), "noise": None if noise <= -256 else noise, "missed": int(num(v[9]))}
            except (IndexError, ValueError):
                return None
    return None

# ---------- journal lines -> events ----------
RX_DISC = re.compile(r"^(?P<i>\S+): CTRL-EVENT-DISCONNECTED .*?\breason=(?P<r>\d+)(?: locally_generated=(?P<l>\d))?")
RX_CONN = re.compile(r"^(?P<i>\S+): CTRL-EVENT-CONNECTED\b")
RX_REJ = re.compile(r"^(?P<i>\S+): CTRL-EVENT-(?P<w>ASSOC|AUTH)-REJECT\b.*?\bstatus_code=(?P<s>\d+)")
RX_BEACON = re.compile(r"^(?P<i>\S+): CTRL-EVENT-BEACON-LOSS\b")
RX_LOST = re.compile(r"^(?P<i>\S+): Lost carrier\b")
RX_GAIN = re.compile(r"^(?P<i>\S+): Gained carrier\b")

def parse_message(msg, iface):
    """Turn one journal message into an event dict, or None. Only the event name and reason code are kept."""
    if not isinstance(msg, str):
        return None
    m = RX_DISC.match(msg)
    if m and m["i"] == iface:
        r = int(m["r"])
        e = {"src": "wpa_supplicant", "event": "disconnected", "reason": r, "reason_text": REASONS.get(r, "other reason code")}
        if m["l"] is not None:
            e["locally_generated"] = m["l"] == "1"
        return e
    for rx, ev in ((RX_CONN, "connected"), (RX_BEACON, "beacon_loss")):
        m = rx.match(msg)
        if m and m["i"] == iface:
            return {"src": "wpa_supplicant", "event": ev}
    m = RX_REJ.match(msg)
    if m and m["i"] == iface:
        return {"src": "wpa_supplicant", "event": m["w"].lower() + "_reject", "status_code": int(m["s"])}
    for rx, ev in ((RX_LOST, "carrier_lost"), (RX_GAIN, "carrier_gained")):
        m = rx.match(msg)
        if m and m["i"] == iface:
            return {"src": "networkd", "event": ev}
    return None

def parse_journal_line(line, iface):
    try:
        j = json.loads(line)
    except ValueError:
        return None
    e = parse_message(j.get("MESSAGE"), iface)
    if e is None:
        return None
    try:
        t = int(j["__REALTIME_TIMESTAMP"]) / 1e6
    except (KeyError, ValueError):
        t = time.time()
    return {"ts": iso(t), "k": "wifi_event", **e}

# ---------- the collector ----------
class Collector:
    def __init__(self, a):
        self.a = a
        self.file = os.path.join(a.log_dir, "lenovo-link.jsonl")
        self.cursor_file = os.path.join(a.log_dir, "journal.cursor")
        self.stop = threading.Event()
        self.proc = None

    def write(self, o):
        append_jsonl(self.file, {"ts": iso(time.time()), **o} if "ts" not in o else o, self.a.max_bytes, self.a.keep)

    def link_sample(self):
        self.write({"k": "link", **read_carrier(self.a.sys_root, self.a.iface)})

    def signal_sample(self):
        s = read_signal(self.a.proc_root, self.a.iface)
        self.write({"k": "signal", **(s if s else {"unavailable": True})})

    def every(self, seconds, fn):
        nxt = time.monotonic()
        while not self.stop.is_set():
            try:
                fn()
            except Exception as e:  # keep observing; say what went wrong once per failure
                self.write({"k": "collector_error", "where": fn.__name__, "error": type(e).__name__})
            nxt += seconds
            self.stop.wait(max(0.0, nxt - time.monotonic()))

    @staticmethod
    def drain(stream, into, limit=20):
        # keep the first few lines journalctl says on stderr (permission problems, usually); read line by line so a quiet journalctl never blocks us
        for line in stream:
            if len(into) < limit:
                into.append(line)

    def journal_state(self, state, **extra):
        self.write({"k": "journal", "state": state, **extra})

    def follow_journal(self):
        """Follow the journal and say, in the log, whether that is actually working. A 'started' record is written only after
        journalctl has stayed up for two seconds without a permission or access error; 'failed' and 'stopped' close it.
        The summary counts journal time as observed only between 'started' and the next 'stopped' or 'failed'."""
        backoff = 5
        while not self.stop.is_set():
            cmd = ["journalctl", "-f", "-o", "json", "--no-pager"]
            for u in UNITS:
                cmd += ["-u", u]
            cursor = None
            try:
                with open(self.cursor_file) as f:
                    cursor = f.read().strip() or None
            except OSError:
                pass
            cmd += ["--after-cursor=" + cursor] if cursor else ["--since=now"]
            err = []
            started_at = time.monotonic()
            rc, announced = None, False
            try:
                self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace")
                threading.Thread(target=self.drain, args=(self.proc.stderr, err), daemon=True).start()
                self.stop.wait(2)
                text = "".join(err)
                if self.proc.poll() is None and not re.search(r"insufficient permissions|No journal files|Failed to", text, re.I):
                    self.journal_state("started")
                    announced = True
                    for line in self.proc.stdout:
                        ev = parse_journal_line(line, self.a.iface)
                        if ev:
                            self.write(ev)
                        try:
                            c = json.loads(line).get("__CURSOR")
                            if c:
                                tmp = self.cursor_file + ".tmp"
                                with open(tmp, "w") as f:
                                    f.write(c)
                                os.replace(tmp, self.cursor_file)
                        except ValueError:
                            pass
                else:
                    self.proc.terminate()
                rc = self.proc.wait()
            except OSError as e:
                text = "cannot start journalctl: %s" % type(e).__name__
                rc = None
            if self.stop.is_set():
                if announced:
                    self.journal_state("stopped")
                return
            reason = "no journal access" if re.search(r"insufficient permissions|No journal files", "".join(err), re.I) else ("journalctl missing" if rc is None else "journalctl exited")
            self.journal_state("failed", error=reason, rc=rc)
            if time.monotonic() - started_at < 5 and cursor:
                try:
                    os.remove(self.cursor_file)  # a cursor the journal no longer has; carry on from now
                except OSError:
                    pass
            self.stop.wait(backoff)
            backoff = min(backoff * 2, 60)

    def run(self):
        boot = ""
        try:
            with open(os.path.join(self.a.proc_root, "sys", "kernel", "random", "boot_id")) as f:
                boot = f.read().strip()
        except OSError:
            pass
        self.write({"k": "collector_start", "version": VERSION, "iface": self.a.iface, "boot_id": boot})
        def bye(*_):
            self.stop.set()
            if self.proc:
                self.proc.terminate()
        signal.signal(signal.SIGTERM, bye)
        signal.signal(signal.SIGINT, bye)
        ts = [threading.Thread(target=self.every, args=(self.a.link_interval, self.link_sample), daemon=True),
              threading.Thread(target=self.every, args=(self.a.signal_interval, self.signal_sample), daemon=True)]
        if not self.a.no_journal:
            ts.append(threading.Thread(target=self.follow_journal, daemon=True))
        for t in ts:
            t.start()
        while not self.stop.is_set():
            self.stop.wait(1)
        self.write({"k": "collector_stop"})

def main(argv=None):
    p = argparse.ArgumentParser(description="Read-only Wi-Fi soak collector")
    p.add_argument("mode", choices=["run", "once", "parse-journal"])
    p.add_argument("--iface", default=os.environ.get("WIFI_SOAK_IFACE", "wlp2s0"))
    p.add_argument("--log-dir", default=os.environ.get("WIFI_SOAK_LOG_DIR", os.environ.get("STATE_DIRECTORY", "/var/lib/wifi-soak")))
    p.add_argument("--link-interval", type=float, default=10)
    p.add_argument("--signal-interval", type=float, default=300)
    p.add_argument("--max-bytes", type=int, default=8 * 1024 * 1024)
    p.add_argument("--keep", type=int, default=5)
    p.add_argument("--no-journal", action="store_true")
    p.add_argument("--proc-root", default="/proc")
    p.add_argument("--sys-root", default="/sys")
    a = p.parse_args(argv)
    if a.mode == "parse-journal":
        for line in sys.stdin:
            ev = parse_journal_line(line, a.iface)
            if ev:
                print(json.dumps(ev, separators=(",", ":")))
        return 0
    c = Collector(a)
    if a.mode == "once":
        c.link_sample()
        c.signal_sample()
        return 0
    c.run()
    return 0

if __name__ == "__main__":
    sys.exit(main())
