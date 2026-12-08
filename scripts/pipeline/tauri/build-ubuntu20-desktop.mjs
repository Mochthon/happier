import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLinuxHsetupResourcesOverrideConfig } from './build-updater-artifacts.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const ui = join(repo, 'apps/ui');
const tauriSource = join(ui, 'src-tauri');
const compatibility = fileURLToPath(new URL('./ubuntu20/', import.meta.url));
const target = 'x86_64-unknown-linux-gnu';
const binaryName = 'happier-desktop-ubuntu20';
const registry = 'registry+https://github.com/rust-lang/crates.io-index';

// The two Soup2 crates enter Cargo.lock as local patches, so pin their upstream archives here.
const soup2 = [
  ['soup2', '0.2.1', 'b2b4d76501d8ba387cf0fefbe055c3e0a59891d09f0f995ae4e4b16f6b60f3c0'],
  ['soup2-sys', '0.2.0', '009ef427103fcb17f802871647a7fa6c60cbb654b4c4e4c0ac60a31c5f6dc9cf'],
];
const webkitCrates = [
  'javascriptcore-rs-sys', 'tauri', 'tauri-runtime', 'tauri-runtime-wry', 'webkit2gtk', 'webkit2gtk-sys', 'wry',
];

function run(command, args, options = {}) {
  return execFileSync(command, args, { stdio: 'inherit', ...options });
}

function capture(command, args) {
  return execFileSync(command, args, { encoding: 'utf8' }).trim();
}

function lockedCrates(lock) {
  const packages = lock.split('\n[[package]]\n').slice(1);
  return webkitCrates.map((name) => {
    const candidates = packages.filter((block) => block.startsWith(`name = "${name}"\n`)
      && block.includes(`\nsource = "${registry}"\n`));
    const version = candidates[0]?.match(/^version = "([^"]+)"/m)?.[1];
    const checksum = candidates[0]?.match(/^checksum = "([a-f0-9]{64})"/m)?.[1];
    if (candidates.length !== 1 || !version || !checksum) {
      throw new Error(`Expected a unique locked crates.io release for ${name}.`);
    }
    return [name, version, checksum];
  });
}

function stageCompatibilityCrates(work, crates) {
  const overrides = join(work, 'overrides');
  mkdirSync(overrides);
  for (const [name, version, checksum] of crates) {
    const filename = `${name}-${version}.crate`;
    const cached = process.env.HAPPIER_FOCAL_CRATE_CACHE;
    const archive = cached ? resolve(cached, filename) : join(work, filename);
    if (!cached) {
      run('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--output', archive,
        `https://static.crates.io/crates/${name}/${filename}`]);
    }
    if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== checksum) {
      throw new Error(`Checksum mismatch for ${filename}.`);
    }
    const destination = join(overrides, name);
    mkdirSync(destination);
    run('tar', ['-xzf', archive, '-C', destination, '--strip-components=1']);
  }
  run('patch', ['--batch', '--forward', '--fuzz=0', '-p1', '--input', join(compatibility, 'webkitgtk-4.0.patch')], { cwd: overrides });
  return overrides;
}

function assertFocalBinary(executable) {
  const elf = capture('objdump', ['-p', executable]);
  if (!elf.includes('file format elf64-x86-64')) throw new Error(`Expected an x86_64 ELF: ${executable}`);
  for (const match of elf.matchAll(/\bGLIBC_(\d+)\.(\d+)/g)) {
    if (Number(match[1]) > 2 || (Number(match[1]) === 2 && Number(match[2]) > 31)) {
      throw new Error(`${executable} needs ${match[0]}, which exceeds Ubuntu 20.04's GLIBC_2.31.`);
    }
  }
  return elf;
}

function finalizeDeb(source, work, destination) {
  const root = join(work, 'deb');
  run('dpkg-deb', ['--raw-extract', source, root]);
  const elf = assertFocalBinary(join(root, 'usr/bin', binaryName));
  if (!elf.includes('libwebkit2gtk-4.0.so.37') || /(?:webkit2gtk|javascriptcoregtk)-4\.1|libsoup-3/.test(elf)) {
    throw new Error('The packaged desktop binary must link to WebKitGTK 4.0.');
  }

  // Tauri's DEB bundler currently adds WebKitGTK 4.1 even when the ELF links against 4.0.
  const controlPath = join(root, 'DEBIAN/control');
  const control = readFileSync(controlPath, 'utf8');
  let replaced = 0;
  const updated = control.replace(/^Depends: (.*)$/m, (_line, dependencies) => {
    return 'Depends: ' + dependencies.split(',').map((dependency) => {
      if (!/^libwebkit2gtk-4\.1-0(?:\s+\([^)]+\))?$/.test(dependency.trim())) return dependency.trim();
      replaced += 1;
      return 'libwebkit2gtk-4.0-37 (>= 2.38)';
    }).join(', ');
  });
  if (replaced !== 1) throw new Error('Expected one WebKitGTK dependency from the Tauri DEB bundler.');
  writeFileSync(controlPath, updated);
  const pending = join(work, 'ubuntu20.deb');
  run('dpkg-deb', ['--root-owner-group', '--build', root, pending]);
  renameSync(pending, destination);
}

function build({ output, frontend, hsetup }) {
  const revision = process.env.HAPPIER_UBUNTU20_REVISION ?? '3';
  if (!/^[1-9][0-9]*$/.test(revision)) throw new Error('Expected a positive Ubuntu 20.04 package revision.');
  if (process.platform !== 'linux' || process.arch !== 'x64' || capture('getconf', ['GNU_LIBC_VERSION']) !== 'glibc 2.31') {
    throw new Error('Run the Ubuntu 20.04 desktop build on a glibc 2.31 x86_64 build host.');
  }
  run('pkg-config', ['--atleast-version=2.38', 'webkit2gtk-4.0']);
  run('pkg-config', ['--atleast-version=2.70', 'libsoup-2.4']);
  if (!statSync(join(frontend, 'index.html')).isFile()) throw new Error('Expected the exported Expo web app.');
  assertFocalBinary(hsetup);

  mkdirSync(output, { recursive: true });
  const work = mkdtempSync(join(output, '.ubuntu20-build-'));
  try {
    const stagedUi = join(work, 'ui');
    const stagedTauri = join(stagedUi, 'src-tauri');
    const lock = readFileSync(join(tauriSource, 'Cargo.lock'), 'utf8');
    const crates = [...lockedCrates(lock), ...soup2];
    const overrides = stageCompatibilityCrates(work, crates);

    const excluded = new Set(['.cargo', 'target', 'binaries'].map((name) => join(tauriSource, name)));
    cpSync(tauriSource, stagedTauri, { recursive: true, filter: (source) => !excluded.has(source) });
    cpSync(join(ui, 'package.json'), join(stagedUi, 'package.json'));
    symlinkSync(frontend, join(stagedUi, 'dist'), 'dir');
    run('patch', ['--batch', '--forward', '--fuzz=0', '-p1', '--input', join(compatibility, 'cargo-lock.patch')], { cwd: stagedTauri });

    mkdirSync(join(stagedTauri, '.cargo'));
    const patches = crates.map(([name]) => `${name} = { path = ${JSON.stringify(join(overrides, name))} }\n`);
    writeFileSync(join(stagedTauri, '.cargo/config.toml'), '[patch.crates-io]\n' + patches.join(''));

    const configPath = join(stagedTauri, 'tauri.conf.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.version += `+ubuntu20.${revision}`;
    config.productName = 'Happier Ubuntu 20.04';
    config.mainBinaryName = binaryName;
    config.identifier = 'dev.happier.app.ubuntu20';
    delete config.build.beforeBuildCommand;
    config.bundle = { ...config.bundle, ...resolveLinuxHsetupResourcesOverrideConfig().bundle, targets: ['deb'] };
    config.plugins.updater.endpoints = [];
    writeFileSync(configPath, JSON.stringify(config, null, 2));

    const targetDir = join(work, 'target');
    run(process.execPath, [join(ui, 'scripts/runTauriCli.mjs'), 'build', '--target', target, '--bundles', 'deb', '--', '--locked'], {
      cwd: stagedUi,
      env: { ...process.env, CARGO_TARGET_DIR: targetDir, HAPPIER_HSETUP_SIDECAR_SOURCE: hsetup },
    });
    const debDir = join(targetDir, target, 'release/bundle/deb');
    const debs = readdirSync(debDir).filter((file) => file.endsWith('.deb'));
    if (debs.length !== 1) throw new Error('Expected exactly one desktop DEB from Tauri.');
    const destination = join(output, `happier-ubuntu20_${config.version}_amd64.deb`);
    finalizeDeb(join(debDir, debs[0]), work, destination);
    console.log(destination);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const [output, frontend = join(ui, 'dist'), hsetup = join(repo, 'apps/bootstrap/dist/bin/hsetup')] = process.argv.slice(2);
if (!output || !existsSync(hsetup) || process.argv.length > 5) {
  console.error('Usage: node scripts/pipeline/tauri/build-ubuntu20-desktop.mjs <output-dir> [web-dist] [hsetup]');
  process.exitCode = 1;
} else {
  build({ output: resolve(output), frontend: resolve(frontend), hsetup: resolve(hsetup) });
}
