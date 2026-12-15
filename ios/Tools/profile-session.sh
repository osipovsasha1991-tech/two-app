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
# Wait for the first viewer, not just process startup. A trace can take
# minutes to serialize on a loaded host, so prioritize Leaks this time.
while ! grep -q 'event=viewerOpen' "$OUT/lifecycle.log" 2>/dev/null; do
  if ! kill -0 "$pid" 2>/dev/null; then echo "no viewer observed"; exit 1; fi
  sleep 2
done
for template in "Leaks" "Allocations" "Time Profiler"; do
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
    if [[ "$name" == Leaks ]] && grep -q 'schema="leaks"' "$OUT/session-$name.xml"; then
      xcrun xctrace export --input "$OUT/session-$name.trace" \
        --xpath '/trace-toc/run/data/table[@schema="leaks"]' > "$OUT/leaks.xml" || echo "leak export unavailable"
    fi
  fi
done
