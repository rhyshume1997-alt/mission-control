#!/usr/bin/env bash
# Shared by the restore scripts and the installers (sourced, never run). Keeps three promises, each failing CLOSED:
#
#  1. A restore only ever writes into a volume that THIS operation created and that is empty. A Docker query that fails is never read as
#     "the volume does not exist": the inventory comes from a successful `docker volume ls -q`, and the new volume is labelled with a
#     per-operation id (homelab.restore.op) that is read back before anything is written. If someone else created the name first, the label
#     is not ours and nothing is written.
#  2. Restores are serialised by a lock, so two restores cannot race for one name.
#  3. A restored volume has an explicit STATE kept OUTSIDE the volume, in a root-owned state folder (default /var/lib/homelab/restore-state/<volume>.state):
#     "incomplete <op>" from the moment it is created, "complete <op>" only after the restore finished. The state is not a file inside the data, so it
#     can never collide with restored files. Installers call rg_usable <volume> and REFUSE a restored volume that is not "complete" (or whose state is
#     missing). A volume made some other way (no homelab.restore.op label) is not affected.
#
# Callers define die().
RG_STATE_DIR=${HOMELAB_RESTORE_STATE_DIR:-/var/lib/homelab/restore-state}
RG_INV=""
RG_OP=""
rg_inventory() { # sets RG_INV from a SUCCESSFUL `docker volume ls -q`; returns non-zero if Docker did not answer
  local raw; raw=$(docker volume ls -q) || return 1
  RG_INV=$(sed 's/^[[:space:]]*//;s/[[:space:]]*$//' <<<"$raw")
}
rg_has() { grep -qxF -- "$1" <<<"$RG_INV"; }
rg_lock() { # one restore at a time on this machine
  command -v flock >/dev/null || die "flock is not installed; restores must be serialised, so I stop here. Nothing was changed."
  local d=${HOMELAB_LOCK_DIR:-/var/lock}
  [[ -d $d && -w $d ]] || d=${TMPDIR:-/tmp}
  local f=$d/homelab-volume-restore.lock
  [[ ! -L $f ]] || die "$f is a link; refusing. Nothing was changed."
  exec 8>>"$f" || die "could not open the restore lock $f. Nothing was changed."
  flock -n 8 || die "another restore is running (lock $f). Nothing was changed."
}
rg_state_file() { printf '%s/%s.state' "$RG_STATE_DIR" "$1"; }
rg_state_write() { # <volume> <incomplete|complete>
  local f tmp; f=$(rg_state_file "$1"); tmp=$f.new.$$
  (umask 077; printf '%s %s %s\n' "$2" "$RG_OP" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp") && mv -f "$tmp" "$f" || { rm -f "$tmp"; return 1; }
}
rg_prepare_state() {
  [[ ! -L $RG_STATE_DIR ]] || die "the restore-state folder $RG_STATE_DIR is a link; refusing. Nothing was changed."
  (umask 077; mkdir -p "$RG_STATE_DIR") || die "could not create the restore-state folder $RG_STATE_DIR (it records which restored volumes are complete). Run with sudo, or set HOMELAB_RESTORE_STATE_DIR to a folder you own (installers read the same variable). Nothing was changed."
  [[ -d $RG_STATE_DIR && -w $RG_STATE_DIR ]] || die "the restore-state folder $RG_STATE_DIR is not usable. Nothing was changed."
}
# rg_new_volume <name> <helper-image> [--entrypoint sh]   (the second form is for an image whose entrypoint is not a shell, such as restic)
rg_new_volume() {
  local name=$1 image=$2; shift 2
  rg_prepare_state
  rg_inventory || die "docker volume ls failed, so I cannot tell whether $name exists. Nothing was changed."
  ! rg_has "$name" || die "volume $name already exists. Choose a name that is not in use; nothing is overwritten."
  RG_OP=$(openssl rand -hex 12) || die "could not make an operation id. Nothing was changed."
  rg_state_write "$name" incomplete || die "could not write the restore state for $name. Nothing was changed."
  docker volume create --label "homelab.restore.op=$RG_OP" "$name" >/dev/null \
    || { rm -f "$(rg_state_file "$name")"; die "could not create volume $name. Nothing was written."; }
  local got
  got=$(docker volume inspect --format '{{index .Labels "homelab.restore.op"}}' "$name") \
    || die "created $name but could not read its label back, so I cannot show it is mine. Nothing was written; remove $name by hand if it is empty and yours."
  [[ $got == "$RG_OP" ]] || { rm -f "$(rg_state_file "$name")"; die "volume $name was not created by this operation (it appeared while I was preparing, with a different owner). Nothing was written to it."; }
  local probe='test -z "$(ls -A /data)"' ok=0
  if [[ $# -gt 0 ]]; then docker run --rm --network none "$@" -v "$name":/data:ro "$image" -c "$probe" || ok=$? # with --entrypoint sh the image's arguments are sh's
  else docker run --rm --network none -v "$name":/data:ro "$image" sh -c "$probe" || ok=$?; fi
  [[ $ok -eq 0 ]] \
    || die "the new volume $name is not empty (or could not be checked). Nothing was written to it."
}
rg_complete() { rg_state_write "$1" complete || die "restored, but could not record the volume as complete: $1 stays marked UNUSABLE. Check it, then record it by hand (docs/BACKUP-AND-RESTORE.md)."; }
rg_incomplete_notice() { echo "$1 is marked INCOMPLETE and UNUSABLE (state: $(rg_state_file "$1")). Installers refuse it. Inspect it, and remove it by hand when you are sure." >&2; }
# rg_usable <volume>: 0 if the volume may be used by a service; 1 (with a message on stderr) if not. Used by every installer.
rg_usable() {
  local v=$1 inv raw op f
  raw=$(docker volume ls -q) || { echo "docker volume ls failed, so I cannot tell whether $v is a half-restored volume; refusing." >&2; return 1; }
  inv=$(sed 's/^[[:space:]]*//;s/[[:space:]]*$//' <<<"$raw")
  grep -qxF -- "$v" <<<"$inv" || return 0 # does not exist yet: nothing to check
  op=$(docker volume inspect --format '{{index .Labels "homelab.restore.op"}}' "$v") || { echo "could not read volume $v's labels; refusing." >&2; return 1; }
  case "$op" in ""|"<no value>") return 0;; esac
  f=$RG_STATE_DIR/$v.state
  if [[ -f $f ]] && [[ $(cut -d' ' -f1,2 "$f") == "complete $op" ]]; then return 0; fi
  echo "volume $v was made by a restore that is not recorded as complete (state file $f: $(cut -d' ' -f1 "$f" 2>/dev/null || echo missing)). It is UNUSABLE; refusing." >&2
  return 1
}
