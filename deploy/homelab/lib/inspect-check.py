#!/usr/bin/env python3
"""Checks one container's `docker inspect` JSON against what the homelab compose files promise.
The JSON is read from a file; nothing from it is printed except one problem line (never environment values).

  inspect-check.py container FILE.json --label SVC --user U:G|root --ports SPEC --mounts SET --readonly yes|no
                   --networks A,B --restart POLICY [--cap-add A,B] [--bind-prefix DIR] [--forbid-env A,B]
  inspect-check.py image FILE.json --digest sha256:...
  inspect-check.py network FILE.json --internal yes|no --members a,b

Prints "EXPOSED: ..." or "UNSAFE: ..." and exits 1 on the first problem; exits 0 and prints nothing when all is well.
--ports: comma list of "<container port>/tcp=127.0.0.1:<host port>", or "none".
--mounts: comma list of "<type>:<destination>", compared as a set. Memory-backed folders count whichever way compose.yml
declares them: Docker lists the long form ("type: tmpfs") under Mounts, the short "tmpfs:" key only in HostConfig.Tmpfs.
"""
import json
import sys


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def problem(kind, text):
    print("%s: %s" % (kind, text))
    sys.exit(1)


def first(path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, list):
        if len(data) != 1:
            raise ValueError("expected one object")
        data = data[0]
    return data


def container():
    c = first(sys.argv[2])
    hc, cfg = c.get("HostConfig") or {}, c.get("Config") or {}
    svc = arg("--label")
    if (cfg.get("Labels") or {}).get("homelab.installer") != svc:
        problem("UNSAFE", "it does not carry this installer's ownership label")
    if not (c.get("State") or {}).get("Running"):
        problem("UNSAFE", "it is not running")
    # Ports: only 127.0.0.1, only the ones promised.
    want = [] if arg("--ports") == "none" else arg("--ports", "").split(",")
    got = []
    for port, binds in ((c.get("NetworkSettings") or {}).get("Ports") or {}).items():
        for b in binds or []:
            got.append("%s=%s:%s" % (port, b.get("HostIp"), b.get("HostPort")))
    for g in got:
        if not g.split("=", 1)[1].startswith("127.0.0.1:"):
            problem("EXPOSED", "Docker publishes it beyond loopback (%s)" % g)
    if sorted(got) != sorted(want):
        problem("EXPOSED", "published ports are [%s], expected [%s]" % (" ".join(sorted(got)), " ".join(sorted(want))))
    if hc.get("NetworkMode") in ("host", "container"):
        problem("EXPOSED", "it uses the host's or another container's network")
    nets = sorted(((c.get("NetworkSettings") or {}).get("Networks") or {}).keys())
    if nets != sorted(arg("--networks").split(",")):
        problem("EXPOSED", "networks are [%s], expected [%s]" % (" ".join(nets), arg("--networks").replace(",", " ")))
    # Privilege.
    if hc.get("Privileged"):
        problem("UNSAFE", "it runs privileged")
    if "ALL" not in (hc.get("CapDrop") or []):
        problem("UNSAFE", "not every capability is dropped")
    added = sorted(hc.get("CapAdd") or [])
    allowed = sorted(x for x in (arg("--cap-add") or "").split(",") if x)
    # Docker may report names with or without the CAP_ prefix.
    if sorted(a.replace("CAP_", "") for a in added) != allowed:
        problem("UNSAFE", "added capabilities are [%s], expected [%s]" % (" ".join(added), " ".join(allowed)))
    if not any(o in ("no-new-privileges", "no-new-privileges:true", "no-new-privileges=true") for o in (hc.get("SecurityOpt") or [])):
        problem("UNSAFE", "no-new-privileges is not set")
    if hc.get("Devices"):
        problem("UNSAFE", "it has devices")
    if hc.get("PidMode") == "host" or hc.get("IpcMode") == "host" or hc.get("UsernsMode") == "host":
        problem("UNSAFE", "it shares the host's process, IPC or user namespace")
    if bool(hc.get("ReadonlyRootfs")) != (arg("--readonly") == "yes"):
        problem("UNSAFE", "read-only root filesystem is %s, expected %s" % (bool(hc.get("ReadonlyRootfs")), arg("--readonly")))
    want_user = "" if arg("--user") == "root" else arg("--user")
    if (cfg.get("User") or "") != want_user:
        problem("UNSAFE", "it is configured to run as '%s', expected '%s'" % (cfg.get("User") or "root", arg("--user")))
    # Mounts: the exact set, nothing from the host outside the service's own folder, never the Docker socket.
    mounts = c.get("Mounts") or []
    have = sorted("%s:%s" % (m.get("Type"), m.get("Destination")) for m in mounts)
    have = sorted(have + ["tmpfs:%s" % d for d in (hc.get("Tmpfs") or {})])
    if have != sorted(arg("--mounts").split(",") if arg("--mounts") else []):
        problem("UNSAFE", "mounts are [%s], expected [%s]" % (" ".join(have), arg("--mounts", "").replace(",", " ")))
    prefix = arg("--bind-prefix", "/nonexistent/")
    for m in mounts:
        src = m.get("Source") or ""
        if "docker.sock" in src or "docker.sock" in (m.get("Destination") or ""):
            problem("UNSAFE", "the Docker socket is mounted")
        if m.get("Type") == "bind" and not src.startswith(prefix.rstrip("/") + "/"):
            problem("UNSAFE", "a host path outside %s is mounted" % prefix)
        if m.get("Type") == "bind" and m.get("RW"):
            problem("UNSAFE", "a host file is mounted writable (%s)" % m.get("Destination"))
    # Limits and logs.
    if not hc.get("Memory") or not hc.get("NanoCpus") or not hc.get("PidsLimit"):
        problem("UNSAFE", "memory, CPU or process limit is missing")
    if not ((hc.get("LogConfig") or {}).get("Config") or {}).get("max-size"):
        problem("UNSAFE", "the log size is not bounded")
    if (hc.get("RestartPolicy") or {}).get("Name") != arg("--restart"):
        problem("UNSAFE", "restart policy is '%s', expected %s" % ((hc.get("RestartPolicy") or {}).get("Name"), arg("--restart")))
    # Secrets must not be visible through docker inspect: names only are checked, values are never printed.
    forbid = [x for x in (arg("--forbid-env") or "").split(",") if x]
    names = [e.split("=", 1)[0] for e in (cfg.get("Env") or [])]
    for n in names:
        if n in forbid:
            problem("UNSAFE", "%s is set in its environment, so docker inspect would show it" % n)


def image():
    i = first(sys.argv[2])
    if arg("--digest") not in (i.get("RepoDigests") or []) and not any(d.endswith("@" + arg("--digest")) for d in (i.get("RepoDigests") or [])):
        problem("UNSAFE", "the running image is not the pinned digest")


def network():
    n = first(sys.argv[2])
    if bool(n.get("Internal")) != (arg("--internal") == "yes"):
        problem("EXPOSED", "network internal flag is %s, expected %s" % (bool(n.get("Internal")), arg("--internal")))
    if n.get("EnableIPv6"):
        problem("EXPOSED", "the network has IPv6 on")
    names = sorted((v or {}).get("Name") for v in (n.get("Containers") or {}).values())
    if names != sorted(arg("--members").split(",")):
        problem("EXPOSED", "network members are [%s], expected [%s]" % (" ".join(names), arg("--members").replace(",", " ")))


if __name__ == "__main__":
    try:
        {"container": container, "image": image, "network": network}[sys.argv[1]]()
    except SystemExit:
        raise
    except Exception as exc:
        problem("UNSAFE", "could not read docker inspect's answer (%s)" % exc)
