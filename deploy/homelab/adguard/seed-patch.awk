# Used by install.sh --apply-seed:  awk -f seed-patch.awk <fragment> <AdGuardHome.yaml>  > <new file>
# Replaces, inside the top-level "dns:" section only, each key the fragment names (a list), and adds a key the file
# lacks at the end of that section. Everything else is copied through unchanged. Exits 3 if there is no "dns:" section
# (so an unknown file layout is never guessed at); install.sh then keeps the old file.
NR == FNR {
  if ($0 ~ /^[a-z_]+:[ ]*$/) { key = $0; sub(/:.*/, "", key); order[++n] = key; items[key] = ""; next }
  if (key != "" && $0 ~ /^[ ]+-[ ]+/) { v = $0; sub(/^[ ]+-[ ]+/, "", v); items[key] = items[key] "    - " v "\n" }
  next
}
function missing(   i, k) {
  for (i = 1; i <= n; i++) { k = order[i]; if (!done[k]) { printf "  %s:\n%s", k, items[k]; done[k] = 1 } }
}
/^[^ #]/ {
  if (in_dns) { missing(); in_dns = 0 }
  if ($0 ~ /^dns:/) { in_dns = 1; seen_dns = 1 }
  skipping = 0
}
in_dns {
  if (skipping) { if ($0 ~ /^    / || $0 ~ /^  -/) next; skipping = 0 }
  if (match($0, /^  [a-z_]+:/)) {
    k = substr($0, 3, RLENGTH - 3)
    if (k in items) { printf "  %s:\n%s", k, items[k]; done[k] = 1; skipping = 1; next }
  }
}
{ print }
END { if (!seen_dns) exit 3; if (in_dns) missing() }
