#!/usr/bin/env bash
# Real-Docker rehearsal of deploy/homelab/backup/restic-*.sh with throwaway volumes (hlrestic-<pid>-*), a temp repository folder and the
# pinned restic image. Removes only what it made.   Usage: bash scripts/rehearse-restic-backup.sh
set -uo pipefail
export MSYS_NO_PATHCONV=1
repo_root=$(cd "$(dirname "$0")/.." && pwd); B="$repo_root/deploy/homelab/backup"
id="hlrestic-$$"; SRC="$id-n8n"; SRC2="$id-kuma"; T=$(mktemp -d); fails=0
win() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf %s "$1"; fi; }
pass() { echo "PASS: $*"; }; fail() { echo "FAIL: $*"; fails=$((fails+1)); }
cleanup() { docker volume rm "$SRC" "$SRC2" "$id-restored" "$id-wrongkey" "$id-damaged" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT; umask 077
mkdir -p "$T/keys" "$T/repo"; printf 'restic-%s-passphrase\n' "$$" > "$T/keys/pw"; printf 'wrong-%s-passphrase-x\n' "$$" > "$T/keys/wrong"
chmod 600 "$T/keys/pw" "$T/keys/wrong"
REPO=$(win "$T/repo"); PW=$(win "$T/keys/pw"); WRONG=$(win "$T/keys/wrong")
docker volume create "$SRC" >/dev/null; docker volume create "$SRC2" >/dev/null
docker run --rm -v "$SRC":/d -v "$SRC2":/e alpine:3.20 sh -c 'echo workflow-v1 > /d/db.sqlite; mkdir /d/sub; echo k > /d/sub/key; chown -R 10050:10050 /d; chmod 600 /d/db.sqlite; echo monitor > /e/kuma.db; chown -R 1000:1000 /e'
export HOMELAB_RESTIC_PASSWORD_FILE="$PW"
out=$(bash "$B/restic-backup.sh" "$REPO" "$SRC" "$SRC2" 2>&1) && pass "first snapshot" || { fail "backup: $out"; exit 1; }
docker run --rm -v "$SRC":/d alpine:3.20 sh -c 'echo workflow-v2 > /d/db.sqlite' 
bash "$B/restic-backup.sh" "$REPO" "$SRC" "$SRC2" >/dev/null 2>&1 && pass "second snapshot added (versioned)" || fail "second backup"
n=$(docker run --rm -v "$REPO":/repo -v "$PW":/pw:ro -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD_FILE=/pw -e RESTIC_CACHE_DIR=/tmp/c restic/restic:0.20.0 snapshots --json 2>/dev/null | grep -o '"short_id"' | wc -l)
[ "$n" -eq 2 ] && pass "two snapshots kept, none deleted" || fail "snapshots: $n"
grep -rl "workflow-v1" "$T/repo" >/dev/null 2>&1 && fail "plaintext found in the repository" || pass "no plaintext in the repository folder"
bash "$B/restic-backup.sh" --check "$REPO" >/dev/null 2>&1 && pass "repository check (read all data) passed" || fail "check failed"
HOMELAB_RESTIC_PASSWORD_FILE="$WRONG" bash "$B/restic-restore.sh" "$REPO" latest "$SRC" "$id-wrongkey" >/dev/null 2>&1 && fail "wrong key restored" || pass "wrong password refused"
docker volume inspect "$id-wrongkey" >/dev/null 2>&1 && fail "wrong key created a volume" || pass "wrong password created no volume"
bash "$B/restic-restore.sh" "$REPO" latest "$SRC" "$SRC" >/dev/null 2>&1 && fail "restore onto the source accepted" || pass "restore onto the source volume refused"
bash "$B/restic-restore.sh" "$REPO" latest "$SRC" n8n_n8n-data >/dev/null 2>&1 && fail "restore onto a live service volume accepted" || pass "restore onto a live service volume name refused"
bash "$B/restic-restore.sh" "$REPO" latest "$SRC" "$SRC2" >/dev/null 2>&1 && fail "restore onto an existing volume accepted" || pass "restore onto an existing volume refused"
cp "$T/keys/pw" "$T/repo/pw"; HOMELAB_RESTIC_PASSWORD_FILE="$(win "$T/repo/pw")" bash "$B/restic-backup.sh" "$REPO" "$SRC" >/dev/null 2>&1 && fail "password inside repo accepted" || pass "password file inside the repository folder refused"
out=$(bash "$B/restic-restore.sh" "$REPO" latest "$SRC" "$id-restored" 2>&1) && pass "restore into a fresh volume" || fail "restore: $out"
got=$(docker run --rm -v "$id-restored":/r:ro alpine:3.20 sh -c 'cat /r/db.sqlite /r/sub/key; stat -c "%u:%g %a" /r/db.sqlite; ls /r')
echo "$got" | grep -q workflow-v2 && pass "restored the latest version of the file" || fail "content: $got"
echo "$got" | grep -q RESTORE-INCOMPLETE && fail "the incomplete-restore marker was left after a good restore" || pass "no incomplete-restore marker after a complete restore"
echo "$got" | grep -q '10050:10050 600' && pass "owner and mode kept (10050:10050, 600)" || fail "owner/mode: $got"
docker run --rm -v "$SRC":/d:ro alpine:3.20 cat /d/db.sqlite | grep -q workflow-v2 && pass "source volume untouched" || fail "source changed"
# damage: flip bytes in a data file; open and check must fail
f=$(find "$T/repo/data" -type f | head -1); sz=$(stat -c %s "$f"); chmod 600 "$f"; printf '\xff\xff\xff\xff' | dd of="$f" bs=1 seek=$((sz/2)) conv=notrunc 2>/dev/null
bash "$B/restic-backup.sh" --check "$REPO" >/dev/null 2>&1 && fail "damaged repository passed the check" || pass "tampered repository fails the check"
grep -nE '\b(forget|prune|rm -rf|rm -f)\b' "$B"/restic-backup.sh "$B"/restic-restore.sh | grep -v '^\S*:[0-9]*:#' | grep -v 'never runs\|# ' >/dev/null && fail "a delete command is present" || pass "no forget, prune or delete command in the scripts"
echo "failures: $fails"; exit "$fails"
