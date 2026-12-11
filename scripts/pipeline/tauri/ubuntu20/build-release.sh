#!/usr/bin/env bash
set -euo pipefail

release_tag=${1:?Ubuntu 20.04 release tag required}
output_dir=${2:?Output directory required}
if [[ ! "$release_tag" =~ ^v([0-9]+\.[0-9]+\.[0-9]+)-ubuntu20\.([1-9][0-9]*)$ ]]; then
  printf 'Invalid Ubuntu 20.04 release tag: %s\n' "$release_tag" >&2
  exit 2
fi
desktop_version=${BASH_REMATCH[1]}
revision=${BASH_REMATCH[2]}
test "$(getconf GNU_LIBC_VERSION)" = 'glibc 2.31'
test "$(node -p 'require("./apps/ui/package.json").version')" = "$desktop_version"
cli_version=$(node -p 'require("./apps/cli/package.json").version')-ubuntu20.$revision
deb=happier-ubuntu20_${desktop_version}+ubuntu20.${revision}_amd64.deb
cli=happier-dev-cli-${cli_version}.tgz

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/bin" "$output_dir"
output_dir=$(realpath "$output_dir")

# Use the pinned local Bun runtime for hsetup, including the executable that Bun embeds.
cat > "$scratch/bin/bun" <<'BUN'
#!/bin/sh
bun_runtime=/opt/bun/node_modules/@oven/bun-linux-x64-baseline/bin/bun
if [ "${1:-}" = build ] && [ "${2:-}" = --compile ]; then
  exec "$bun_runtime" "$@" "--compile-executable-path=$bun_runtime"
fi
exec "$bun_runtime" "$@"
BUN
chmod +x "$scratch/bin/bun"
export PATH="$scratch/bin:$PATH"
export CI=true EXPO_NO_TELEMETRY=1 ONNXRUNTIME_NODE_INSTALL_CUDA=skip
export HAPPIER_INSTALL_SCOPE=ui,cli,protocol,agents,cli-common,release-runtime,transfers,connection-supervisor,audio-stream-native,sherpa-native

bash scripts/ci/yarn-install-with-retry.sh --frozen-lockfile --ignore-engines --non-interactive --network-timeout 600000
# WebKitGTK 2.38 needs the legacy media-query syntax retained by this target.
BROWSERSLIST='defaults, safari 16.0' yarn -s --cwd apps/ui tauri:prepare:build
HAPPIER_UBUNTU20_REVISION="$revision" node scripts/pipeline/tauri/build-ubuntu20-desktop.mjs "$output_dir"

HAPPIER_CLI_BUILD_VERSION="$cli_version" yarn -s --cwd apps/cli build
(
  cd apps/cli
  node scripts/syncPackageDist.mjs
  node scripts/bundleWorkspaceDeps.mjs
)

# Bundle Focal-built node-pty so the user's npm install does not need a compiler.
stage="$scratch/cli-package"
mkdir -p "$stage/node_modules"
cp -a apps/cli/{bin,dist,package-dist,scripts,tools,package.json} "$stage/"
cp -a apps/cli/node_modules/@happier-dev "$stage/node_modules/"
node --input-type=module - "$stage" "$cli_version" <<'JS'
import { cpSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const [, , stage, version] = process.argv;
const cliRequire = createRequire(resolve('apps/cli/package.json'));
const ptyRoot = dirname(cliRequire.resolve('node-pty/package.json'));
const ptyRequire = createRequire(join(ptyRoot, 'package.json'));
const stageModules = join(stage, 'node_modules');
const stagedPty = join(stageModules, 'node-pty');
cpSync(dirname(cliRequire.resolve('tweetnacl/package.json')), join(stageModules, 'tweetnacl'), { recursive: true });
cpSync(dirname(ptyRequire.resolve('node-addon-api/package.json')), join(stageModules, 'node-addon-api'), { recursive: true });
cpSync(ptyRoot, stagedPty, { recursive: true });
const compiled = join(stagedPty, 'build/Release/pty.node');
const prebuilt = join(stagedPty, 'prebuilds/linux-x64/pty.node');
if (existsSync(compiled)) {
  mkdirSync(dirname(prebuilt), { recursive: true });
  copyFileSync(compiled, prebuilt);
}
if (!existsSync(prebuilt)) throw new Error('Missing the Ubuntu 20.04 node-pty binary');
rmSync(join(stagedPty, 'build'), { recursive: true, force: true });
createRequire(join(stage, 'package.json'))('node-pty');

const manifestPath = join(stage, 'package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
manifest.version = version;
manifest.bundledDependencies = [...new Set([...manifest.bundledDependencies, 'node-pty'])];
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
JS
(
  cd "$stage"
  npm pack --ignore-scripts --pack-destination "$output_dir"
)

test "$(dpkg-deb -f "$output_dir/$deb" Package)" = 'happier-ubuntu-20-04'
test "$(dpkg-deb -f "$output_dir/$deb" Version)" = "$desktop_version+ubuntu20.$revision"
dpkg-deb -x "$output_dir/$deb" "$scratch/desktop"
ldd -r "$scratch/desktop/usr/bin/happier-desktop-ubuntu20" > "$scratch/desktop-ldd"
grep -q 'libwebkit2gtk-4.0.so.37' "$scratch/desktop-ldd"
if grep -Eq 'not found|undefined symbol' "$scratch/desktop-ldd"; then
  cat "$scratch/desktop-ldd" >&2
  exit 1
fi

npm install --prefix "$scratch/install" --no-audit --no-fund "$output_dir/$cli"
test "$("$scratch/install/node_modules/.bin/happier" --version)" = "$cli_version"
(
  cd "$scratch/install/node_modules/@happier-dev/cli"
  node --input-type=commonjs -e '
    const terminal = require("node-pty").spawn("/bin/echo", ["ubuntu20-pty-ok"]);
    let text = "";
    terminal.onData((data) => { text += data; });
    terminal.onExit(({ exitCode }) => {
      if (exitCode !== 0 || !text.includes("ubuntu20-pty-ok")) process.exitCode = 1;
    });
  '
)

cd "$output_dir"
sha256sum "$deb" "$cli" > SHA256SUMS
sha256sum -c SHA256SUMS
