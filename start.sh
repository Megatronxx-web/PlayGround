#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_DIR"
: "${OPENCODE_WEB_DIR:?OPENCODE_WEB_DIR must be set}"
PORT="${PORT:-3000}"
if [[ ! "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( PORT > 65535 )); then
  echo "PORT must be an integer between 1 and 65535." >&2
  exit 1
fi

run() {
  /usr/bin/time -p "$@"
}

BUILT_DIR="$PROJECT_DIR/dist"
run mkdir -p "$BUILT_DIR" "$OPENCODE_WEB_DIR"
if [[ -f package.json ]]; then
  run npm install
  if node -e "process.exit(require('./package.json').scripts?.build ? 0 : 1)"; then
    run npm run build
  fi
fi
if [[ ! -f public/index.html ]]; then
  echo "Static source is missing: $PROJECT_DIR/public/index.html" >&2
  exit 1
fi
run cp -a public/. "$BUILT_DIR/"
run node -e 'const fs=require("node:fs"); fs.writeFileSync(process.argv[1], JSON.stringify({project:process.argv[2], directory:process.argv[3]}))' \
  "$OPENCODE_WEB_DIR/deployment-output.json" "$PROJECT_DIR" "$BUILT_DIR"
echo "Serving $BUILT_DIR on 0.0.0.0:$PORT"
exec /usr/bin/time -p python3 -m http.server "$PORT" --bind 0.0.0.0 --directory "$BUILT_DIR"
