#!/bin/sh
# Disposable local demo only. Real users exchange just their public cards.
set -eu
umask 077
if [ "$(id -u)" = 0 ]; then
  echo "Run as a non-root user." >&2
  exit 1
fi
cd "$(dirname "$0")/../.."
if [ "${1:-}" = --desktops ]; then
  dir=${AXCOR_DESKTOP_DIR:?}
  mkdir "$dir"
else
  dir=$(mktemp -d "${TMPDIR:-/tmp}/axcor-peers.XXXXXXXX")
fi
alice_port=${AXCOR_ALICE_PORT:-18711}
bob_port=${AXCOR_BOB_PORT:-18712}
alice_endpoint="https://127.0.0.1:$alice_port"
bob_endpoint="https://127.0.0.1:$bob_port"
if [ "${1:-}" = --desktops ]; then
  alice_endpoint=https://alice:8710
  bob_endpoint=https://bob:8710
  mkdir "$dir/alice-home" "$dir/bob-home"
  for user in alice bob; do
    openssl rand -hex 4 > "$dir/$user-home/vnc-password"
  done
fi
alice=$(python3 -IB remote/collaboration_identity.py --home "$dir/alice" init \
  --user alice --agent author --project orders --endpoint "$alice_endpoint")
bob=$(python3 -IB remote/collaboration_identity.py --home "$dir/bob" init \
  --user bob --agent reviewer --project checkout --endpoint "$bob_endpoint")
pair_demo_peer() {
  for operation in connect allow; do
    python3 -IB remote/collaboration_identity.py --home "$dir/$1" "$operation" \
      "$dir/$2/identity.json" --pin "$3" >/dev/null
  done
}
pair_demo_peer alice bob "$bob"
pair_demo_peer bob alice "$alice"
mkdir "$dir/alice-queue" "$dir/bob-queue" "$dir/orders" "$dir/checkout"
printf 'client.submit_task(order)\n' > "$dir/orders/orders.py"
printf 'name: orders\n' > "$dir/orders/build.yaml"
cp -R examples/collaboration/example/. "$dir/checkout"
printf 'name: checkout\n' > "$dir/checkout/build.yaml"
cat > "$dir/compose.env" <<EOF
AXCOR_PEER_DIR='$dir'
AXCOR_PEER_USER=$(id -u):$(id -g)
AXCOR_PEER_ALICE_PORT=$alice_port
AXCOR_PEER_BOB_PORT=$bob_port
EOF
printf '%s\n' "$dir"
