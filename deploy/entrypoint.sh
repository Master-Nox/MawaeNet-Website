#!/bin/sh
# MawaeNet site entrypoint — three processes, one container:
#   1. python3 /opt/prod-server.py 0.0.0.0:8080        — PUBLIC app
#      (mawae.net; / = public SPA shell)
#   2. MAWAE_PRIVATE=1 python3 /opt/prod-server.py 0.0.0.0:8081 — PRIVATE
#      dashboard (home.mawae.net; / = /private/index.html per Q21)
#   3. node /opt/app/server/hof-sidecar.js             — Hall of Fame
#      read/append sidecar on 127.0.0.1:8731 (not published; both static
#      servers proxy /api/hof to it). Runs in place so its persistent file
#      resolves to /opt/app/persistent/NPC_Hall_of_Fame.txt (the volume).
# compose maps 8501→8080 and 8502→8081.
set -eu

export HOF_PORT="${HOF_PORT:-8731}"

node /opt/app/server/hof-sidecar.js &
HOF_PID=$!

python3 /opt/prod-server.py 0.0.0.0:8080 &
PUB_PID=$!

MAWAE_PRIVATE=1 python3 /opt/prod-server.py 0.0.0.0:8081 &
PRIV_PID=$!

trap 'kill $HOF_PID $PUB_PID $PRIV_PID 2>/dev/null || true' EXIT INT TERM

# If any process dies, kill the rest and exit non-zero so Docker's restart
# policy (unless-stopped) brings the container back clean.
while true; do
  for pid in $HOF_PID $PUB_PID $PRIV_PID; do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "entrypoint: a server process exited; shutting down" >&2
      kill $HOF_PID $PUB_PID $PRIV_PID 2>/dev/null || true
      exit 1
    fi
  done
  sleep 5
done