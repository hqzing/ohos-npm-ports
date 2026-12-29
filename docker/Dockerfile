FROM ghcr.io/hqzing/dockerharmony:7.0

ENV LANG=C.UTF-8
ENV LC_ALL=C.UTF-8

# brew shellenv 变量
ENV PATH="/storage/Users/currentUser/.harmonybrew/bin:/storage/Users/currentUser/.harmonybrew/sbin:${PATH}"
ENV HOMEBREW_PREFIX="/storage/Users/currentUser/.harmonybrew"
ENV HOMEBREW_CELLAR="/storage/Users/currentUser/.harmonybrew/Cellar"
ENV HOMEBREW_REPOSITORY="/storage/Users/currentUser/.harmonybrew/Homebrew"
ENV INFOPATH="/storage/Users/currentUser/.harmonybrew/share/info"

RUN curl -fLO https://github.com/Harmonybrew/ohos-zsh/releases/download/5.9/zsh-5.9-ohos-arm64.tar.gz && \
    tar -zxf zsh-5.9-ohos-arm64.tar.gz -C /opt && \
    rm zsh-5.9-ohos-arm64.tar.gz && \
    ln -s /opt/zsh-5.9-ohos-arm64/bin/zsh /usr/bin/zsh && \
    zsh -c "$(curl -fsSL https://harmonybrew.atomgit.com/install.sh)" && \
    brew install -y gawk && \
    brew install -y node python@3.14 devel-base git rust bash openssh ohos-selfsign && \
    echo 'alias ls="ls --color=auto"' >> /root/.mkshrc && \
    echo 'alias grep="grep --color=auto"' >> /root/.mkshrc && \
    cp /root/.mkshrc /root/.bashrc

# versioned Python 的 python、python3 等兼容别名位于 libexec/bin。
ENV PATH="/storage/Users/currentUser/.harmonybrew/opt/python@3.14/libexec/bin:${PATH}"
ENV HOMEBREW_NO_INSTALL_UPGRADE="1"

# 预置时间服务桩，使容器环境更接近真机。
RUN <<'EOF'
set -eu
mkdir -p /system
if [ ! -e /system/lib64 ]; then
  ln -s /lib64 /system/lib64
fi
mkdir -p /system/lib64/ndk
cat > /tmp/time_service.c <<'C_EOF'
#include <stdint.h>
#include <stdio.h>
uint32_t OH_TimeService_GetTimeZone(char *timeZone, uint32_t len) {
    if (timeZone != 0 && len > 0) {
        snprintf(timeZone, len, "Asia/Shanghai");
    }
    return 0;
}
C_EOF
clang -shared -fPIC /tmp/time_service.c -o /system/lib64/ndk/libtime_service_ndk.so
rm /tmp/time_service.c
EOF

# Install Node.js and Pi Coding Agent independently of Homebrew for AI workflows.
RUN <<'EOF'
set -eu
cd /opt
node_version=v26.15.1
node_archive="node-${node_version}-openharmony-arm64.tar.gz"
curl -fLO "https://github.com/ohos-node/ohos-node/releases/download/${node_version}/${node_archive}"
echo "efc8b413adf2bd8a30d02e404827dfbd801133e6a7080b9738f906c8f2cdf112  ${node_archive}" | sha256sum -c
mkdir -p /opt/pi-coding-agent/bin
tar -zxf "$node_archive" -C /opt/pi-coding-agent
mv "/opt/pi-coding-agent/node-${node_version}-openharmony-arm64" /opt/pi-coding-agent/node
rm "$node_archive"
/opt/pi-coding-agent/node/bin/node --version
env PATH="/opt/pi-coding-agent/node/bin:$PATH" /opt/pi-coding-agent/node/bin/npm install -g \
  --prefix /opt/pi-coding-agent/node \
  --ignore-scripts \
  --no-audit \
  --no-fund \
  @earendil-works/pi-coding-agent@1.12.0
cat > /opt/pi-coding-agent/bin/pi <<'PI_EOF'
#!/bin/sh
exec /opt/pi-coding-agent/node/bin/node /opt/pi-coding-agent/node/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js "$@"
PI_EOF
chmod 0755 /opt/pi-coding-agent/bin/pi
PI_OFFLINE=1 /opt/pi-coding-agent/bin/pi --version
EOF

WORKDIR /root

CMD ["/bin/sh"]
