#!/usr/bin/env bash
# Real-Docker rehearsal of deploy/homelab/backup/restic-*.sh with throwaway volumes (hlrestic-<pid>-*), a temp repository folder and the
# pinned restic image. Removes only what it made.   Usage: bash scripts/rehearse-restic-backup.sh
set -uo pipefail
export MSYS_NO_PATHCONV=1
repo_root=$(cd "$(dirname "$0")/.." && pwd); B="$repo_root/deploy/homelab/backup"
id="hlrestic-$$"; SRC="$id-n8n"; SRC2="$id-kuma"; T=$(mktemp -d); fails=0
win() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf %s "$1"; fi; }
pass() { echo "PASS: $*"; }; fail() { echo "FAIL: $*"; fails=$((fails+1)); }
cleanup() { docker volume rm "$SRC" "$SRC2" "$id-restored" "$id-restored2" "$id-wrongkey" "$id-damaged" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT; umask 077
# Git Bash on Windows has no flock; a stand-in that always succeeds is put first on PATH for this one-process rehearsal only (it proves nothing about locking).
if ! command -v flock >/dev/null; then mkdir -p "$T/bin"; printf '#!/bin/sh\nexit 0\n' > "$T/bin/flock"; chmod +x "$T/bin/flock"; export PATH="$T/bin:$PATH"; echo "note: no flock here; using a stand-in (locking is not exercised in this run)"; fi
export HOMELAB_LOCK_DIR="$T" HOMELAB_RESTORE_STATE_DIR="$T/state"
mkdir -p "$T/keys" "$T/repo"; printf 'restic-%s-passphrase\n' "$$" > "$T/keys/pw"; printf 'wrong-%s-passphrase-x\n' "$$" > "$T/keys/wrong"
chmod 600 "$T/keys/pw" "$T/keys/wrong"
REPO=$(win "$T/repo"); PW=$(win "$T/keys/pw"); WRONG=$(win "$T/keys/wrong")
docker volume create "$SRC" >/dev/null; docker volume create "$SRC2" >/dev/null
docker run --rm -v "$SRC":/d -v "$SRC2":/e alpine:3.20 sh -c 'echo workflow-v1 > /d/db.sqlite; mkdir /d/sub; echo k > /d/sub/key; chown -R 10050:10050 /d; chmod 600 /d/db.sqlite; echo monitor > /e/kuma.db; mkdir -p /e/data/deep; echo nested > /e/data/deep/inner; chown -R 1000:1000 /e'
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
echo "$got" | grep -q RESTORE-INCOMPLETE && fail "an old-style marker file was left in the data" || pass "no marker file in the restored data (state is kept outside it)"
grep -q '^complete ' "$T/state/$id-restored.state" 2>/dev/null && pass "restore state is complete (kept outside the volume)" || fail "no complete state recorded"
( . "$B/../../restore-guard.sh"; die() { echo "$*" >&2; exit 1; }; rg_usable "$id-restored" ) >/dev/null 2>&1 && pass "an installer's check accepts the complete restore" || fail "complete restore refused by rg_usable"
# a volume that has its OWN top-level data folder (the old move-up pattern collided here)
out=$(bash "$B/restic-restore.sh" "$REPO" latest "$SRC2" "$id-restored2" 2>&1) && pass "restore of a volume with its own top-level data folder" || fail "restore2: $out"
got2=$(docker run --rm -v "$id-restored2":/r:ro alpine:3.20 sh -c 'cat /r/kuma.db /r/data/deep/inner; ls -A /r')
[ "$got2" = "$(printf 'monitor\nnested\ndata\nkuma.db')" ] && pass "its data folder and file are both kept, nothing extra left behind" || fail "restore2 content: $got2"
echo "x" > "$T/state/$id-restored2.state"
( . "$B/../../restore-guard.sh"; die() { echo "$*" >&2; exit 1; }; rg_usable "$id-restored2" ) >/dev/null 2>&1 && fail "a broken state file was accepted" || pass "an installer's check refuses a volume whose state is not complete"
echo "$got" | grep -q '10050:10050 600' && pass "owner and mode kept (10050:10050, 600)" || fail "owner/mode: $got"
docker run --rm -v "$SRC":/d:ro alpine:3.20 cat /d/db.sqlite | grep -q workflow-v2 && pass "source volume untouched" || fail "source changed"
# damage: flip bytes in a data file; open and check must fail
f=$(find "$T/repo/data" -type f | head -1); sz=$(stat -c %s "$f"); chmod 600 "$f"; printf '\xff\xff\xff\xff' | dd of="$f" bs=1 seek=$((sz/2)) conv=notrunc 2>/dev/null
bash "$B/restic-backup.sh" --check "$REPO" >/dev/null 2>&1 && fail "damaged repository passed the check" || pass "tampered repository fails the check"
grep -nE '\b(forget|prune|rm -rf|rm -f)\b' "$B"/restic-backup.sh "$B"/restic-restore.sh | grep -v '^\S*:[0-9]*:#' | grep -v 'never runs\|# ' >/dev/null && fail "a delete command is present" || pass "no forget, prune or delete command in the scripts"
echo "failures: $fails"; exit "$fails"
