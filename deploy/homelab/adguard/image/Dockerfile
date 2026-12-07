# FALLBACK, NOT RUN. Use it only if the stock image will not start with every capability dropped (INTEGRATION-CHECKLIST.md,
# "If it will not start"). It is the pinned upstream image with ONE change: the AdGuardHome binary is copied into a
# fresh layer, and a COPY does not carry the file capability (security.capability) the upstream build set on it, so the
# binary no longer asks for NET_BIND_SERVICE. Nothing is installed from a package repository; there are no other inputs.
# The upstream digest below must equal the one in ../compose.yml (a test checks it).
FROM adguard/adguardhome:v1.0.1@sha256:53ab56791bd418ba6675f8a57ff48e4c24333cfe01dd522af9373d33527ce54d AS upstream
FROM adguard/adguardhome:v1.0.1@sha256:53ab56791bd418ba6675f8a57ff48e4c24333cfe01dd522af9373d33527ce54d
COPY --from=upstream --chmod=0755 /opt/adguardhome/AdGuardHome /opt/adguardhome/AdGuardHome
