#!/bin/sh
# Start the HOF sidecar (background-safe). Usage: ./start-hof.sh [port]
cd "$(dirname "$0")/.."
export HOF_PORT="${1:-8731}"
exec node server/hof-sidecar.js