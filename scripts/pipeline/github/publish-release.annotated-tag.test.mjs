import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('publishes against an existing annotated tag without moving it', { skip: process.platform === 'win32' }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'publish-annotated-release-'));
  const tag = 'v1.0.0-ubuntu20.1';
  const commit = 'a'.repeat(40);
  const annotatedTag = 'b'.repeat(40);
  try {
    writeFileSync(join(folder, 'gh'), `#!${process.execPath}
const args = process.argv.slice(2);
const [command, endpoint] = args;
if (command === 'api' && endpoint === 'repos/test/happier/git/ref/tags/${tag}') {
  console.log('${annotatedTag}');
} else if (command === 'api' && endpoint === 'repos/test/happier/commits/refs%2Ftags%2F${tag}') {
  console.log('${commit}');
} else if (args[0] === 'release' && args[1] === 'view') {
  if (args.includes('isDraft')) console.log('false');
} else {
  throw new Error('Unexpected GitHub mutation: ' + JSON.stringify(args));
}
`, { mode: 0o755 });
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('./publish-release.mjs', import.meta.url)),
      '--tag', tag, '--target-sha', commit, '--title', 'Ubuntu preview',
      '--rolling-tag', 'false', '--prerelease', 'true', '--generate-notes', 'false',
    ], {
      env: { ...process.env, PATH: `${folder}${delimiter}${process.env.PATH}`, GH_REPO: 'test/happier' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
