# Reads Tailscale's JSON (stdin) for install.sh; never writes anything and never calls Tailscale. Standard library only.
#   host                       tailscale status --json   -> prints this node's tailnet name (no trailing dot)
#   funnel                     serve status --json       -> exit 0 if Funnel is on anywhere, else 1
#   proxies TARGET...          serve status --json       -> exit 0 (and list them) if a Serve handler proxies to a TARGET
#   slot HOSTPORT PORT PROXY   serve status --json       -> prints free | ours | taken
#   delta BEFORE_FILE HOSTPORT PORT PROXY
#                              serve status --json (after) -> exit 0 only if it equals BEFORE plus exactly this one
#                              HTTPS address and its port entry, and nothing else was added, changed or removed
import json, os, sys
from urllib.parse import urlsplit


def _die(kind, value, tb):  # any surprise (an odd shape, a missing field) is "could not read", exit 2: never "nothing there"
    print("could not read Tailscale's setup: %s" % value, file=sys.stderr)
    sys.stderr.flush()
    os._exit(2)


sys.excepthook = _die


def load(fh):
    try:
        d = json.load(fh)
    except Exception as e:  # unreadable JSON is never "nothing there"
        print("unreadable JSON: %s" % e, file=sys.stderr)
        sys.exit(2)
    if not isinstance(d, dict):
        print("unreadable JSON: not an object", file=sys.stderr)
        sys.exit(2)
    return d


def web(d):
    w = d.get("Web") or {}
    return w if isinstance(w, dict) else {}


def tcp(d):
    t = d.get("TCP") or {}
    return t if isinstance(t, dict) else {}


def exact(entry, proxy):
    return entry == {"Handlers": {"/": {"Proxy": proxy}}}


def matching_routes(d, targets, exclude=None):
    # Paths and trailing slashes do not isolate a wizard. Match the local endpoint.
    def local_port(url):
        parsed = urlsplit(url)
        if parsed.hostname in ("localhost", "127.0.0.1", "::1"):
            return parsed.port
        return None

    ports = {local_port(target) for target in targets} - {None}
    hits = []
    for hp, entry in (d.get("Web") or {}).items():
        if hp == exclude:
            continue
        for path, handler in (entry.get("Handlers") or {}).items():
            proxy = handler.get("Proxy", "")
            if local_port(proxy) in ports:
                hits.append("%s%s -> %s" % (hp, path, proxy))
    for entry in (d.get("TCP") or {}).values():
        forward = entry.get("TCPForward", "")
        if forward and local_port("http://" + forward) in ports:
            hits.append("tcp forward -> " + forward)
    return hits


cmd = sys.argv[1] if len(sys.argv) > 1 else ""
if cmd == "host":
    name = (load(sys.stdin).get("Self") or {}).get("DNSName", "").rstrip(".")
    if not name:
        sys.exit(2)
    print(name)
elif cmd == "funnel":
    d = load(sys.stdin)
    on = any(v is True for v in (d.get("AllowFunnel") or {}).values()) if isinstance(d.get("AllowFunnel"), dict) else False
    sys.exit(0 if on else 1)
elif cmd == "proxies":
    d = load(sys.stdin)
    hits = matching_routes(d, sys.argv[2:])
    print("\n".join(hits))
    sys.exit(0 if hits else 1)
elif cmd == "slot":
    hostport, port, proxy = sys.argv[2:5]
    d = load(sys.stdin)
    w, t = web(d), tcp(d)
    others = [k for k in w if k.endswith(":" + port) and k != hostport]
    if matching_routes(d, [proxy], exclude=hostport):
        print("taken")
    elif hostport in w:
        print("ours" if exact(w[hostport], proxy) and not others and t.get(port) == {"HTTPS": True} else "taken")
    elif others or port in t:
        print("taken")
    else:
        print("free")
elif cmd == "delta":
    before_file, hostport, port, proxy = sys.argv[2:6]
    with open(before_file) as fh:
        before = load(fh)
    after = load(sys.stdin)
    ok = exact(web(after).get(hostport), proxy) and tcp(after).get(port) == {"HTTPS": True}
    a = json.loads(json.dumps(after))
    if ok:
        a.get("Web", {}).pop(hostport, None)
        a.get("TCP", {}).pop(port, None)
        for k in ("Web", "TCP"):
            if a.get(k) == {} and k not in before:
                a.pop(k)
        ok = a == before
    sys.exit(0 if ok else 1)
else:
    sys.exit(2)
