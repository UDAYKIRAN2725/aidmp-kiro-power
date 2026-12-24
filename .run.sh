#!/bin/sh
export PATH=/root/.nvm/versions/node/v20.20.2/bin:/usr/local/bin:/usr/bin:/bin
cd /mnt/d/Learning/aidmp-kiro-power || exit 1
{
  echo "== resilience"
  node test/resilience.mjs
  echo "RESILIENCE EXIT $?"
  echo "== e2e (against the 4200 API)"
  AIDMP_API_URL=http://localhost:4200/api node test/e2e.mjs
  echo "E2E EXIT $?"
} > .e2e.log 2>&1
