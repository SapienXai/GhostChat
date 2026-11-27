#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

turn_dir="$(mktemp -d)"
container_name="ghostchat-coturn-test-$$"
turn_pid=
cleanup() {
  if [[ -n "$turn_pid" ]]; then
    kill "$turn_pid" 2>/dev/null || true
    wait "$turn_pid" 2>/dev/null || true
  elif [[ -z "${GHOSTCHAT_TURNSERVER:-}" ]]; then
    docker stop -t 1 "$container_name" >/dev/null 2>&1 || true
  fi
  node -e 'require("node:fs").rmSync(process.argv[1], {recursive: true, force: true})' "$turn_dir"
}
trap cleanup EXIT
temporary_credential="$(openssl rand -hex 24)"
TURN_TEST_CREDENTIAL="$temporary_credential" node -e '
  require("node:fs").writeFileSync(process.argv[1], JSON.stringify({
    urls:["turn:127.0.0.1:3479?transport=udp"], username:"ghostchat-test",
    credential:process.env.TURN_TEST_CREDENTIAL, expiresAt:Date.now()+3600000, relayOnly:true
  }),{mode:0o600})
' "$turn_dir/runtime.json"

turn_args=(
  --relay-ip=127.0.0.1 --min-port=49190 --max-port=49205 --realm=ghostchat.test
  --lt-cred-mech --user "ghostchat-test:$temporary_credential"
  --allow-loopback-peers --no-tls --no-cli --log-file=stdout
)
if [[ -n "${GHOSTCHAT_TURNSERVER:-}" ]]; then
  "$GHOSTCHAT_TURNSERVER" -n --listening-ip=127.0.0.1 --listening-port=3479 \
    --pidfile="$turn_dir/turn.pid" --userdb="$turn_dir/turn.sqlite" "${turn_args[@]}" >"$turn_dir/server.log" 2>&1 &
  turn_pid=$!
  sleep 1
  if ! kill -0 "$turn_pid" 2>/dev/null; then
    cat "$turn_dir/server.log" >&2
    exit 1
  fi
else
  docker run -d --rm --name "$container_name" -p 127.0.0.1:3479:3478/udp \
    coturn/coturn:4.7.0 --listening-ip=0.0.0.0 --no-dtls "${turn_args[@]}" >/dev/null
fi

export GHOSTCHAT_TURN_FILE="$turn_dir/runtime.json"
if [[ "${GHOSTCHAT_FIXTURE_EXACT:-}" == 1 ]]; then
  pnpm exec playwright test -g 'relay-only'
else
  pnpm test:e2e -g 'relay-only'
fi
