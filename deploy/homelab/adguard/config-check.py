# Reads AdGuard Home's config (stdin) and decides, for install.sh and boot.sh, whether it is the reviewed one. Standard
# library only (no PyYAML needed on the Lenovo), never writes anything, never calls Docker. It FAILS CLOSED: anything it
# does not fully understand (flow style, anchors, tags, block scalars, tabs, a duplicate key, odd indentation) is a failure,
# never a pass. Run as: python3 -I config-check.py <command> [options] < config
#   account                      prints ready | open | unknown (unknown: could not be parsed; the reason is on stderr)
#   ports                        exit 0 if the admin page is on :3000 and DNS on port 5353 (prints what it found)
#   check --device D --ts T      exit 0 and prints "OK <device>" if the typed settings are exactly the reviewed ones:
#                                encrypted upstreams only, no upstream file, no fallbacks, no per-client upstream overrides,
#                                allowed_clients = exactly one tailnet device (D, or the config's own when D is empty) plus
#                                127.0.0.1 and ::1, no CIDRs. Otherwise prints "FAIL: <reasons>" and exits 1.
#   probe --nonce N --device D   (stdin: AdGuard's query log) exit 0 if a COMPLETE record for the nonce's query came from D
#                                and no other client; 1 if it came from another address; 2 if no such record is there
#   evidence --file F --container C --volume V --device D --ts T
#                                exit 0 if the stored client-source evidence is for exactly this container, volume, device
#                                and Tailscale address and has not expired
import ipaddress
import json
import re
import sys
import time


class Bad(Exception):
    pass


def strip_comment(s):
    quote = None
    for i, ch in enumerate(s):
        if quote:
            if ch == quote:
                quote = None
        elif ch in "\"'":
            if i == 0 or s[i - 1] in " :-[,{":
                quote = ch
        elif ch == "#" and (i == 0 or s[i - 1] in " \t"):
            return s[:i]
    return s


def tokens(text):
    out = []
    for n, raw in enumerate(text.replace("\r\n", "\n").split("\n"), 1):
        lead = raw[: len(raw) - len(raw.lstrip(" \t"))]
        s = strip_comment(raw).rstrip()
        if not s.strip():
            continue
        if "\t" in lead:
            raise Bad("line %d: a tab in the indentation" % n)
        if s.strip() in ("---", "...") or s.startswith("%"):
            raise Bad("line %d: a document marker or directive" % n)
        out.append([len(s) - len(s.lstrip(" ")), s.strip(), n])
    return out


KEY = re.compile(r"""^("[^"]*"|'[^']*'|[A-Za-z0-9_.\-/]+):(?:[ ]+(.*))?$""")


def scalar(v, n):
    v = v.strip()
    if v.startswith('"'):
        if len(v) < 2 or not v.endswith('"'):
            raise Bad("line %d: an unterminated string" % n)
        try:
            return json.loads(v)
        except Exception:
            raise Bad("line %d: a string escape it cannot read" % n)
    if v.startswith("'"):
        if len(v) < 2 or not v.endswith("'"):
            raise Bad("line %d: an unterminated string" % n)
        return v[1:-1].replace("''", "'")
    if v == "[]":
        return []
    if v == "{}":
        return {}
    if v[:1] in "[{&*!|>@`":
        raise Bad("line %d: YAML it does not read (flow style, anchor, alias, tag or block scalar)" % n)
    return v


def is_seq(c):
    return c == "-" or c.startswith("- ")


def block(toks, i, indent):
    if i >= len(toks) or toks[i][0] != indent:
        raise Bad("line %d: unexpected indentation" % (toks[i][2] if i < len(toks) else 0))
    return seq(toks, i, indent) if is_seq(toks[i][1]) else mapping(toks, i, indent)


def seq(toks, i, indent):
    out = []
    while i < len(toks) and toks[i][0] == indent and is_seq(toks[i][1]):
        ind, c, n = toks[i]
        rest = c[1:].lstrip(" ")
        if rest == "":
            i += 1
            if i < len(toks) and toks[i][0] > indent:
                v, i = block(toks, i, toks[i][0])
            else:
                v = None
        elif KEY.match(rest) and not rest.startswith(("'", '"')):
            child = indent + (len(c) - len(rest))
            toks[i] = [child, rest, n]
            v, i = mapping(toks, i, child)
        else:
            v = scalar(rest, n)
            i += 1
        out.append(v)
    if i < len(toks) and toks[i][0] > indent:
        raise Bad("line %d: unexpected indentation" % toks[i][2])
    return out, i


def mapping(toks, i, indent):
    d = {}
    while i < len(toks) and toks[i][0] == indent and not is_seq(toks[i][1]):
        ind, c, n = toks[i]
        m = KEY.match(c)
        if not m:
            raise Bad("line %d: not a key" % n)
        k = m.group(1).strip("\"'")
        v = m.group(2) or ""
        if k in d:
            raise Bad("line %d: the key '%s' appears twice" % (n, k))
        i += 1
        if v == "":
            if i < len(toks) and toks[i][0] > indent:
                val, i = block(toks, i, toks[i][0])
            elif i < len(toks) and toks[i][0] == indent and is_seq(toks[i][1]):
                val, i = seq(toks, i, indent)
            else:
                val = None
        else:
            val = scalar(v, n)
        d[k] = val
    if i < len(toks) and toks[i][0] > indent:
        raise Bad("line %d: unexpected indentation" % toks[i][2])
    return d, i


def parse(text):
    toks = tokens(text)
    if not toks:
        raise Bad("the config is empty")
    v, i = block(toks, 0, toks[0][0])
    if i != len(toks) or not isinstance(v, dict):
        raise Bad("the config is not one block mapping")
    return v


def as_list(v, what):
    if v is None or v == "":
        return []
    if not isinstance(v, list) or any(not isinstance(x, str) for x in v):
        raise Bad("%s is not a plain list of strings" % what)
    return v


def tailnet(a):
    try:
        ip = ipaddress.IPv4Address(a)
    except Exception:
        return False
    return ip in ipaddress.IPv4Network("100.64.0.0/10")


UPSTREAM = re.compile(r"^(https|tls|quic)://[A-Za-z0-9.\-]+(:[0-9]{1,5})?(/[^\s]*)?$")
BOOT = re.compile(r"^[0-9]{1,3}(\.[0-9]{1,3}){3}(:[0-9]{1,5})?$")


def problems(cfg, device, ts):
    bad = []
    dns = cfg.get("dns")
    if not isinstance(dns, dict):
        return ["there is no dns section"], device
    try:
        up = as_list(dns.get("upstream_dns"), "upstream_dns")
        if not up:
            bad.append("no upstream resolver is set")
        for u in up:
            if not UPSTREAM.match(u):
                bad.append("upstream '%s' is not an encrypted https://, tls:// or quic:// address" % u)
        f = dns.get("upstream_dns_file")
        if f not in (None, "", []):
            bad.append("an upstream file is set (AdGuard uses it in place of the list)")
        if as_list(dns.get("fallback_dns"), "fallback_dns"):
            bad.append("fallback resolvers are set")
        for b in as_list(dns.get("bootstrap_dns"), "bootstrap_dns"):
            if not BOOT.match(b):
                bad.append("bootstrap '%s' is not an IPv4 address" % b)
        allowed = as_list(dns.get("allowed_clients"), "allowed_clients")
        if len(set(allowed)) != len(allowed):
            bad.append("allowed_clients repeats an entry")
        extra = [a for a in allowed if a not in ("127.0.0.1", "::1")]
        if len(extra) != 1 or not tailnet(extra[0]) or extra[0] == ts:
            bad.append("allowed_clients is not exactly one Tailscale device (%s)" % " ".join(allowed))
        elif device and extra[0] != device:
            bad.append("allowed_clients names %s, not %s" % (extra[0], device))
        else:
            device = extra[0]
        clients = cfg.get("clients")
        if clients is not None:
            if not isinstance(clients, dict):
                raise Bad("clients is not a mapping")
            per = clients.get("persistent")
            if per is not None and not isinstance(per, list):
                raise Bad("clients.persistent is not a list")
            for c in per or []:
                if not isinstance(c, dict):
                    raise Bad("a persistent client is not a mapping")
                if as_list(c.get("upstreams"), "a client's upstreams"):
                    bad.append("a persistent client ('%s') has its own upstreams, which bypass the reviewed list" % c.get("name", "?"))
    except Bad as e:
        bad.append(str(e))
    return bad, device


def opt(name):
    a = sys.argv
    return a[a.index(name) + 1] if name in a else ""


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    text = sys.stdin.read()
    if cmd in ("account", "ports", "check"):
        try:
            cfg = parse(text)
        except Bad as e:
            print("unknown" if cmd == "account" else "FAIL: the config could not be read safely (%s)" % e)
            print(str(e), file=sys.stderr)
            sys.exit(0 if cmd == "account" else 1)
        if cmd == "account":
            users = cfg.get("users")
            ok = isinstance(users, list) and any(isinstance(u, dict) and str(u.get("name") or "").strip() for u in users)
            print("ready" if ok else "open")
        elif cmd == "ports":
            http = cfg.get("http")
            addr = http.get("address") if isinstance(http, dict) else None
            dns = cfg.get("dns")
            port = dns.get("port") if isinstance(dns, dict) else None
            print("web %s dns %s" % (addr, port))
            sys.exit(0 if isinstance(addr, str) and addr.endswith(":3000") and port == "5353" else 1)
        else:
            bad, dev = problems(cfg, opt("--device"), opt("--ts"))
            if bad:
                print("FAIL: " + "; ".join(bad))
                sys.exit(1)
            print("OK " + dev)
    elif cmd == "probe":
        nonce, device = opt("--nonce").lower(), opt("--device")
        seen = set()
        for line in text.split("\n"):
            try:
                r = json.loads(line)
            except Exception:
                continue  # an incomplete or foreign line is never evidence
            if not isinstance(r, dict) or not isinstance(r.get("IP"), str) or not isinstance(r.get("QH"), str):
                continue
            if r["QH"].lower().rstrip(".").startswith(nonce + "."):
                seen.add(r["IP"])
        if not seen:
            sys.exit(2)
        print(" ".join(sorted(seen)))
        sys.exit(0 if seen == {device} else 1)
    elif cmd == "evidence":
        try:
            e = json.loads(open(opt("--file")).read())
            ok = (e.get("container") == opt("--container") and e.get("volume") == opt("--volume") and e.get("device") == opt("--device")
                  and e.get("ts") == opt("--ts") and isinstance(e.get("nonce"), str) and e["nonce"] and int(e.get("expires", 0)) > time.time())
        except Exception:
            ok = False
        sys.exit(0 if ok else 1)
    else:
        sys.exit(2)


main()
