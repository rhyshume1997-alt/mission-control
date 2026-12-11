#!/usr/bin/env bash
# Isolated rehearsal of the household-VPN-gateway design (docs/homelab/NETWORK.md section 7) with real Docker and the real kernel
# WireGuard on a developer PC. Everything is throwaway and internal: three Docker networks with no route out (the LAN one has masquerade off), five containers,
# a local tools image. It proves the gateway logic (routing through the tunnel, kill switch, no fallback) with a stand-in provider.
# It does NOT prove DNS leak handling, IPv6 handling, a real provider, MTU behaviour, or anything about the home network or router.
# Removes only what it created (names hlwg-*).   Usage: bash scripts/rehearse-wireguard-gateway.sh
set -uo pipefail
export MSYS_NO_PATHCONV=1
P=hlwg; fails=0; T=$(mktemp -d)
pass() { echo "PASS: $*"; }; fail() { echo "FAIL: $*"; fails=$((fails+1)); }
cleanup() { docker rm -f $P-prov $P-gw $P-leak $P-client >/dev/null 2>&1; docker network rm $P-lan $P-up $P-isp >/dev/null 2>&1; docker rmi $P-tools >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
# apk over http: on a PC whose antivirus re-signs TLS, https fails; apk still verifies each package signature.
printf 'FROM alpine:3.20\nRUN sed -i 's/https:/http:/' /etc/apk/repositories && apk add --no-cache wireguard-tools nftables iproute2 curl busybox-extras\n' > "$T/Dockerfile"
docker build -q -t $P-tools "$(command -v cygpath >/dev/null && cygpath -m "$T" || echo "$T")" >/dev/null || { echo "FAIL: could not build the local tools image (needs the Alpine package mirror once)"; exit 1; }
# The LAN bridge is not --internal: Docker drops packets from an internal bridge to any address outside its subnet (host rule), which
# would stop a client using a gateway container at all. Masquerade is off, so even Docker's own gateway could not NAT it to the internet.
docker network create -o com.docker.network.bridge.enable_ip_masquerade=false --subnet 10.77.1.0/24 $P-lan >/dev/null
docker network create --internal --subnet 10.77.2.0/24 $P-up >/dev/null
docker network create --internal --subnet 10.77.3.0/24 $P-isp >/dev/null
run() { docker run -d --name "$1" --memory 64m --cap-add NET_ADMIN --network "$2" --ip "$3" "${@:4}" $P-tools sleep 600 >/dev/null; }
run $P-prov $P-up 10.77.2.10 --sysctl net.ipv4.ip_forward=1
run $P-leak $P-isp 10.77.3.10
run $P-gw $P-lan 10.77.1.2 --sysctl net.ipv4.ip_forward=1
docker network connect --ip 10.77.2.2 $P-up $P-gw; docker network connect --ip 10.77.3.2 $P-isp $P-gw
run $P-client $P-lan 10.77.1.3
docker exec $P-client sh -c 'ip route replace default via 10.77.1.2'
# Keys are made inside the containers and never printed.
kp() { docker exec $P-prov sh -c 'umask 077; wg genkey > /k; wg pubkey < /k'; }
GWPUB=$(docker exec $P-gw sh -c 'umask 077; wg genkey > /k; wg pubkey < /k'); PROVPUB=$(kp)
docker exec $P-prov sh -c "ip link add wg0 type wireguard && ip addr add 10.99.0.1/24 dev wg0 && wg set wg0 listen-port 51820 private-key /k peer $GWPUB allowed-ips 10.99.0.2/32 && ip link set wg0 up"
docker exec $P-gw sh -c "ip link add wg0 type wireguard && ip addr add 10.99.0.2/24 dev wg0 && wg set wg0 private-key /k peer $PROVPUB endpoint 10.77.2.10:51820 allowed-ips 10.99.0.0/24 persistent-keepalive 5 && ip link set wg0 up"
# Provider side: a page only reachable through the tunnel. Leak side: a page that must never be reached from the client.
docker exec -d $P-prov sh -c 'mkdir -p /w && echo VIA-VPN > /w/index.html && busybox-extras httpd -f -p 10.99.0.1:8080 -h /w'
docker exec -d $P-leak sh -c 'mkdir -p /w && echo LEAKED > /w/index.html && busybox-extras httpd -f -p 8080 -h /w'
# The gateway firewall from NETWORK.md 7.4: forward policy DROP; only lan -> wg0 (and replies); masquerade on wg0; nothing lan -> isp.
docker exec $P-gw sh -c '
nft add table inet gw
nft add chain inet gw forward "{ type filter hook forward priority 0; policy drop; }"
nft add rule inet gw forward iifname eth0 ip saddr 10.77.1.3 oifname wg0 accept
nft add rule inet gw forward iifname wg0 oifname eth0 ct state established,related accept
nft add table ip gwnat
nft add chain ip gwnat post "{ type nat hook postrouting priority 100; }"
nft add rule ip gwnat post oifname wg0 masquerade'
sleep 6
fetch() { docker exec $P-client curl -s -m 4 "$1" 2>/dev/null; }
# Positive controls, so a "cannot reach" below means blocked, not "nothing is listening":
[ "$(docker exec $P-gw curl -s -m 4 http://10.77.3.10:8080)" = "LEAKED" ] && pass "control: the ISP-side page is served and reachable from the gateway itself" || fail "control: ISP-side page not served"
[ "$(docker exec $P-gw curl -s -m 4 http://10.99.0.1:8080)" = "VIA-VPN" ] && pass "control: the tunnel-side page is served and reachable from the gateway through wg0" || fail "control: tunnel-side page not served"
docker exec $P-gw wg show wg0 latest-handshakes | grep -qv ' 0$' && pass "tunnel up: handshake seen" || fail "no handshake"
[ "$(fetch http://10.99.0.1:8080)" = "VIA-VPN" ] && pass "client reaches the provider side through the gateway and tunnel" || fail "client could not reach the tunnel side"
[ -z "$(fetch http://10.77.3.10:8080)" ] && pass "client cannot reach the home-ISP side directly (no lan -> isp forward)" || fail "LEAK: client reached the ISP side"
docker exec $P-gw ip link set wg0 down
sleep 2
[ -z "$(fetch http://10.99.0.1:8080)" ] && pass "kill switch: tunnel down, client loses the tunnel path" || fail "tunnel down but client still reached it"
[ -z "$(fetch http://10.77.3.10:8080)" ] && pass "kill switch: tunnel down, still no fallback to the ISP side" || fail "LEAK after tunnel down"
docker exec $P-gw ip link set wg0 up
sleep 8
[ "$(fetch http://10.99.0.1:8080)" = "VIA-VPN" ] && pass "failover: tunnel restored, traffic resumes with no change on the client" || fail "did not resume"
docker exec $P-gw nft list ruleset | grep -q 'policy drop' && pass "forward policy is drop (covers IPv4 and IPv6 in the inet table)" || fail "no drop policy"
echo "NOT TESTED here: DNS leak handling, IPv6 traffic, MTU/MSS, a real provider, the router, per-device DHCP/gateway changes."
echo "failures: $fails"; exit "$fails"
