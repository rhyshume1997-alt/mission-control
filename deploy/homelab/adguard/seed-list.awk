# Prints the items of the list (or the value of the scalar) named by -v k=<key> inside the top-level "dns:" section of
# AdGuard's config, one per line. Used by install.sh and by the checker in --apply-seed, so both read the file the same way.
/^[^ #]/ { d = ($0 ~ /^dns:/); on = 0 }
d && /^  [a-z_]+:/ {
  on = ($0 ~ "^  " k ":")
  if (on) { v = $0; sub("^  " k ":[ ]*", "", v); if (v != "" && v != "[]") print v }
  next
}
d && on && /^ *-[ ]+/ { sub(/^ *-[ ]+/, ""); print }
