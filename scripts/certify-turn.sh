#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

turn_dir="$(mktemp -d)"
container_name="ghostchat-coturn-test-$$"
trap 'docker stop -t 1 "$container_name" >/dev/null 2>&1 || true; node -e "const fs=require(\"fs\");try{fs.unlinkSync(process.argv[1]+\"/runtime.json\")}catch{}; fs.rmdirSync(process.argv[1])" "$turn_dir"' EXIT
temporary_credential="$(openssl rand -hex 24)"
TURN_TEST_CREDENTIAL="$temporary_credential" node -e '
  require("node:fs").writeFileSync(process.argv[1], JSON.stringify({
    urls:["turn:127.0.0.1:3479?transport=udp"], username:"ghostchat-test",
    credential:process.env.TURN_TEST_CREDENTIAL, expiresAt:Date.now()+3600000, relayOnly:true
  }),{mode:0o600})
' "$turn_dir/runtime.json"

docker run -d --rm --name "$container_name" -p 127.0.0.1:3479:3478/udp \
  coturn/coturn:4.7.0 --listening-ip=0.0.0.0 --relay-ip=127.0.0.1 \
  --min-port=49190 --max-port=49205 --realm=ghostchat.test --lt-cred-mech \
  --user "ghostchat-test:$temporary_credential" --allow-loopback-peers --no-tls --no-dtls --no-cli \
  --log-file=stdout >/dev/null

GHOSTCHAT_TURN_FILE="$turn_dir/runtime.json" pnpm test:e2e -g 'relay-only'
