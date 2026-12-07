#!/usr/bin/env python3
"""Reads Tailscale Serve's JSON (tailscale serve status --json) for the homelab installers. Prints nothing secret.

  serve-check.py state  BEFORE.json PORT TARGET   prints one word: funnel | free | ours | other
  serve-check.py verify BEFORE.json AFTER.json PORT TARGET
                                                  exit 0 only if AFTER is exactly BEFORE plus one HTTPS handler on PORT
                                                  that proxies to TARGET, and Funnel is off everywhere
  serve-check.py ours   NOW.json PORT TARGET      exit 0 only if PORT carries exactly that one handler and nothing else
                                                  (whether or not Funnel is on for it: it is still ours to withdraw)

"funnel" wins over everything: Funnel on anywhere on the machine means no publishing at all.
Anything the script cannot read is an error (exit 3), never read as "nothing there".
"""
import copy
import json
import sys


def load(path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError("not an object")
    return data


def funnel_on(conf):
    allow = conf.get("AllowFunnel") or {}
    return any(v is True for v in allow.values())


def port_web_keys(conf, port):
    return [k for k in (conf.get("Web") or {}) if k.rsplit(":", 1)[-1] == port]


def occupied(conf, port):
    return port in (conf.get("TCP") or {}) or bool(port_web_keys(conf, port))


def is_ours(conf, port, target):
    keys = port_web_keys(conf, port)
    if len(keys) != 1 or not keys[0].endswith(".ts.net:" + port):
        return False
    if (conf.get("TCP") or {}).get(port) != {"HTTPS": True}:
        return False
    return conf["Web"][keys[0]] == {"Handlers": {"/": {"Proxy": target}}}


def main(argv):
    mode = argv[1]
    if mode == "state":
        conf = load(argv[2])
        port, target = argv[3], argv[4]
        if funnel_on(conf):
            print("funnel")
        elif not occupied(conf, port):
            print("free")
        elif is_ours(conf, port, target):
            print("ours")
        else:
            print("other")
        return 0
    if mode == "ours":
        conf = load(argv[2])
        # Funnel is deliberately ignored here: when it has been switched on for our own entry, the entry is still ours to withdraw.
        return 0 if is_ours(conf, argv[3], argv[4]) else 1
    if mode == "verify":
        before, after = load(argv[2]), load(argv[3])
        port, target = argv[4], argv[5]
        if funnel_on(after):
            print("Funnel is on")
            return 2
        keys = port_web_keys(after, port)
        if len(keys) != 1 or not keys[0].endswith(".ts.net:" + port):
            print("the entry for port %s is missing or not a single tailnet address" % port)
            return 1
        expected = copy.deepcopy(before)
        expected.setdefault("TCP", {})[port] = {"HTTPS": True}
        expected.setdefault("Web", {})[keys[0]] = {"Handlers": {"/": {"Proxy": target}}}
        if after != expected:
            changed = sorted(k for k in set(after) | set(expected) if after.get(k) != expected.get(k))
            print("Serve's setup differs from 'before plus our one entry' in: " + ", ".join(changed))
            return 1
        return 0
    raise ValueError("unknown mode")


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception as exc:  # unreadable input is an error, never "nothing there"
        print("could not read Serve's setup: %s" % exc)
        sys.exit(3)
