#!/bin/sh
# Read-only check that this CPU can run Phonon's prebuilt x86-64 build (needs AVX2, FMA and F16C) and that there is memory to spare.
# Run on the Lenovo by the owner: sh deploy/voice/check-cpu.sh
set -eu
flags=$(grep -m1 '^flags' /proc/cpuinfo || true)
ok=1
for f in avx2 fma f16c; do
  if echo "$flags" | grep -qw "$f"; then echo "ok   $f"; else echo "MISSING $f"; ok=0; fi
done
echo "cores: $(nproc)"
awk '/MemTotal|MemAvailable/ {printf "%s %.2f GB\n", $1, $2/1048576}' /proc/meminfo
avail=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
if [ "$avail" -lt 1572864 ]; then echo "WARNING: under 1.5 GB available; voice would run in the reduced mode"; fi
if [ "$ok" -eq 1 ]; then echo "RESULT: this CPU can run the Phonon build"; else echo "RESULT: do not use the prebuilt Phonon image; use the Kokoro or Piper fallback in the plan"; exit 1; fi
