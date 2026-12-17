"""Household instance. Root-only local state, no Tailscale dependency or network changes."""
import contextlib
import json
from hashlib import sha256
import os
from pathlib import Path
import re
import runpy
import secrets
import signal
import stat
import subprocess
import sys
import time
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
C = SimpleNamespace(**runpy.run_path(str(HERE / "lan-check.py")))
Y = SimpleNamespace(**runpy.run_path(str(HERE / "config-check.py")))
ROOT = Path("/etc/homelab-adguard-lan")
PROOF = ROOT / "commissioned.json"
PAUSE = ROOT / "paused"
require = C.require
IMAGE = re.search(r"adguard/adguardhome:\S+@sha256:[0-9a-f]{64}", (HERE / "compose.yml").read_text())[0]
LABEL = IMAGE.split("@")[1]
USER = "10061:10061"


def run(*args, data=b"", env=None):
    result = subprocess.run(args, input=data, capture_output=True, env=env, timeout=45)
    # Never echo configuration, credentials, or query data.
    require(result.returncode == 0, "Failed to run " + " ".join(args[:2]))
    return result.stdout.decode()


def info(*args):
    return json.loads(run(*args))


def protected(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o600
            and st.st_nlink == 1, f"{path} must be a root-owned regular file, mode 0600")
    return path.read_bytes().decode()


def save(path, value):
    tmp = path.with_suffix(".new")
    tmp.unlink(missing_ok=True)
    with tmp.open("x") as f:
        json.dump(value, f)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)


def current():
    ids = run("docker", "ps", "-aq", "--no-trunc", "--filter", "name=^/" + C.NAME + "$")
    if not ids:
        return None
    require(re.fullmatch("[a-f0-9]{64}\n?", ids), "Unclear LAN container identity")
    row, = info("docker", "inspect", ids.strip())
    labels = row["Config"]["Labels"]
    require(row["Id"] == ids.strip() and row["Name"] == "/" + C.NAME
            and labels["homelab.owner"] == C.OWNER and labels["com.docker.compose.project"] == C.PROJECT,
            "Refusing an unrecognised container")
    return row


def stop(cid, flush=False):
    run("docker", "stop", cid)
    row = current()
    if row is None and not flush:
        require(not run("docker", "ps", "-aq", "--no-trunc", "--filter", "id=" + cid),
                "LAN instance changed name. Check port 53")
        return
    require(row and row["Id"] == cid and row["State"]["Status"] == "exited"
            and not row["State"]["Running"], "Cannot confirm shutdown. Check LAN DNS port 53 now")
    if flush:
        require(row["State"]["ExitCode"] == 0, "Cannot confirm a clean query log flush")


def network(observe=False):
    import grp
    import pwd
    address = C.parse_conf(protected(ROOT / "lan.conf"))
    for lookup in (pwd.getpwuid, grp.getgrgid):
        try:
            lookup(10061)
        except KeyError:
            continue
        raise ValueError("LAN uid or gid 10061 belongs to a local account")
    require(int(run("docker", "version", "--format", "{{.Server.Version}}").split(".")[0]) >= 28,
            "Docker Engine 28 or newer is required")
    links = info("ip", "-j", "address", "show")
    C.resolver(run("resolvectl", "dns"), Path("/etc/resolv.conf").read_text(), {C.LINK},
               run("systemd-analyze", "cat-config", "systemd/resolved.conf"),
               run("resolvectl", "status", env={**os.environ, "LC_ALL": "C", "SYSTEMD_COLORS": "0"}))
    routes = info("ip", "-j", "-4", "route", "show", "table", "all")
    neigh = ("ip", "-j", "neigh", "show", "to", C.ROUTER, "dev", C.LINK)
    neighbours = info(*neigh)
    if not observe and (not neighbours or "lladdr" not in neighbours[0]):
        # Ordinary upstream traffic can populate the neighbour cache after a reboot.
        run("resolvectl", "query", "--cache=no", "example.com")
        neighbours = info(*neigh)
    identity = C.identity(address, links, routes, neighbours)
    ids = run("docker", "network", "ls", "-q", "--no-trunc").split()
    require(ids and all(re.fullmatch("[0-9a-f]{64}", i) for i in ids), "Cannot list Docker networks")
    rows = info("docker", "network", "inspect", *ids)
    require(sorted(ids) == sorted(n["Id"] for n in rows), "Incomplete Docker network inspection")
    C.networks(rows)
    require(sum(n["Name"] == C.NET for n in rows) <= 1, "Ambiguous bridge")
    run("bash", "-euo", "pipefail", "-c", 'source "$1"; lan_direct_check', "lan", str(HERE / "validate.sh"))
    C.firewall(info("nft", "-n", "-j", "list", "table", "ip", C.TABLE), address)
    for proto in ("-ltnH", "-lunH"):
        for line in run("ss", proto, "sport = :53").splitlines():
            local = line.split()[3].split("%")[0].removesuffix(":53")
            require(local == address or local in ("127.0.0.1", "127.0.0.53", "127.0.0.54")
                    or Y.tailnet(local), "Unintended DNS listener on " + local)
    return identity


def helper(write=False):
    return ["docker", "run", "--rm", "-i", "--network", "none", "--read-only", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges:true", "--user", USER,
            "-v", C.VOLUME + ":/data" + ("" if write else ":ro"), "--entrypoint", "sh", IMAGE, "-ec"]


def prepare(address):
    # Never import a live volume, work directory, client proof or grant.
    original = protected(ROOT / "AdGuardHome.yaml")
    Y.parse(original)
    candidate = run("awk", "-f", str(HERE / "seed-patch.awk"), str(HERE / "lan-seed.yaml"), "-",
                    data=original.encode())
    Y.check_lan(candidate)
    for resource, name in (("volume", C.VOLUME), ("network", C.NET)):
        require(name not in run("docker", resource, "ls", "--format", "{{.Name}}").split(),
                f"{name} already exists. Preserve it and review recovery first")
    require(current() is None, "LAN container already exists")
    require(not run("docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=" + C.PROJECT),
            "Project already exists")
    PROOF.unlink(missing_ok=True)
    run("docker", "compose", "--env-file", "/dev/null", "-p", C.PROJECT,
        "-f", str(HERE / "compose.lan.yml"), "-f", str(HERE / "compose.dns.yml"),
        "create", "--pull", "never", env={"PATH": os.environ["PATH"], "HOMELAB_ADGUARD_DNS_BIND": address})
    row = current()
    inspect_instance(row, address)
    run("docker", "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
        "--cap-add", "CHOWN", "--security-opt", "no-new-privileges:true", "--user", "0:0",
        "-v", C.VOLUME + ":/data", "--entrypoint", "sh", IMAGE, "-ec",
        'mkdir /data/conf /data/work; chown 10061:10061 /data /data/conf /data/work')
    run(*helper(True), "umask 077; set -C; cat > /data/conf/AdGuardHome.yaml", data=candidate.encode())
    print("LAN instance prepared privately. Commission it before use.")


def inspect_instance(row, address):
    require(row, "No LAN instance. Use --prepare-lan first")
    h, cfg = row["HostConfig"], row["Config"]
    C.bindings(h["PortBindings"], address)
    if row["State"]["Running"]:
        C.bindings(row["NetworkSettings"]["Ports"], address)
        require(row["NetworkSettings"]["Networks"][C.NET]["IPAddress"] == C.PRIVATE,
                "Unexpected live LAN container address")
    bridge, = info("docker", "network", "inspect", C.NET)
    C.networks([bridge])
    require(bridge["Name"] == C.NET, "Missing LAN bridge")
    mount, = row["Mounts"]
    require(mount["Type"] == "volume" and mount["Name"] == C.VOLUME and mount["Destination"] == "/data"
            and mount["RW"] and h["NetworkMode"] == C.NET and set(row["NetworkSettings"]["Networks"]) == {C.NET}
            and row["NetworkSettings"]["Networks"][C.NET]["IPAMConfig"]["IPv4Address"] == C.PRIVATE,
            "Changed LAN network or volume")
    volume, = info("docker", "volume", "inspect", C.VOLUME)
    require(volume["Labels"]["homelab.owner"] == C.OWNER and volume["Driver"] == "local"
            and not volume["Options"], "Untrusted volume")
    image, = info("docker", "image", "inspect", row["Image"])
    require(image["Config"]["Labels"]["homelab.base-digest"] == LABEL and cfg["User"] == USER
            and cfg["Cmd"] == ["--no-check-update", "-c", "/data/conf/AdGuardHome.yaml", "-w", "/data/work"]
            and cfg["Entrypoint"] == image["Config"]["Entrypoint"] and h["RestartPolicy"]["Name"] == "no"
            # Docker 29 leaves empty Sysctls (and may leave other empty lists) out of the inspect output.
            and not h["Privileged"] and not h.get("Devices") and not h.get("CapAdd") and not h.get("Sysctls")
            and h["CapDrop"] == ["ALL"] and "no-new-privileges:true" in h["SecurityOpt"],
            "Unexpected LAN image, user, command, restart policy or privileges")
    return volume


class NetworkChanged(ValueError):
    """A positively observed different network needs new owner approval."""


def volume_file(volume, name):
    # Inspect the local volume without starting even a helper during validation.
    flags = os.O_RDONLY | os.O_NOFOLLOW
    with contextlib.ExitStack() as stack:
        root = os.open(volume["Mountpoint"], flags | os.O_DIRECTORY)
        stack.callback(os.close, root)
        conf = os.open("conf", flags | os.O_DIRECTORY, dir_fd=root)
        stack.callback(os.close, conf)
        fd = os.open(name, flags | os.O_NONBLOCK, dir_fd=conf)
        stream = stack.enter_context(os.fdopen(fd, "rb"))
        meta = os.fstat(fd)
        require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1, "Unsafe LAN volume file")
        return stream.read().decode(), meta


def service_identity(row, volume):
    policy = Y.check_lan(volume_file(volume, "AdGuardHome.yaml")[0])
    policy["bindings"] = row["HostConfig"]["PortBindings"]
    canonical = json.dumps(policy, sort_keys=True, separators=(",", ":")).encode()
    firewall = protected(ROOT / "lan-guard.nft")
    require(firewall.strip(), "Missing LAN firewall policy")
    return dict(container=row["Id"], image=row["Image"], base=LABEL, volume=C.VOLUME,
                created=volume["CreatedAt"], policy=sha256(canonical).hexdigest(),
                firewall=sha256(firewall.encode()).hexdigest())


def generation(volume):
    marker, meta = volume_file(volume, ".lan-generation")
    require(re.fullmatch("[0-9a-f]{64}", marker), "Invalid LAN volume generation")
    return dict(marker=marker, inode=meta.st_ino, changed=meta.st_ctime_ns)


def gate(probe=False, observe=False):
    identity = network(observe=True) if observe else network()
    row = current()
    volume = inspect_instance(row, identity["address"])
    service = service_identity(row, volume)
    if not probe:
        proof = json.loads(protected(PROOF))
        require(proof.get("version") == 2, "LAN needs version 2 commissioning")
        if proof.get("network") != identity:
            raise NetworkChanged("Network identity changed. Review and commission again")
        service["generation"] = generation(volume)
        require(C.proof_ok(proof, identity, service), "LAN identity changed. Commission again")
    return identity, row, service, volume


def scan(nonce):
    # Stream all records only after a confirmed clean exit, including rotated logs.
    command = 'cd /data/work/data; test -f querylog.json; for f in querylog.json*; do cat "$f"; done'
    with subprocess.Popen([*helper(), command], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
        try:
            seen = Y.sources(proc.stdout, nonce)
            require(proc.wait(timeout=30) == 0, "Query log read failed")
            return seen
        finally:
            if proc.poll() is None:
                proc.kill()


def commission(identity, row, service, name, client):
    require(re.fullmatch("[a-z][a-z0-9-]{0,31}", name) and C.host(client) != identity["address"],
            "Use a device name and its own LAN address")
    require(not row["State"]["Running"], "Use --stop-lan before commissioning")
    PROOF.unlink(missing_ok=True)
    cid = row["Id"]
    nonce = secrets.token_hex(6)
    run("docker", "start", cid)
    active = current()
    require(active["Id"] == cid and active["State"]["Running"], "Probe instance changed")
    inspect_instance(active, identity["address"])
    print(f"From {name} only, run nslookup {nonce}.adguard-check.invalid {identity['address']}", flush=True)
    for _ in range(30):
        time.sleep(10)
        require(network() == identity, "Network changed during commissioning")
        recent = run(*helper(), 'f=/data/work/data/querylog.json; if [ -f "$f" ]; then tail -n 2000 "$f"; fi')
        if nonce in recent.lower():
            break
    stop(cid, flush=True)
    require(scan(nonce) == {client}, "Missing, mixed or masked source. Never allow the Docker gateway")
    observed, same, final, volume = gate(probe=True)
    require(observed == identity and same["Id"] == cid, "LAN instance changed")
    require(service == final, "LAN policy changed during commissioning")
    marker = secrets.token_hex(32)
    run(*helper(True), "cd /data/conf; umask 077; set -C; cat > .lan-new; mv -fT .lan-new .lan-generation",
        data=marker.encode())
    service["generation"] = generation(volume)
    require(service["generation"]["marker"] == marker, "Cannot verify LAN generation")
    save(PROOF, dict(version=2, network=identity, service=service, name=name, client=client,
                     nonce=nonce, checked=int(time.time())))


def validate():
    row = current()
    if not os.path.lexists(ROOT / "lan.conf") or PAUSE.exists():
        require(not row or not row["State"]["Running"], "LAN disabled or paused but still running")
        print("PAUSED" if os.path.lexists(ROOT / "lan.conf") else "OFF")
        raise SystemExit(1)
    pending = not os.path.lexists(PROOF) or json.loads(protected(PROOF)).get("version") == 1
    _, row, _, _ = gate(probe=pending, observe=True)
    state = row["State"]
    if pending:
        require(not state["Running"], "Uncommissioned LAN instance running")
        print("NOT COMMISSIONED")
        raise SystemExit(1)
    require(state["Running"] and state["Status"] == "running", "LAN unexpectedly stopped")
    health = state["Health"]["Status"]
    if health == "starting":
        print("NOT READY")
        raise SystemExit(1)
    require(health == "healthy", "LAN unhealthy or health unknown")
    print("OK")


def manage(mode, args):
    if mode == "--validate-lan":
        return validate()
    if mode == "--stop-lan":
        save(PAUSE, True)
    if mode == "--stop-lan" or not os.path.lexists(ROOT / "lan.conf") or (mode == "--health" and PAUSE.exists()):
        if mode not in ("--health", "--stop-lan"):
            raise ValueError("LAN mode is off. Review lan.conf first")
        row = current()
        if row and row["State"]["Running"]:
            stop(row["Id"])
        print("LAN off or paused")
        return
    if mode == "--prepare-lan":
        prepare(network()["address"])
    probe = mode in ("--prepare-lan", "--check-clients-lan")
    identity, row, service, _ = gate(probe)
    if not row["State"]["Running"]:
        # Verify effective host resolution without using AdGuard or a cached reply.
        run("resolvectl", "query", "--cache=no", "example.com")
        checked, same, policy, _ = gate(probe)
        require(checked == identity and same["Id"] == row["Id"] and policy == service
                and not same["State"]["Running"], "LAN changed during host DNS test")
    if mode == "--prepare-lan":
        return
    if probe:
        commission(identity, row, service, *args)
        identity, row, _, _ = gate()
    if not row["State"]["Running"]:
        run("docker", "start", row["Id"])
    after, running, _, _ = gate()
    require(after == identity and running["Id"] == row["Id"] and running["State"]["Running"],
            "LAN changed during start")
    if running["State"]["Health"]["Status"] == "unhealthy":
        raise ValueError("LAN container unhealthy")
    if mode == "--health" and row["State"]["Running"]:
        # A temporary upstream outage must not turn a working cache into an outage too.
        try:
            run("docker", "exec", row["Id"], "nslookup", "-port=5353", "example.com", "127.0.0.1")
        except (ValueError, subprocess.TimeoutExpired):
            print("WARNING: LAN lookup failed. Check upstream DNS and the client test.", file=sys.stderr)
    if mode in ("--start-lan", "--check-clients-lan"):
        PAUSE.unlink(missing_ok=True)
    print("LAN DNS running on " + identity["address"])


def supervise(mode, args):
    # Preserve a verified immutable id across failed lookups and interrupted probes.
    if mode in ("--validate-lan", "--prepare-lan"):
        return manage(mode, args)
    before = current()
    if mode == "--check-clients-lan":
        require(before and not before["State"]["Running"], "Prepare or pause LAN before commissioning")
    try:
        manage(mode, args)
    except BaseException as failure:
        try:
            if before:
                stop(before["Id"])
            else:
                row = current()
                if row and row["State"]["Running"]:
                    stop(row["Id"])
        except Exception:
            print("WARNING: LAN state unknown. Check Docker and port 53 now.", file=sys.stderr)
        if isinstance(failure, NetworkChanged):
            PROOF.unlink(missing_ok=True)
        raise


def main(mode, *args):
    import fcntl
    require(os.geteuid() == 0, "LAN checks need root")
    os.umask(0o077)
    if not os.path.lexists(ROOT) and mode == "--validate-lan":
        return validate()
    if mode in ("--health", "--stop-lan"):
        # Even a removed or mis-permissioned state directory must withdraw LAN DNS.
        try:
            st = ROOT.lstat()
            require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o700,
                    "Unsafe LAN state directory")
        except (OSError, ValueError):
            row = current()
            if row and row["State"]["Running"]:
                stop(row["Id"])
            if not os.path.lexists(ROOT):
                print("LAN off")
                return
            raise
    st = ROOT.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o700,
            "LAN state must be a root-owned directory, mode 0700")
    if mode == "--listener":
        row = current()
        require(row and row["State"]["Running"], "No active LAN listener")
        address = C.host(row["HostConfig"]["PortBindings"]["5353/tcp"][0]["HostIp"])
        C.bindings(row["HostConfig"]["PortBindings"], address)
        C.bindings(row["NetworkSettings"]["Ports"], address)
        print(address)
        return
    require(mode in ("--validate-lan", "--prepare-lan", "--health", "--start-lan", "--stop-lan",
                     "--check-clients-lan") and len(args) == (2 if mode == "--check-clients-lan" else 0),
            "Use --check-clients-lan NAME ADDRESS or one LAN option")
    # Lock the private directory itself, including during read-only validation.
    with contextlib.ExitStack() as stack:
        lock = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, lock)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if mode == "--health":
                print("LAN maintenance in progress. Retrying next minute.")
                return
            raise ValueError("Another LAN operation is in progress")
        supervise(mode, args)


if __name__ == "__main__":
    def interrupt(*_):
        raise InterruptedError("LAN operation interrupted")

    for sig in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, interrupt)
    prefix = "FAIL" if sys.argv[1:2] == ["--validate-lan"] else "LAN warning"
    try:
        main(*sys.argv[1:])
    except (ValueError, Y.Bad, OSError, subprocess.TimeoutExpired) as error:
        sys.exit(f"{prefix} - {error}")
    except Exception as error:
        sys.exit(prefix + " - incomplete or unexpected data (" + type(error).__name__ + ")")
