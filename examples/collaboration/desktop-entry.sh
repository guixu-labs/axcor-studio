#!/bin/bash
set -euo pipefail
umask 077
export DISPLAY=:99 HOME=/profile LANG=zh_CN.UTF-8 XDG_RUNTIME_DIR=/tmp/runtime
export XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_TYPE=x11
export GTK_IM_MODULE=fcitx QT_IM_MODULE=fcitx XMODIFIERS=@im=fcitx
export AXCOR_STUDIO_USER_DATA="$HOME/studio" COLLABORATOR_STUDIO_SOCKET=/tmp/axcor-model.sock
export COLLABORATOR_PROJECT_ROOT="/workspace/$COLLABORATOR_PROJECT_ID"
export AXCOR_COLLABORATION_HOME=/identity AXCOR_COLLABORATION_STATE=/queue
mkdir -p /tmp/.X11-unix "$AXCOR_STUDIO_USER_DATA" "$XDG_RUNTIME_DIR" "$HOME/Desktop" "$HOME/.config/fcitx5"

# Bind-mounted files retain the host UID. Give that UID a desktop login without running as root.
export USER="$DESKTOP_USER" LOGNAME="$DESKTOP_USER"
export NSS_WRAPPER_PASSWD=/tmp/passwd NSS_WRAPPER_GROUP=/etc/group
printf '%s:x:%s:%s::/profile:/bin/bash\n' "$USER" "$(id -u)" "$(id -g)" > "$NSS_WRAPPER_PASSWD"
cat /etc/passwd >> "$NSS_WRAPPER_PASSWD"
export LD_PRELOAD=libnss_wrapper.so
DBUS_SESSION_BUS_ADDRESS=$(dbus-daemon --session --fork --print-address=1)
export DBUS_SESSION_BUS_ADDRESS
if [ ! -f "$HOME/.config/fcitx5/profile" ]; then
  cat > "$HOME/.config/fcitx5/profile" <<'PROFILE'
[Groups/0]
Name=Default
Default Layout=us
DefaultIM=pinyin

[Groups/0/Items/0]
Name=keyboard-us
Layout=

[Groups/0/Items/1]
Name=pinyin
Layout=

[GroupOrder]
0=Default
PROFILE
fi
ln -sfnT /transfer "$HOME/Desktop/交换文件"
ln -sfnT "$COLLABORATOR_PROJECT_ROOT" "$HOME/Desktop/$COLLABORATOR_PROJECT_ID"
panel="$HOME/.config/xfce4/xfconf/xfce-perchannel-xml"
mkdir -p "$panel" "$HOME/.local/share/applications"
sed "s|^Path=.*|Path=$COLLABORATOR_PROJECT_ROOT|" /usr/share/applications/opencode.desktop \
  > "$HOME/.local/share/applications/opencode.desktop"
if [ ! -f "$panel/xfce4-panel.xml" ]; then
  cp /etc/xdg/xfce4/panel/default.xml "$panel/xfce4-panel.xml"
fi

# Keep the authenticated WebSocket on the published loopback port. No raw VNC or X11 TCP.
cat "$HOME/vnc-password" "$HOME/vnc-password" | kasmvncpasswd -u "$USER" -w -o /tmp/kasm-passwd
# HTTP Basic auth covers both the web client and WebSocket. Do not prompt for a second RFB password.
Xkasmvnc :99 -geometry 1440x900 -depth 24 -nolisten tcp -UseIPv6 0 -publicIP 127.0.0.1 \
  -SecurityTypes None -DisableBasicAuth 0 -websocketPort 6080 -httpd /usr/share/kasmvnc/www -KasmPasswordFile /tmp/kasm-passwd -sslOnly 0 &
for i in {1..100}; do
  if xdpyinfo >/dev/null 2>&1; then break; fi
  sleep .1
done
xdpyinfo >/dev/null
xfce4-session &
for i in {1..100}; do
  if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id'; then break; fi
  sleep .1
done
fcitx5 &
python3 -IB /opt/agent/collaboration_agent.py &
cd "$COLLABORATOR_PROJECT_ROOT"
/opt/electron/electron --no-sandbox --disable-gpu /opt/studio/build/main.js &
wait -n
