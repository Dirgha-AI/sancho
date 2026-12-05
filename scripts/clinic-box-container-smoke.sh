#!/usr/bin/env bash
# Optional heavy check: install and boot the clinic box inside a clean Node container.
# Uses Docker and the network for `npm ci`; not part of the default unit suite.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${CLINIC_SMOKE_IMAGE:-node:24-bookworm-slim}"

docker run --rm -v "$ROOT:/src:ro" "$IMAGE" bash -lc '
set -euo pipefail
mkdir -p /work /box
cd /src
tar --exclude=node_modules --exclude=.git --exclude=dist --exclude=.clinic -cf - . | tar -xf - -C /work
cd /work
npm ci --ignore-scripts --no-audit --no-fund
bash ./scripts/clinic-box.sh install --no-start --dir /box --admin-id dr-container --admin-name "Dr Container" --admin-password synthetic-container-password
node apps/api/dist/clinic/cli.js doctor --dir /box
CLINIC_DIR=/box CLINIC_BOX=1 API_PORT=4055 node apps/api/dist/server.js >/tmp/box.log 2>&1 &
pid=$!
trap "kill $pid 2>/dev/null || true" EXIT
for i in $(seq 1 30); do
  if node -e "fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" http://127.0.0.1:4055/v1/health; then break; fi
  sleep 1
done
node -e "fetch(process.argv[1]).then(async (r) => { const body = await r.json(); console.log(JSON.stringify({ status: body.status, clinic: body.clinic })); if (body.clinic?.airGapped !== true) process.exit(1); })" http://127.0.0.1:4055/v1/health
kill $pid
wait $pid 2>/dev/null || true
'
