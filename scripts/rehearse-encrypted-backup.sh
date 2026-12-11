#!/usr/bin/env bash
# Real-Docker rehearsal of deploy/volume-backup.sh and deploy/volume-restore.sh with encryption, on a developer PC.
# Uses only throwaway volumes named hlrehearse-<pid>-*, a small local helper image, and a temp folder; removes only those.
#   MC_HELPER_IMAGE=alpine:3.20 bash scripts/rehearse-encrypted-backup.sh
# Prints PASS/FAIL lines. Never run on the Lenovo; never touches any other volume.
set -uo pipefail
export MSYS_NO_PATHCONV=1 MC_HELPER_IMAGE=${MC_HELPER_IMAGE:-alpine:3.20}
repo=$(cd "$(dirname "$0")/.." && pwd)
id="hlrehearse-$$"; SRC="$id-src"; DST="$id-restored"; T=$(mktemp -d); fails=0
mkdir -p "$T/keys" "$T/bk"
pass() { echo "PASS: $*"; }; fail() { echo "FAIL: $*"; fails=$((fails+1)); }
cleanup() { docker volume rm "$SRC" "$DST" "$id-wrong" "$id-tamper" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
umask 077
win() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf %s "$1"; fi; } # native Windows openssl needs C:/ paths
printf 'rehearsal-%s-passphrase\n' "$$" > "$T/keys/pass.txt"; chmod 600 "$T/keys/pass.txt"
printf 'wrong-%s-passphrase-x\n' "$$" > "$T/keys/wrong.txt"; chmod 600 "$T/keys/wrong.txt"
docker volume create "$SRC" >/dev/null
docker run --rm -v "$SRC":/data "$MC_HELPER_IMAGE" sh -c 'echo real-data-marker > /data/db.txt; echo k > /data/companion-host.key; mkdir /data/sub; echo n > /data/sub/n.txt; chown -R 1000:1000 /data'
export MC_DATA_VOLUME="$SRC" MC_BACKUP_PASSPHRASE_FILE="$(win "$T/keys/pass.txt")"
out=$(bash "$repo/deploy/volume-backup.sh" "$T/bk" 2>&1) && pass "encrypted backup made" || { fail "backup: $out"; exit 1; }
enc=$(ls "$T"/bk/*.tgz.enc); ls "$T"/bk | grep -q '\.tgz$\|\.partial' && fail "plain or partial file left" || pass "no plain archive or partial file on disk"
grep -q real-data-marker "$enc" && fail "plaintext visible in backup" || pass "plaintext not visible in the backup file"
grep -q "$(cat "$T/keys/pass.txt")" <<<"$out" && fail "passphrase printed" || pass "passphrase not printed"
vols_before=$(docker volume ls -q | sort | md5sum)
MC_BACKUP_PASSPHRASE_FILE="$(win "$T/keys/wrong.txt")" bash "$repo/deploy/volume-restore.sh" "$enc" "$id-wrong" >/dev/null 2>&1 && fail "wrong key restored" || pass "wrong passphrase refused"
[ "$(docker volume ls -q | sort | md5sum)" = "$vols_before" ] && pass "wrong passphrase wrote nothing (no volume created)" || fail "wrong passphrase created a volume"
cp "$enc" "$T/bk/tampered.tgz.enc"; t="$T/bk/tampered.tgz.enc"
sz=$(stat -c %s "$t"); printf '\xff' | dd of="$t" bs=1 seek=$((sz/2)) conv=notrunc 2>/dev/null
(cd "$T/bk" && sha256sum tampered.tgz.enc > tampered.tgz.enc.sha256)
tout=$(bash "$repo/deploy/volume-restore.sh" "$t" "$id-tamper" 2>&1); case "$tout" in *"authentication failed"*) pass "tampered file failed authentication (checksum file re-made to match)";; *) fail "tamper not caught by MAC: $tout";; esac
[ "$(docker volume ls -q | sort | md5sum)" = "$vols_before" ] && pass "tamper test wrote nothing" || fail "tamper test created a volume"
bash "$repo/deploy/volume-restore.sh" "$enc" "$SRC" >/dev/null 2>&1 && fail "restore onto the source volume succeeded" || pass "restore onto the source volume refused"
cp "$T/keys/pass.txt" "$T/bk/pass.txt"
MC_BACKUP_PASSPHRASE_FILE="$(win "$T/bk/pass.txt")" bash "$repo/deploy/volume-backup.sh" "$T/bk" >/dev/null 2>&1 && fail "key inside destination accepted" || pass "passphrase file inside the backup folder refused"
bash "$repo/deploy/volume-restore.sh" "$enc" "$DST" >/dev/null 2>&1 && pass "restore into a fresh volume" || fail "good restore failed"
got=$(docker run --rm -v "$DST":/data:ro "$MC_HELPER_IMAGE" sh -c 'cat /data/db.txt /data/sub/n.txt; stat -c "%u %g" /data/db.txt; ls /data/companion-host.key 2>&1 | head -1')
echo "$got" | grep -q real-data-marker && pass "restored file content matches" || fail "content differs: $got"
echo "$got" | grep -q '^1000 1000' && pass "files owned by 1000:1000" || fail "owner: $got"
echo "$got" | grep -q 'No such file' && pass "companion-host.key excluded from the backup" || fail "companion key was backed up"
docker run --rm -v "$SRC":/data:ro "$MC_HELPER_IMAGE" cat /data/db.txt | grep -q real-data-marker && pass "source volume untouched" || fail "source changed"
echo "failures: $fails"; exit "$fails"
