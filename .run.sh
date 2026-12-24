#!/bin/sh
# Usage: sh .run.sh <logfile> <command...>   (runs in the plugin repo)
export PATH=/root/.nvm/versions/node/v20.20.2/bin:/usr/local/bin:/usr/bin:/bin
cd /mnt/d/Learning/aidmp-kiro-power || exit 1
out=".$1"; shift
{ "$@"; echo "EXIT $?"; } > "$out" 2>&1
