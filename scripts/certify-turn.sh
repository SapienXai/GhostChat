#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

container_name="ghostchat-coturn-test-$$"
turn_pid=
proxy_pid=
turn_port=3479
client_port="$turn_port"
relay_min=49190
relay_max=49205
if [[ "${GHOSTCHAT_TURN_IMPAIRMENT:-}" == 1 ]]; then
  if [[ -z "${GHOSTCHAT_TURNSERVER:-}" ]]; then
    echo 'Set GHOSTCHAT_TURNSERVER to a native coturn executable for the loopback impairment probe.' >&2
    exit 1
  fi
  turn_port=37419
  client_port=37420
  relay_min=49206
  relay_max=49225
fi
turn_dir="$(mktemp -d)"
cleanup() {
  if [[ -n "$proxy_pid" ]]; then
    kill "$proxy_pid" 2>/dev/null || true
    wait "$proxy_pid" 2>/dev/null || true
  fi
  if [[ -n "$turn_pid" ]]; then
    kill "$turn_pid" 2>/dev/null || true
    wait "$turn_pid" 2>/dev/null || true
    if [[ "${GHOSTCHAT_TURN_IMPAIRMENT:-}" == 1 ]]; then
      awk '/no available ports/ { count++ } END { print "TURN port exhaustion events: " count + 0 }' "$turn_dir/server.log"
    fi
  elif [[ -z "${GHOSTCHAT_TURNSERVER:-}" ]]; then
    docker stop -t 1 "$container_name" >/dev/null 2>&1 || true
  fi
  node -e 'require("node:fs").rmSync(process.argv[1], {recursive: true, force: true})' "$turn_dir"
}
trap cleanup EXIT
temporary_credential="$(openssl rand -hex 24)"
TURN_TEST_CREDENTIAL="$temporary_credential" node -e '
  require("node:fs").writeFileSync(process.argv[1], JSON.stringify({
    urls:[`turn:127.0.0.1:${process.argv[2]}?transport=udp`], username:"ghostchat-test",
    credential:process.env.TURN_TEST_CREDENTIAL, expiresAt:Date.now()+3600000, relayOnly:process.env.GHOSTCHAT_TURN_FALLBACK_TEST!=="1"
  }),{mode:0o600})
' "$turn_dir/runtime.json" "$client_port"

turn_args=(
  --relay-ip=127.0.0.1 --min-port="$relay_min" --max-port="$relay_max" --realm=ghostchat.test
  --lt-cred-mech --user "ghostchat-test:$temporary_credential"
  --allow-loopback-peers --no-tls --no-cli --log-file=stdout
)
if [[ -n "${GHOSTCHAT_TURNSERVER:-}" ]]; then
  "$GHOSTCHAT_TURNSERVER" -n --listening-ip=127.0.0.1 --listening-port="$turn_port" \
    --pidfile="$turn_dir/turn.pid" --userdb="$turn_dir/turn.sqlite" "${turn_args[@]}" >"$turn_dir/server.log" 2>&1 &
  turn_pid=$!
  if [[ "${GHOSTCHAT_TURN_IMPAIRMENT:-}" == 1 ]]; then
    node tests/turn-impairment.mjs "$turn_port" "$client_port" "${GHOSTCHAT_TURN_LOSS_OFFSET:-0}" &
    proxy_pid=$!
  fi
  sleep 1
  if ! kill -0 "$turn_pid" 2>/dev/null; then
    echo 'The disposable coturn process exited before the probe started.' >&2
    exit 1
  fi
  if [[ -n "$proxy_pid" ]] && ! kill -0 "$proxy_pid" 2>/dev/null; then
    echo 'The disposable UDP proxy exited before the probe started.' >&2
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
