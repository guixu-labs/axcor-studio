FROM public.ecr.aws/docker/library/debian:bookworm-slim
ARG DEBIAN_MIRROR=deb.debian.org
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=bind,source=kasm.deb,target=/tmp/kasm.deb \
    echo 'path-include /usr/share/locale/zh_CN/*' >> /etc/dpkg/dpkg.cfg.d/docker \
    && rm -f /etc/apt/apt.conf.d/docker-clean && sed -i "s|deb.debian.org|$DEBIAN_MIRROR|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=5 install -y --no-install-recommends \
    /tmp/kasm.deb ca-certificates fonts-noto-cjk libasound2 libgbm1 libgtk-3-0 libnss3 libxss1 libxtst6 \
    xfce4 xfce4-terminal thunar dbus-x11 x11-utils x11-xserver-utils xclip xdotool net-tools locales \
    fcitx5 fcitx5-chinese-addons fcitx5-frontend-gtk3 fcitx5-module-xorg \
    python3 git curl unzip libnss-wrapper xdg-utils openssh-client \
    && localedef -i zh_CN -f UTF-8 zh_CN.UTF-8 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/studio
RUN --mount=type=bind,source=electron.zip,target=/tmp/electron.zip unzip -q /tmp/electron.zip -d /opt/electron
RUN --mount=type=bind,source=opencode.tgz,target=/tmp/opencode.tgz \
    tar -xzf /tmp/opencode.tgz --strip-components=2 -C /opt package/bin/opencode && /opt/opencode --version
# Bun loads native OpenTUI libraries from TMPDIR. Docker's /tmp is mounted noexec.
RUN printf '%s\n' '#!/bin/sh' 'set -eu' 'export TMPDIR="$HOME/.cache/opencode/tmp"' \
    'mkdir -p "$TMPDIR"' 'exec /opt/opencode "$@"' > /usr/local/bin/opencode \
    && chmod 755 /usr/local/bin/opencode
COPY opencode.desktop /usr/share/applications/opencode.desktop
RUN sed -i 's/xfce4-web-browser.desktop/opencode.desktop/' /etc/xdg/xfce4/panel/default.xml
COPY agent/ /opt/agent/
COPY app/ /opt/studio/
COPY pair.html /usr/share/kasmvnc/www/pair.html
COPY desktop-entry.sh /opt/desktop-entry.sh
ENTRYPOINT ["bash", "/opt/desktop-entry.sh"]
