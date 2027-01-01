#!/bin/sh
set -eu
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
version=$(tr -d '\n' < "$project_dir/.nvmrc")
runtime="$project_dir/.local/node-v$version"
if [ -x "$runtime/bin/node" ]; then
  PATH="$runtime/bin:$PATH"
  export PATH
fi
if [ "$(node --version)" != "v$version" ]; then
  echo 'Select the Node version from .nvmrc, or run scripts/setup-node.sh.' >&2
  exit 1
fi
export npm_config_cache="$project_dir/.local/npm-cache"
export NEXT_TELEMETRY_DISABLED=1
cd "$project_dir"
exec npm "$@"
