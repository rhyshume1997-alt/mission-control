#!/usr/bin/env bash
# Shared by volume-backup.sh and volume-restore.sh (sourced, never run). Optional passphrase encryption of volume backups
# with `openssl enc`, which a stock Linux host already has. No age, gpg or restic is assumed.
#
# Format (encrypt-then-MAC, openssl only):
#   "MCBKENC1" + 8-byte salt + AES-256-CBC ciphertext of the .tgz + 32-byte HMAC-SHA256 tag.
#   The encryption key and IV come from PBKDF2-HMAC-SHA256 (600000 iterations) of the passphrase and the salt. The MAC key is a
#   separate PBKDF2 output (same passphrase, salt with every byte inverted), so the two keys are independent.
#   The tag covers the whole file before it (header and ciphertext). It is verified BEFORE anything is decrypted, listed or
#   extracted, so a tampered file or a wrong passphrase fails authentication and writes nothing.
#   HMAC is built from `openssl dgst -sha256` (ipad/opad by hand) so the MAC key never appears on a command line.
# Files end in .tgz.enc. The unencrypted archive exists only inside a pipe.
#
# The passphrase is read from ONE of these, and is never put on a command line, printed or logged:
#   MC_BACKUP_PASSPHRASE_FILE=<path>   a regular file (not a link) readable by its owner alone (mode 600 or 400); first line used.
#                                      It must NOT be inside the backup folder: keep it apart from the backups (bc_not_inside).
#   MC_BACKUP_PASSPHRASE=<text>        an environment variable (openssl reads it with -pass env:, so it is not in argv)
# At least 12 characters. MC_BACKUP_ENCRYPT=required makes a backup refuse to run unencrypted.
#
# Key recovery: there is no recovery without the passphrase (docs/BACKUP-AND-RESTORE.md, "Encrypted backups and key recovery").
BC_ITER=600000
bc_pass_arg=""
bc_have_passphrase() { [[ -n ${MC_BACKUP_PASSPHRASE_FILE:-} || -n ${MC_BACKUP_PASSPHRASE:-} ]]; }
# Sets bc_pass_arg (a "file:..." or "env:..." reference, never the secret). Returns non-zero with a message on stderr.
bc_prepare() {
  command -v openssl >/dev/null || { echo "openssl is not installed; it is needed for encrypted backups." >&2; return 1; }
  # Supported: OpenSSL 1.1.1 or newer (needs enc -pbkdf2 -iter -salt -S and dgst -binary). Tested here with OpenSSL 4.1.0 only; see docs/BACKUP-AND-RESTORE.md.
  # LibreSSL (the macOS system openssl) and OpenSSL older than 1.1.1 are refused, because their `enc` does not behave the same and a backup you cannot read back is worse than none.
  local ver; ver=$(openssl version 2>/dev/null) || ver=""
  if [[ $ver =~ ^OpenSSL\ ([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
    local mj=${BASH_REMATCH[1]} mn=${BASH_REMATCH[2]} pt=${BASH_REMATCH[3]}
    (( mj > 1 || (mj == 1 && (mn > 1 || (mn == 1 && pt >= 1))) )) || { echo "OpenSSL $mj.$mn.$pt is too old; 1.1.1 or newer is needed for encrypted backups." >&2; return 1; }
  else
    echo "unsupported openssl ('${ver:-unknown}'): only OpenSSL 1.1.1 or newer is supported for encrypted backups." >&2; return 1
  fi
  if [[ -n ${MC_BACKUP_PASSPHRASE_FILE:-} ]]; then
    local f=$MC_BACKUP_PASSPHRASE_FILE
    [[ -f $f && ! -L $f ]] || { echo "MC_BACKUP_PASSPHRASE_FILE must be a regular file, not a link or a missing path." >&2; return 1; }
    local mode; mode=$(stat -c %a "$f" 2>/dev/null) || { echo "could not read the passphrase file's permissions." >&2; return 1; }
    # Windows file systems report unreliable Unix modes under Git Bash; the check is for the Linux hosts these scripts target.
    case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) mode=600;; esac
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
# Refuses a passphrase file that sits inside the given folder (a backup folder). Env-var passphrases always pass.
bc_not_inside() {
  [[ -n ${MC_BACKUP_PASSPHRASE_FILE:-} ]] || return 0
  local d f; d=$(cd "$1" && pwd -P) || return 1
  f=$(cd "$(dirname "$MC_BACKUP_PASSPHRASE_FILE")" && pwd -P)/$(basename "$MC_BACKUP_PASSPHRASE_FILE")
  case "$f" in "$d"/*) echo "the passphrase file is inside the backup folder ($d); keep it somewhere else, so one stolen folder never holds both." >&2; return 1;; esac
  case "$f" in /var/lib/docker/*) echo "the passphrase file must not live in Docker's volume storage." >&2; return 1;; esac
}
bc_invert() { local h=$1 o="" i; for ((i=0;i<${#h};i+=2)); do o+=$(printf '%02x' $((255 ^ 16#${h:i:2}))); done; printf '%s' "$o"; }
bc_hexbin() { local esc; esc=$(printf '%s' "$1" | sed 's/../\\x&/g'); printf "$esc"; }
bc_derive() { # <salt-hex> -> key hex (PBKDF2 output; printed on stdout only to a variable)
  openssl enc -aes-256-cbc -pbkdf2 -iter "$BC_ITER" -salt -S "$1" -P -pass "$bc_pass_arg" </dev/null | sed -n 's/^key *= *//p'
}
bc_padkey() { # <key-hex> <xor-byte>: the 64-byte HMAC block, as binary on stdout
  local hex=$1 x=$2 i out=""
  for ((i=0;i<${#hex};i+=2)); do out+=$(printf '\\x%02x' $((16#${hex:i:2} ^ x))); done
  for ((i=${#hex}/2;i<64;i++)); do out+=$(printf '\\x%02x' "$x"); done
  printf "$out"
}
bc_hmac_hex() { # <key-hex>, data on stdin -> HMAC-SHA256 as hex
  local k=$1
  { bc_padkey "$k" 92; { bc_padkey "$k" 54; cat; } | openssl dgst -sha256 -binary; } | openssl dgst -sha256 -binary | od -An -v -tx1 | tr -d ' \n'
}
# Encrypts stdin into <file> (ciphertext, then the tag). Plaintext is never written anywhere.
bc_encrypt_to() {
  local out=$1 salt mk tag
  salt=$(openssl rand -hex 8) || return 1
  mk=$(bc_derive "$(bc_invert "$salt")") && [[ ${#mk} -eq 64 ]] || return 1
  { printf 'MCBKENC1'; bc_hexbin "$salt"; openssl enc -aes-256-cbc -pbkdf2 -iter "$BC_ITER" -salt -S "$salt" -pass "$bc_pass_arg"; } > "$out" || return 1
  [[ $(head -c 8 "$out") == MCBKENC1 && $(head -c 16 "$out" | tail -c 8 | od -An -v -tx1 | tr -d ' \n') == "$salt" ]] || return 1
  tag=$(bc_hmac_hex "$mk" < "$out") && [[ ${#tag} -eq 64 ]] || return 1
  bc_hexbin "$tag" >> "$out"
}
# Authenticates <file> (the tag must match) before any decryption. Returns non-zero with a message if it does not.
bc_verify() {
  local f=$1 size salt mk want got
  size=$(wc -c < "$f" | tr -d " ") || return 1
  [[ $size -ge 64 && $(head -c 8 "$f") == MCBKENC1 ]] || { echo "not an encrypted backup of this kind (authentication failed)." >&2; return 1; }
  salt=$(head -c 16 "$f" | tail -c 8 | od -An -v -tx1 | tr -d ' \n')
  mk=$(bc_derive "$(bc_invert "$salt")") && [[ ${#mk} -eq 64 ]] || return 1
  want=$(tail -c 32 "$f" | od -An -v -tx1 | tr -d ' \n')
  got=$(head -c $((size - 32)) "$f" | bc_hmac_hex "$mk")
  [[ -n $got && $got == "$want" ]] || { echo "authentication failed: the passphrase is wrong, or the file was changed or damaged." >&2; return 1; }
}
# Decrypts an already verified <file> to stdout.
bc_open() {
  local f=$1 size; size=$(wc -c < "$f" | tr -d " ") || return 1
  local salt; salt=$(head -c 16 "$f" | tail -c 8 | od -An -v -tx1 | tr -d ' \n')
  head -c $((size - 32)) "$f" | tail -c +17 | openssl enc -d -aes-256-cbc -pbkdf2 -iter "$BC_ITER" -salt -S "$salt" -pass "$bc_pass_arg"
}
