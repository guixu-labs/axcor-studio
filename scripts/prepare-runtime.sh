#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
runtime="$PWD/.runtime"

tools=(node npm uv curl)
home="$runtime/home"
mode="${1:-}"
if [ "$mode" = --insight-test ] || [ "$mode" = --service-tests ]; then
  tools=(node npm python3)
  if [ "$mode" = --service-tests ]; then
    tools+=(uv curl)
  fi
  home="$runtime/insight-test-home"
elif [ -n "$mode" ]; then
  echo 'Usage: bash scripts/prepare-runtime.sh [--insight-test|--service-tests]' >&2
  exit 2
fi
for tool in "${tools[@]}"; do
  command -v "$tool" >/dev/null || { printf 'Required command: %s\n' "$tool" >&2; exit 1; }
done
node -e 'const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 14)) {
  console.error("Context Insight requires Node.js >= 22.14.0");
  process.exit(1);
}'

mkdir -p "$home"
if [ -z "$mode" ]; then
  rm -f "$runtime/ready"
fi
runtime_dependencies="$(node <<'NODE'
const { runtimeDependencies } = require('./package.json');
const insight = runtimeDependencies?.['context-insight'];
const axcor = runtimeDependencies?.axcor;
const kernel = axcor?.['workflow-controller-kernel'];
const graph = axcor?.['workflow-controller-plugin-graph'];
const breather = axcor?.['workflow-controller-plugin-breather'];
const traceback = axcor?.['workflow-controller-plugin-agent-traceback'];
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const validVersion = value => typeof value === 'string' && version.test(value);
if (!validVersion(insight) || typeof axcor?.release !== 'string' ||
    !axcor.release.startsWith('v') || !validVersion(axcor.release.slice(1)) ||
    ![kernel, graph, breather, traceback].every(validVersion)) {
  throw new Error('Invalid runtimeDependencies in package.json: expected exact versions and an Axcor release tag');
}
console.log([insight, axcor.release, kernel, graph, breather, traceback].join(' '));
NODE
)"
read -r insight_version axcor_release kernel_version graph_version breather_version traceback_version \
  <<< "$runtime_dependencies"

export npm_config_cache="$runtime/npm-cache"
export electron_config_cache="${electron_config_cache:-$runtime/electron-cache}"
export UV_CACHE_DIR="$runtime/uv-cache"
export UV_PYTHON_INSTALL_DIR="$runtime/python"
unset ELECTRON_OVERRIDE_DIST_PATH ELECTRON_SKIP_BINARY_DOWNLOAD

if [ ! -f node_modules/electron/install.js ]; then
  ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --include=dev
fi
node node_modules/electron/install.js
test -x "$(node -p 'require("electron")')"

# Use npm's global layout inside this prefix so Insight's Next.js dependencies stay under its package directory.
insight_package="$runtime/insight/lib/node_modules/context-insight"
insight_bin="$runtime/insight/bin/context-insight"
if [ ! -x "$insight_bin" ] || ! node -e 'process.exit(require(process.argv[1]).version === process.argv[2] ? 0 : 1)' \
  "$insight_package/package.json" "$insight_version"; then
  npm_userconfig="$(npm config get userconfig)"
  HOME="$home" npm_config_userconfig="$npm_userconfig" \
    npm install --global --prefix "$runtime/insight" "context-insight@$insight_version"
fi

check_version() {
  local component="$1" expected="$2" actual="$3"
  if [ "$actual" != "$expected" ]; then
    printf '%s: expected version %s, got %s\n' "$component" "$expected" "$actual" >&2
    return 1
  fi
  printf '%s %s\n' "$component" "$actual"
}

insight_output="$(CONTEXT_INSIGHT_HOME="$home/.context-insight" "$insight_bin" --version)"
check_version 'Context Insight' "$insight_version" "${insight_output#Context-Insight v}"
# Let Prisma apply migrations to a local SQLite file on the first launch.
insight_home="$home/.context-insight"
(umask 077; mkdir -p "$insight_home"; touch "$insight_home/insight.db")
(
  cd "$insight_package"
  export HOME="$home" CONTEXT_INSIGHT_HOME="$insight_home"
  export DATABASE_URL="file:$insight_home/insight.db" CONTEXT_PROXY_DIR="$insight_home/proxy"
  unset INSIGHT_DIST_DIR
  # The npm install can leave Prisma's placeholder client in place.
  node node_modules/prisma/build/index.js generate
  node node_modules/prisma/build/index.js migrate deploy
  if [ ! -f .next/BUILD_ID ]; then
    node node_modules/next/dist/bin/next build
  fi
)

if [ -n "$mode" ]; then
  venv="$runtime/insight-python"
  if [ ! -x "$venv/bin/python" ]; then
    python3 -m venv "$venv"
  fi
  "$venv/bin/python" -m pip install -r "$insight_package/smart-agent/requirements.txt"
  if [ "$mode" = --insight-test ]; then exit 0; fi
fi

# Plugin wheels can keep the same filename across releases.
wheels="$runtime/wheels/$axcor_release"
release_url="https://github.com/guixu-labs/axcor/releases/download/$axcor_release"
mkdir -p "$wheels"
download_wheel() {
  local filename="$1" wheel="$wheels/$1"
  local attempt status code delay=1
  [ -f "$wheel" ] && return 0

  # Start each attempt at GitHub so it can issue a fresh release asset redirect.
  for attempt in 1 2 3 4 5; do
    printf '下载 %s (%s/5)\n' "$filename" "$attempt" >&2
    if status="$(curl --http1.1 --fail --silent --show-error --location --connect-timeout 30 --max-time 300 \
      --write-out '%{http_code}' --output "$wheel.part" "$release_url/$filename")"; then
      mv "$wheel.part" "$wheel"
      return 0
    else
      code=$?
    fi
    rm -f "$wheel.part"
    case "$code:$status" in
      5:*|6:*|7:*|16:*|18:*|28:*|52:*|55:*|56:*|92:*|22:408|22:429|22:5??) ;;
      *) break ;;
    esac
    [ "$attempt" -lt 5 ] || break
    printf '%s 秒后重试…\n' "$delay" >&2
    sleep "$delay"
    delay=$((delay * 2))
  done
  printf '下载失败，请检查网络或代理后重新运行脚本：%s/%s\n' "$release_url" "$filename" >&2
  printf '也可从上述官方地址下载完整文件，放到 %s 后重试。\n' "$wheel" >&2
  return "$code"
}
kernel="workflow_controller_kernel-$kernel_version-py3-none-any.whl"
graph="workflow_controller_plugin_graph-$graph_version-py3-none-any.whl"
breather="workflow_controller_plugin_breather-$breather_version-py3-none-any.whl"
traceback="workflow_controller_plugin_agent_traceback-$traceback_version-py3-none-any.whl"
download_wheel "$kernel"
download_wheel "$graph"
download_wheel "$breather"
download_wheel "$traceback"
uv venv --allow-existing --python 3.12 "$runtime/controller"
uv pip install --python "$runtime/controller/bin/python" \
  "$wheels/$kernel" "$wheels/$graph" "$wheels/$breather" "$wheels/$traceback"

kernel_output="$("$runtime/controller/bin/workflow-controller" --version)"
check_version 'Workflow Controller Kernel' "$kernel_version" "${kernel_output#workflow-controller, version }"
installed_graph="$(
  "$runtime/controller/bin/python" -c 'from importlib.metadata import version; print(version("workflow-controller-plugin-graph"))'
)"
installed_breather="$(
  "$runtime/controller/bin/python" -c 'from importlib.metadata import version; print(version("workflow-controller-plugin-breather"))'
)"
check_version 'Workflow Controller Graph' "$graph_version" "$installed_graph"
check_version 'Workflow Controller Breather' "$breather_version" "$installed_breather"
installed_traceback="$(
  "$runtime/controller/bin/python" -c \
    'from importlib.metadata import version; print(version("workflow-controller-plugin-agent-traceback"))'
)"
check_version 'Workflow Controller Agent Traceback' "$traceback_version" "$installed_traceback"
"$runtime/controller/bin/python" - <<'PYTHON'
from importlib.metadata import entry_points

plugins = entry_points(group="workflow_controller.plugins")
for name in ("graph", "breather", "agent_traceback"):
    try:
        plugins[name].load()
    except Exception as exc:
        raise SystemExit(f"Cannot load Workflow Controller plugin {name}: {exc}") from exc
PYTHON
"$runtime/controller/bin/workflow-controller" serve --help >/dev/null

if [ "$mode" = --service-tests ]; then exit 0; fi
touch "$runtime/ready"
printf '\n准备完成。请在仓库根目录执行 npm start。\n'
