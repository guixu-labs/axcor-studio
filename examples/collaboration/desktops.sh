#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
example=examples/collaboration
state="$PWD/.runtime/desktops"
build=.runtime/desktop-build
umask 022

compose() {
  [ -f "$state/compose.env" ] || { echo "Run desktops.sh up first." >&2; exit 1; }
  mkdir -p "$state/alice-files" "$state/bob-files"
  docker compose -p axcor-desktops --env-file "$state/compose.env" -f "$example/docker-compose.desktops.yml" "$@"
}

download() {
  local output="$build/$1" url="$2" expected="$3"
  if [ -f "$output" ] && [ "$(shasum -a 256 "$output" | cut -d' ' -f1)" = "$expected" ]; then return; fi
  curl -fSL --retry 3 --connect-timeout 20 "$url" -o "$output.part"
  printf '%s  %s\n' "$expected" "$output.part" | shasum -a 256 -c -
  mv "$output.part" "$output"
}

build_image() {
  if [ ! -f node_modules/electron/checksums.json ]; then
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --include=dev
  fi
  case "$(docker version --format '{{.Server.Arch}}')" in
    arm64)
      arch=arm64
      kasm=b847429cbcf95736fdd5c3be682eea38cae4d689f012eec9c2d5f221b175d1c2
      integrity=WnlZe6BgxKMeauniWrfiKNSq2tkz4FGwAdsBMeN5WPwsxURVu6Qm2eQuv1SvmJYGEmNKxyVfX3m1worvcP+c9Q==
      ;;
    amd64)
      arch=x64
      kasm=5f4bfda43e89178782eac37ae463b1d95d16ac5e45da8b7989ec75404e764993
      integrity=SUQS023u46+2+wMUej1Cm8VSFpHUd2c6cO4m2r7suRaCgrdIjR1iXr7ebl31xb/gHzaYS65xnj1fxRqHpzhU1A==
      ;;
    *) echo 'Expected an arm64 or amd64 Linux Docker engine.' >&2; exit 1 ;;
  esac
  version=$(node -p 'require("electron/package.json").version')
  archive="electron-v$version-linux-$arch.zip"
  expected=$(node -p 'require("electron/checksums.json")[process.argv[1]]' "$archive")
  mkdir -p "$build/agent"
  mirror=${ELECTRON_MIRROR:-https://github.com/electron/electron/releases/download/}
  download electron.zip "${mirror%/}/${ELECTRON_CUSTOM_DIR:-v$version}/$archive" "$expected"
  release=https://github.com/kasmtech/KasmVNC/releases/download/v1.5.2
  download kasm.deb "$release/kasmvncserver_debian_bookworm_1.5.2_${arch/x64/amd64}.deb" "$kasm"
  cli=opencode-linux-$arch
  registry=${OPENCODE_REGISTRY:-https://registry.npmjs.org}
  if [ ! -f "$build/opencode.tgz" ] || [ "$(openssl dgst -sha512 -binary "$build/opencode.tgz" | openssl base64 -A)" != "$integrity" ]; then
    curl -fSL --retry 3 --connect-timeout 20 "${registry%/}/$cli/-/$cli-1.19.6.tgz" -o "$build/opencode.part"
    [ "$(openssl dgst -sha512 -binary "$build/opencode.part" | openssl base64 -A)" = "$integrity" ] || {
      echo 'OpenCode checksum mismatch' >&2; exit 1;
    }
    mv "$build/opencode.part" "$build/opencode.tgz"
  fi
  node scripts/build-e2e.mjs --collaboration-desktop
  cp remote/collaboration_*.py "$build/agent/"
  cp "$example/opencode.desktop" "$example/desktop-entry.sh" "$example/pair.html" "$build/"
  docker build --build-arg "DEBIAN_MIRROR=${DEBIAN_MIRROR:-deb.debian.org}" \
    -t axcor-collaboration-studio:local -f "$example/Studio.Dockerfile" "$build"
}

case "${1:-up}" in
  build) build_image; exit ;;
  up)
    build_image
    if [ ! -f "$state/compose.env" ]; then
      AXCOR_DESKTOP_DIR="$state" sh "$example/prepare-peers.sh" --desktops
    fi
    compose up -d --wait
    ;;
  start) compose up -d --wait --pull never ;;
  open)
    target=${2:-both}
    case "$target" in
      alice|bob) services=("$target") ;;
      both) services=(alice bob) ;;
      *) echo 'Usage: bash examples/collaboration/desktops.sh open [alice|bob|both]' >&2; exit 2 ;;
    esac
    if [ ! -f "$state/compose.env" ] || [ ! -f node_modules/electron/install.js ]; then
      echo '请先运行 bash examples/collaboration/desktops.sh up 初始化桌面。' >&2
      exit 1
    fi
    # A fresh desktop image build intentionally skips downloading the host binary.
    if ! env -u ELECTRON_SKIP_BINARY_DOWNLOAD -u ELECTRON_OVERRIDE_DIST_PATH node node_modules/electron/install.js ||
       ! electron=$(env -u ELECTRON_OVERRIDE_DIST_PATH node -p 'require("electron")') || [ ! -x "$electron" ]; then
      echo '本机 Electron 准备失败。可指定 ELECTRON_MIRROR 重试，或打开 http://127.0.0.1:16081/pair.html' >&2
      exit 1
    fi
    compose up -d --wait --no-recreate --pull never "${services[@]}"
    if [ "$(uname -s)" = Darwin ]; then
      app=$(cd "$(dirname "$electron")/../.." && pwd)
      open -n "$app" --args "$PWD/$example/desktop-viewer.mjs" "$target"
    else
      exec "$electron" "$PWD/$example/desktop-viewer.mjs" "$target"
    fi
    exit ;;
  down|ps|logs) compose "$1"; exit ;;
  info) ;;
  *) echo 'Usage: bash examples/collaboration/desktops.sh [up|build|start|open|info|ps|logs|down]' >&2; exit 2 ;;
esac
echo '双桌面 http://127.0.0.1:16081/pair.html'
echo '两个独立窗口 bash examples/collaboration/desktops.sh open（单开可在末尾加 alice 或 bob）'
for peer in alice bob; do
  echo "交换目录 $state/$peer-files"
  port=16081
  if [ "$peer" = bob ]; then port=16082; fi
  printf '%s http://127.0.0.1:%s/index.html?resize=scale\n' "$peer" "$port"
  printf 'KasmVNC 用户 %s，密码 %s\n' "$peer" "$(cat "$state/$peer-home/vnc-password")"
done
