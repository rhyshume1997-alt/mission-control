#!/usr/bin/env bash
# Shared by volume-backup.sh and volume-restore.sh (sourced, never run). Optional passphrase encryption of volume backups
# with `openssl enc`, which a stock Linux host already has. No age, gpg or restic is assumed.
#
# Format: AES-256-CBC, PBKDF2-HMAC-SHA256 with 600000 iterations and a random salt (openssl's "Salted__" header), on top of
# the .tgz. Files end in .tgz.enc.
#
# The passphrase is read from ONE of these, and is never put on a command line, printed or logged:
#   MC_BACKUP_PASSPHRASE_FILE=<path>   a regular file (not a link) readable by its owner alone (mode 600 or 400); first line used
#   MC_BACKUP_PASSPHRASE=<text>        an environment variable (openssl reads it with -pass env:, so it is not in argv)
# At least 12 characters. MC_BACKUP_ENCRYPT=required makes a backup refuse to run unencrypted.
#
# Honest limit: CBC is not authenticated. A wrong passphrase is caught (bad padding or a failed gzip check), a flipped bit
# is caught by gzip's CRC and tar, and the .sha256 file beside the backup catches damage in storage; none of that stops a
# person who can rewrite both the backup and its .sha256. Keep backups where only you can write.
BC_ITER=600000
bc_pass_arg=""
bc_have_passphrase() { [[ -n ${MC_BACKUP_PASSPHRASE_FILE:-} || -n ${MC_BACKUP_PASSPHRASE:-} ]]; }
# Sets bc_pass_arg (a "file:..." or "env:..." reference, never the secret). Returns non-zero with a message on stderr.
bc_prepare() {
  command -v openssl >/dev/null || { echo "openssl is not installed; it is needed for encrypted backups." >&2; return 1; }
  if [[ -n ${MC_BACKUP_PASSPHRASE_FILE:-} ]]; then
    local f=$MC_BACKUP_PASSPHRASE_FILE
    [[ -f $f && ! -L $f ]] || { echo "MC_BACKUP_PASSPHRASE_FILE must be a regular file, not a link or a missing path." >&2; return 1; }
    local mode; mode=$(stat -c %a "$f" 2>/dev/null) || { echo "could not read the passphrase file's permissions." >&2; return 1; }
    [[ $mode == 600 || $mode == 400 ]] || { echo "the passphrase file must be mode 600 or 400 (it is $mode); nothing was changed." >&2; return 1; }
    local first; IFS= read -r first < "$f" || true
    [[ ${#first} -ge 12 ]] || { echo "the passphrase must be at least 12 characters." >&2; return 1; }
    bc_pass_arg="file:$f"
  elif [[ -n ${MC_BACKUP_PASSPHRASE:-} ]]; then
    [[ ${#MC_BACKUP_PASSPHRASE} -ge 12 ]] || { echo "the passphrase must be at least 12 characters." >&2; return 1; }
    export MC_BACKUP_PASSPHRASE
    bc_pass_arg="env:MC_BACKUP_PASSPHRASE"
  else
    echo "no passphrase: set MC_BACKUP_PASSPHRASE_FILE (preferred) or MC_BACKUP_PASSPHRASE." >&2; return 1
  fi
}
bc_encrypt() { openssl enc -aes-256-cbc -pbkdf2 -iter "$BC_ITER" -salt -pass "$bc_pass_arg" "$@"; }
bc_decrypt() { openssl enc -d -aes-256-cbc -pbkdf2 -iter "$BC_ITER" -pass "$bc_pass_arg" "$@"; }
