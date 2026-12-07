# Used by install.sh --apply-seed:  awk -f seed-patch.awk <fragment> <AdGuardHome.yaml>  > <new file>
# Replaces, inside the top-level "dns:" section only, each key the fragment names (a list, an empty list or a scalar),
# and adds a key the file lacks at the end of that section. Everything else is copied through unchanged. Exit codes (the
# old file is then kept by install.sh): 3 no "dns:" block section, 4 "dns:" is not a plain block mapping (for example
# "dns: {}"), 5 a key appears twice in the fragment or in the dns section, 6 a key the file holds as an inline list.
NR == FNR {
  if ($0 ~ /^[a-z_]+:[ ]*$/) { key = $0; sub(/:.*/, "", key); if (key in order_seen) bad = 5; order_seen[key] = 1; order[++n] = key; items[key] = ""; next }
  if ($0 ~ /^[a-z_]+:[ ]+[^ ]/) { key = $0; sub(/:.*/, "", key); v = $0; sub(/^[a-z_]+:[ ]+/, "", v); if (key in order_seen) bad = 5; order_seen[key] = 1; order[++n] = key; scal[key] = v; key = ""; next }
  if (key != "" && $0 ~ /^[ ]+-[ ]+/) { v = $0; sub(/^[ ]+-[ ]+/, "", v); items[key] = items[key] "    - " v "\n" }
  next
}
function emit(k) {
  if (k in scal) printf "  %s: %s\n", k, scal[k]
  else if (items[k] == "") printf "  %s: []\n", k
  else printf "  %s:\n%s", k, items[k]
  done[k] = 1
}
function missing(   i) { for (i = 1; i <= n; i++) if (!done[order[i]]) emit(order[i]) }
/^[^ #]/ {
  if (in_dns) { missing(); in_dns = 0 }
  if ($0 ~ /^dns:[ ]*$/) { in_dns = 1; seen_dns = 1 }
  else if ($0 ~ /^dns:/) { seen_dns = 1; odd = 1 }
  skipping = 0
}
in_dns {
  if (skipping) { if ($0 ~ /^    / || $0 ~ /^  -/) next; skipping = 0 }
  if (match($0, /^  [a-z_]+:/)) {
    k = substr($0, 3, RLENGTH - 3)
    if (k in order_seen) {
      if (seen_in_file[k]++) dup = 1
      if ($0 ~ "^  " k ":[ ]*\\[.+\\]") inline = 1
      emit(k); skipping = 1; next
    }
  }
}
{ print }
END { if (!seen_dns) exit 3; if (odd) exit 4; if (bad || dup) exit 5; if (inline) exit 6; if (in_dns) missing() }
