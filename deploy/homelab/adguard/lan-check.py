"""Pure checks for this installation. No command execution or host changes."""
import ipaddress
import re

LAN = ipaddress.ip_network("192.168.1.0/24")
ROUTER = "192.168.1.1"
LINK = "wlp2s0"
BRIDGE = "172.30.53.0/29"
PRIVATE = "172.30.53.2"
NET = "adguard-lan-private"
VOLUME = "adguard-lan-data"
OWNER = "mission-control-adguard-lan"
NAME = "adguard-lan-dns"
PROJECT = "adguard-lan"
TABLE = "adguard_lan"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def host(value):
    ip = ipaddress.IPv4Address(value)
    require(ip in LAN and 2 <= int(ip) % 256 <= 254, "Use a LAN host address from .2 to .254")
    return value


def parse_conf(text):
    m = re.fullmatch(r"interface=wlp2s0\naddress=([0-9.]+)\nsubnet=192\.168\.1\.0/24\n?", text)
    require(m, "Invalid lan.conf. Only wlp2s0 and 192.168.1.0/24 are approved")
    return host(m[1])


def mac(value):
    require(re.fullmatch("[0-9a-f]{2}(:[0-9a-f]{2}){5}", value)
            and not int(value[:2], 16) & 1 and value != "00:00:00:00:00:00", "Invalid MAC address")
    return value


def identity(address, links, routes, neighbours):
    require(links and routes and neighbours, "Incomplete Wi-Fi, route or router information")
    link, = [row for row in links if row["ifname"] == LINK]
    require(link["operstate"] == "UP" and "LOWER_UP" in link["flags"], "Wi-Fi is down")
    local = [(row["ifname"], item["local"], item["prefixlen"]) for row in links
             for item in row["addr_info"] if item["family"] == "inet"
             and ipaddress.IPv4Address(item["local"]) in LAN]
    require(local == [(LINK, address, 24)], "Reserved address missing or ambiguous")
    connected = defaults = 0
    for r in routes:
        dst = r["dst"]
        if dst in ("default", "0.0.0.0/0"):
            require(r.get("dev") == LINK and r.get("gateway") == ROUTER
                    and r.get("table", "main") == "main", "Unexpected default route")
            defaults += 1
            continue
        target = ipaddress.IPv4Network(dst)
        if target.overlaps(ipaddress.IPv4Network(BRIDGE)):
            require(r.get("dev", "").startswith("br-") and target.subnet_of(ipaddress.IPv4Network(BRIDGE)),
                    "A route conflicts with the private DNS bridge")
        if not target.overlaps(LAN):
            continue
        require(r.get("dev") == LINK and "gateway" not in r and "nexthops" not in r,
                "Another route overlaps the household network")
        if r.get("table") == "local":
            require((r["type"], dst) in {("local", address), ("broadcast", str(LAN.broadcast_address)),
                                        ("broadcast", str(LAN.network_address))}, "Unexpected local route")
            continue
        require(r.get("table", "main") == "main" and r.get("scope") == "link"
                and r.get("type", "unicast") == "unicast", "Conflicting LAN route")
        if dst == ROUTER:  # networkd's on-link DHCP gateway route
            continue
        require(dst == str(LAN) and r.get("prefsrc", address) == address, "Unexpected LAN route")
        connected += 1
    require(connected == defaults == 1, "Missing or duplicate LAN or default route")
    router, = neighbours
    # `ip -j neigh show ... dev wlp2s0` omits "dev" because the query already filters on it.
    require(router["dst"] == ROUTER and router.get("dev", LINK) == LINK
            and set(router["state"]) <= {"REACHABLE", "STALE", "DELAY", "PROBE", "PERMANENT"}
            and router["state"], "Router is unavailable")
    return dict(interface=LINK, address=address, subnet=str(LAN), mac=mac(link["address"]),
                hardware_mac=mac(link.get("permaddr", link["address"])),
                router=ROUTER, router_mac=mac(router["lladdr"]))


def networks(rows):
    require(rows, "Cannot establish Docker networks")
    for row in rows:
        pools = row["IPAM"]["Config"] or []
        if row["Driver"] not in ("host", "null"):
            require(pools, "Unreadable Docker address pool")
        for pool in pools:
            subnet = ipaddress.ip_network(pool["Subnet"])
            require(not subnet.overlaps(LAN), "Docker overlaps the LAN")
            if row["Name"] != NET:
                require(not subnet.overlaps(ipaddress.IPv4Network(BRIDGE)), "Docker bridge collision")
            for value in [pool.get("Gateway"), *(pool.get("AuxiliaryAddresses") or {}).values()]:
                if value:
                    require(ipaddress.ip_address(value) not in LAN, "Docker uses a LAN address")
        if row["Name"] == NET:
            require(row["Driver"] == "bridge" and not row["EnableIPv6"]
                    and row["Labels"]["homelab.owner"] == OWNER
                    # Docker 29 adds an empty "IPRange"; any non-empty extra key still fails.
                    and [{k: v for k, v in p.items() if v} for p in pools] == [{"Subnet": BRIDGE, "Gateway": "172.30.53.1"}]
                    and all(c["Name"] == NAME for c in (row["Containers"] or {}).values()),
                    "Unexpected LAN bridge or another container shares it")


def fallback(config, status, approved):
    # cat-config shows the main file and the selected drop-ins in load order.
    configured = []
    section = None
    for raw in config.splitlines():
        line = raw.strip()
        if not line or line.startswith(("#", ";")):
            continue
        require(not line.endswith("\\") and not line.startswith(".include"), "Ambiguous resolver configuration")
        if line.startswith("["):
            section = line
        elif line.lower().startswith("fallbackdns"):
            key, sep, value = line.partition("=")
            require(section == "[Resolve]" and sep and key.strip() == "FallbackDNS", "Invalid FallbackDNS")
            if not value.strip():
                configured.clear()
            else:
                configured.extend(value.split())
    require(configured and set(configured) <= approved, "Missing or unsafe configured FallbackDNS")
    lines = status.splitlines()
    require(lines and lines[0].strip() == "Global", "Missing global resolver status")
    rows = [i for i, line in enumerate(lines) if "Fallback DNS Servers" in line]
    require(len(rows) == 1, "Missing or ambiguous live fallback DNS")
    i = rows[0]
    label, sep, value = lines[i].partition(":")
    require(sep and label.strip() == "Fallback DNS Servers" and
            not any(line.lstrip().startswith("Link ") for line in lines[:i]), "Missing global fallback DNS")
    live = value.split()
    for line in lines[i+1:]:
        if not line.strip() or line.lstrip().startswith("Link ") or re.match(r"\s*[A-Za-z ]+:\s", line):
            break
        live.extend(line.split())
    require(live == configured, "Live fallback DNS differs from the reviewed configuration")


def resolver(dns, conf, interfaces, config, status):
    # An allowlist also excludes the router's global IPv6 address and DNS relays.
    approved = {"9.9.9.9", "1.1.1.1"}
    fallback(config, status, approved)
    seen = set()
    external = False
    for line in dns.splitlines():
        m = re.fullmatch(r"(Global|Link [0-9]+ \(([^)]+)\)):\s*(.*)", line)
        require(m and (m[2] or m[1]) not in seen, "Cannot read all effective resolver settings")
        seen.add(m[2] or m[1])
        for server in m[3].split():
            if server == "127.0.0.53":
                continue
            require(server in approved, "Possible DNS loop via " + server +
                    ". Remove local, router, Tailscale and other unreviewed DNS servers on every link and globally")
            external = True
    require({"Global", LINK} <= seen and external and interfaces <= seen, "Missing link or independent upstream DNS")
    servers = []
    for line in conf.splitlines():
        parts = line.split()
        if parts and parts[0] == "nameserver":
            servers.append(parts[1])
    require(servers and set(servers) <= approved | {"127.0.0.53"}, "Host DNS may bypass the independent resolver")


def matches(field, op, value):
    protocol, key = field.split()
    left = {"meta": {"key": key}} if protocol == "meta" else {"payload": {"protocol": protocol, "field": key}}
    return {"match": {"op": op, "left": left, "right": value}}


def rules(address):
    for proto in ("tcp", "udp"):
        for field, op, value in [
            ("meta iifname", "!=", LINK),
            ("ip saddr", "!=", {"prefix": {"addr": str(LAN.network_address), "len": 24}}),
            ("ip saddr", "==", ROUTER),
        ]:
            yield [matches("ip daddr", "==", address), matches(field, op, value),
                   matches(proto + " dport", "==", 53), {"drop": None}]
        yield [matches("ip daddr", "==", PRIVATE), matches(proto + " dport", "==", 5353), {"drop": None}]


def firewall(document, address):
    # Exact kernel JSON, not a substring or a record of an earlier installation.
    objects = [o for o in document["nftables"] if "metainfo" not in o]
    table, chain, *entries = objects
    for obj in objects:
        item, = obj.values()
        require(item["family"] == "ip" and item.get("table", item.get("name")) == TABLE
                and not item.get("flags"), "Unexpected or inactive firewall table")
    require("table" in table and "chain" in chain, "Missing LAN guard")
    c = chain["chain"]
    require((c["name"], c["type"], c["hook"], c["prio"], c["policy"]) ==
            ("guard", "filter", "prerouting", -150, "accept"), "Wrong LAN guard hook")
    require(all(e["rule"]["chain"] == "guard" for e in entries)
            and [e["rule"]["expr"] for e in entries] == list(rules(address)),
            "Missing or changed LAN guard rules")


def proof_ok(proof, network, service):
    return (isinstance(proof, dict)
            and set(proof) == {"network", "service", "version", "checked", "client", "name", "nonce"}
            and type(proof["version"]) is int
            and proof.get("network") == network and proof.get("service") == service
            and proof.get("version") == 2 and type(proof.get("checked")) is int and proof["checked"] > 0
            and re.fullmatch("[a-z][a-z0-9-]{0,31}", proof["name"])
            and re.fullmatch("[a-f0-9]{12}", proof["nonce"])
            and host(proof["client"]) != network["address"])


def bindings(ports, address):
    expected = {f"5353/{proto}": [{"HostIp": address, "HostPort": "53"}] for proto in ("tcp", "udp")}
    require({key: value for key, value in ports.items() if value is not None} == expected,
            "Unexpected DNS, IPv6 or admin publication")
