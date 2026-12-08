FROM ubuntu:20.04

ARG NODE_VERSION
ARG RUST_VERSION
ARG BUILD_UID=1000
ARG BUILD_GID=1000

RUN apt-get -o Acquire::Retries=3 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
    binutils build-essential ca-certificates curl dbus dpkg-dev fonts-dejavu-core g++-10 git \
    libayatana-appindicator3-dev libgtk-3-dev librsvg2-dev libssl-dev libwebkit2gtk-4.0-dev \
    patch pkg-config python3 xauth xvfb xz-utils \
    && rm -rf /var/lib/apt/lists/*

ENV PATH=/opt/node/bin:/opt/cargo/bin:$PATH \
    RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo \
    CC=gcc-10 CXX=g++-10 npm_config_nodedir=/opt/node

RUN set -eu; \
    archive="node-v${NODE_VERSION}-linux-x64.tar.xz"; \
    node_dist="https://nodejs.org/dist/v${NODE_VERSION}"; \
    cd /tmp; \
    curl --fail --silent --show-error --location --retry 3 -O "$node_dist/$archive" -O "$node_dist/SHASUMS256.txt"; \
    grep "  $archive\$" SHASUMS256.txt | sha256sum --check; \
    mkdir -p /opt/node; \
    tar -xJf "$archive" --directory /opt/node --strip-components=1; \
    rm "$archive" SHASUMS256.txt; \
    corepack enable; \
    npm install --prefix /opt/bun --ignore-scripts --no-audit --no-fund @oven/bun-linux-x64-baseline@1.4.4

RUN set -eu; \
    rustup_dist=https://static.rust-lang.org/rustup/archive/1.28.2/x86_64-unknown-linux-gnu; \
    cd /tmp; \
    curl --fail --silent --show-error --location --retry 3 -O "$rustup_dist/rustup-init" -O "$rustup_dist/rustup-init.sha256"; \
    sha256sum --check rustup-init.sha256; \
    chmod +x rustup-init; \
    ./rustup-init -y --no-modify-path --profile minimal --default-toolchain "$RUST_VERSION"; \
    rm rustup-init rustup-init.sha256; \
    groupadd --gid "$BUILD_GID" builder; \
    useradd --create-home --uid "$BUILD_UID" --gid "$BUILD_GID" builder; \
    chown -R builder:builder /opt/cargo /opt/rustup

USER builder
RUN corepack prepare yarn@1.22.22 --activate
WORKDIR /source
