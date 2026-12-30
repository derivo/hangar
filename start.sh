#!/bin/sh
# Starts Hangar in dev mode: checks Node and pnpm, installs dependencies if needed.
set -eu
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js fehlt. Benötigt wird Version 22.22.2+, 24.15.0+ oder 26+: https://nodejs.org" >&2
  exit 1
fi
# The engines range of package.json, set by node-gyp 13: ^22.22.2 || ^24.15.0 || >=26.
if ! node -e 'const [a, b, c] = process.versions.node.split(".").map(Number); const at = (m, p) => b > m || (b === m && c >= p); process.exit(a >= 26 || (a === 24 && at(15, 0)) || (a === 22 && at(22, 2)) ? 0 : 1)'; then
  echo "Node.js $(node -v) wird nicht unterstützt. Benötigt wird Version 22.22.2+, 24.15.0+ oder 26+." >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm fehlt. Installieren mit: npm install -g pnpm" >&2
  exit 1
fi

# Install when dependencies are missing or the lockfile changed since the last install.
if [ ! -d node_modules ] || [ pnpm-lock.yaml -nt node_modules/.modules.yaml ]; then
  pnpm install
fi

exec pnpm dev
