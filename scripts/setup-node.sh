#!/bin/sh
set -eu
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
version=$(tr -d '\n' < "$project_dir/.nvmrc")
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64 ;;
  Darwin-x86_64) platform=darwin-x64 ;;
  Linux-x86_64) platform=linux-x64 ;;
  Linux-aarch64) platform=linux-arm64 ;;
  *) echo 'Use a version manager to install the Node version in .nvmrc.' >&2; exit 1 ;;
esac
archive="node-v$version-$platform.tar.gz"
runtime="$project_dir/.local/node-v$version"
mkdir -p "$project_dir/.local/downloads" "$runtime"
cd "$project_dir/.local/downloads"
curl -fSs "https://nodejs.org/dist/v$version/$archive" -o "$archive"
curl -fSs "https://nodejs.org/dist/v$version/SHASUMS256.txt" -o SHASUMS256.txt
if command -v shasum >/dev/null 2>&1; then
  awk -v name="$archive" '$2 == name' SHASUMS256.txt | shasum -a 256 -c -
else
  awk -v name="$archive" '$2 == name' SHASUMS256.txt | sha256sum -c -
fi
tar -xzf "$archive" -C "$runtime" --strip-components=1
"$runtime/bin/node" --version
