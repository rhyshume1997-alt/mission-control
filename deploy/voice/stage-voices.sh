#!/bin/sh
# Stages the eight voice files under the NAMES the casting uses (Micah.safetensors, ...), after checking each against its published SHA-256.
# Phonon's server names a voice after its file, so the file must be called Micah, not 40QrMVgAxFiUnP9f. Copies only; starts nothing.
# Usage: sh stage-voices.sh <folder holding the downloaded <VoiceID>.safetensors files> <empty destination folder>
set -eu
src="${1:?source folder}"; dst="${2:?destination folder}"
mkdir -p "$dst"
if [ -n "$(ls -A "$dst" 2>/dev/null)" ]; then echo "destination must be empty" >&2; exit 1; fi
while read -r name id sha; do
  f="$src/$id.safetensors"
  [ -f "$f" ] || { echo "missing $f" >&2; exit 1; }
  got=$(sha256sum "$f" | cut -d' ' -f1)
  [ "$got" = "$sha" ] || { echo "hash mismatch for $name ($id): $got" >&2; exit 1; }
  cp "$f" "$dst/$name.safetensors"
  echo "ok $name"
done <<'LIST'
Micah 40QrMVgAxFiUnP9f 0de1098d1051686a138d068e83ff09deb5053328bc74ec9541a1fdb90bfc24da
Spencer JOW0vchyswkQUMDS cc9ac1107b0ffce282374a19beb7bfa95847724e6b7afbac991b4ae4277d5e6d
Trevor 0zLApsZfVLLNaEGl dc1341c8937af5534e6bbcc5c0fc5e7c10312229b59061228074f93683fe2261
Bryony gfP44RlHwr2kEwk7 bcc207a73b7885e45b49ab633d3377a10158292e3a7cef9cd6764ad107f1cb9b
Hadley bXwrkHhURL1VFJdG a879938aa9a2df0a8220bdadef88137929f71e887bd91e7db205bd5fa11661d2
Lottie m9MxpY6IUGXtWp76 a906ebf17e43fded12b3d6bd077abb2df33bc86eff51c1beeb82e5d416527db3
Preston qIxlZ7Ei8KvWlyQH 6e04b84d3ae8751b22bca0a4f63936f9cb648f4f2182b2d0788071ea1c0b68a1
Edwin zUCxzrOrugTSis03 ff1d0735b8b45710462b1d1f846da040f970c6eb62c7c2f36dbfb8e5bde74f1e
LIST
echo "Eight voices staged in $dst. Nothing was started."
