#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

# Only ship the service packages. Developer homes, credentials, databases and caches stay outside.
runtime="$PWD/.runtime"
insight="$runtime/insight/lib/node_modules/context-insight"
test -f "$insight/.next/BUILD_ID" || { echo 'Run bash scripts/prepare-runtime.sh first' >&2; exit 1; }
stage=$(mktemp -d "$runtime/bundle.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/bin"
cp "$(node -p 'process.execPath')" "$stage/bin/node"

# A venv references its build host. Copy a standalone interpreter and install into its own site directory.
if ! python=$(uv python find --managed-python --no-project 3.12); then
  uv python install --no-bin 3.12
  python=$(uv python find --managed-python --no-project 3.12)
fi
prefix=$("$python" -I -c 'import sys,os; print(os.path.realpath(sys.base_prefix))')
mkdir "$stage/python"
COPYFILE_DISABLE=1 tar -cf - --exclude 'site-packages' --exclude '__pycache__' -C "$prefix" \
  bin/python3 bin/python3.12 lib | tar -xf - -C "$stage/python"
release=$(node -p 'require("./package.json").runtimeDependencies.axcor.release')
wheels="$runtime/wheels/$release"
kernel=$(node -p 'require("./package.json").runtimeDependencies.axcor["workflow-controller-kernel"]')
graph=$(node -p 'require("./package.json").runtimeDependencies.axcor["workflow-controller-plugin-graph"]')
breather=$(node -p 'require("./package.json").runtimeDependencies.axcor["workflow-controller-plugin-breather"]')
traceback=$(node -p 'require("./package.json").runtimeDependencies.axcor["workflow-controller-plugin-agent-traceback"]')
uv pip install --python "$stage/python/bin/python3" --target "$stage/python/lib/python3.12/site-packages" \
  "$wheels/workflow_controller_kernel-$kernel-py3-none-any.whl" \
  "$wheels/workflow_controller_plugin_graph-$graph-py3-none-any.whl" \
  "$wheels/workflow_controller_plugin_breather-$breather-py3-none-any.whl" \
  "$wheels/workflow_controller_plugin_agent_traceback-$traceback-py3-none-any.whl" -r "$insight/smart-agent/requirements.txt"
ln -s ../python/bin/python3 "$stage/bin/python3"
ln -s python3 "$stage/bin/python"
ln -s ../context-insight/bin/context-insight.mjs "$stage/bin/context-insight"
cat > "$stage/bin/workflow-controller" <<'LAUNCH'
#!/bin/sh
exec "$(dirname "$0")/python3" -I -m workflow_controller "$@"
LAUNCH
chmod +x "$stage/bin/workflow-controller"
COPYFILE_DISABLE=1 tar -czf "$runtime/services.tar.gz" --exclude '__pycache__' --exclude '.next/cache' \
  -C "$stage" bin python -C "$runtime/insight/lib/node_modules" context-insight
shasum -a 256 "$runtime/services.tar.gz" | cut -d' ' -f1 > "$runtime/services.sha256"
