# install.sh builds this image and runs AdGuard from it (the stock image will not start with every capability dropped).
# It is the pinned upstream image with ONE change: the AdGuardHome binary is rewritten as a plain
# new file, so it no longer carries the file capability (security.capability, cap_net_bind_service=eip) the upstream build
# set on it, which is what stops the stock image starting with every capability dropped ("exec ...: operation not
# permitted"). A COPY does NOT do this: BuildKit keeps the capability across a COPY, which was tried on Docker Desktop
# 29.10.1 and left the binary failing the same way. Reading the file with cat and writing a new one drops it. Nothing is
# installed from a package repository; there are no other inputs.
# The upstream digest below must equal the one in ../compose.yml (a test checks it).
FROM adguard/adguardhome:v1.0.1@sha256:53ab56791bd418ba6675f8a57ff48e4c24333cfe01dd522af9373d33527ce54d
LABEL homelab.base-digest="sha256:53ab56791bd418ba6675f8a57ff48e4c24333cfe01dd522af9373d33527ce54d"
RUN cat /opt/adguardhome/AdGuardHome > /opt/adguardhome/AdGuardHome.new && chmod 0755 /opt/adguardhome/AdGuardHome.new && mv -f /opt/adguardhome/AdGuardHome.new /opt/adguardhome/AdGuardHome
