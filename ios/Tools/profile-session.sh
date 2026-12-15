#!/bin/bash
# Called only by the Mock diagnostic suite. Match the single stress-test process.
set -eu
xcrun xctrace list templates > "$OUT/session-templates.log" 2>&1 || exit 1
while : ; do
  pid=$(ps -axo pid=,command= | awk '/TWO[.]app\/TWO .*--memory-session/ {print $1; exit}')
  if [[ "$pid" =~ ^[0-9]+$ ]]; then break; fi
  sleep 2
done
echo "process=$pid"
# Windows are sequential. Profiling overhead must not contaminate the full matrix.
for template in "Allocations" "Leaks" "Time Profiler"; do
  if ! grep -Fq "$template" "$OUT/session-templates.log"; then echo "$template unavailable"; continue; fi
  if ! kill -0 "$pid" 2>/dev/null; then echo "process ended"; break; fi
  name=${template// /-}
  echo "$name begin $(date +%s)"
  status=0
  xcrun xctrace record --template "$template" --device "$UDID" --time-limit 24s \
    --attach "$pid" --output "$OUT/session-$name.trace" || status=$?
  echo "$name status=$status end $(date +%s)"
  if [[ $status == 0 ]]; then
    xcrun xctrace export --input "$OUT/session-$name.trace" --toc > "$OUT/session-$name.xml" || echo "TOC unavailable"
  fi
done
