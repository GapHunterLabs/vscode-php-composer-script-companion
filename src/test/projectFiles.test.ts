import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DOCS_FILES, MAX_FILE_BYTES, MAX_SUBFOLDER_READMES, locateProjectFiles, readProjectFiles } from '../projectFiles';
import { makeTree, nodeFs } from './nodeFs';

async function labels(files: Record<string, string>, composerDir = '', workspaceRelative: string | null = null): Promise<string[]> {
  const tree = makeTree(files);
  try {
    const dir = composerDir === '' ? tree.root : `${tree.root}/${composerDir}`;
    const root = workspaceRelative === null ? null : workspaceRelative === '' ? tree.root : `${tree.root}/${workspaceRelative}`;
    const located = await locateProjectFiles(nodeFs, dir, root);
    return located.files.map((f) => f.label);
  } finally {
    tree.cleanup();
  }
}

test('locate: a project with no CI or docs at all', async () => {
  assert.deepEqual(await labels({ 'composer.json': '{}' }), []);
});

test('locate: every place real projects invoke scripts (IntelliJ parity)', async () => {
  const expected = [
    'CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'Makefile', 'package.json', 'captainhook.json',
    'grumphp.yml.dist', '.travis.yml', 'bitbucket-pipelines.yml', 'Jenkinsfile', 'azure-pipelines.yml',
    '.gitlab-ci.yml', '.circleci/config.yml', '.github/workflows/ci.yml', '.github/workflows/release.yaml',
    'Dockerfile', 'docker-compose.yml', 'compose.yaml',
    'build.sh', 'bin/build.sh', 'scripts/ci.sh', 'build/release.sh', '.github/actions/setup/action.yml',
    '.github/actions/other/action.yaml', 'tests/README.md',
    'AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md', 'docs/DEVELOPER.md', 'doc/release.md',
    'docs/meta/contributing.md',
  ];
  const files: Record<string, string> = { 'composer.json': '{}' };
  for (const path of expected) files[path] = 'composer test';
  assert.deepEqual(new Set(await labels(files)), new Set(expected));
});

test('locate: files that never run scripts are not read', async () => {
  const found = await labels({
    'composer.json': '{}',
    'src/Foo.php': 'composer test',
    'bin/console': 'composer test',
    'vendor/acme/pkg/README.md': 'composer test',
    'vendor/README.md': 'composer test',
    'node_modules/x/README.md': 'composer test',
    'docs/a/b/too-deep.md': 'composer test',
    '.idea/README.md': 'composer test',
    'docs/vendor/x.md': 'composer test',
    'docs/notes.txt': 'composer test',
    '.github/workflows/notes.md': 'composer test',
    'src/deep/README.md': 'composer test',
  });
  assert.deepEqual(found, []);
});

test('locate: fixed names are matched ignoring case, exact name first', async () => {
  const tree = makeTree({ 'composer.json': '{}', 'readme.md': 'composer fix', 'makefile': 'lint:\n\tcomposer lint', 'Docs/Setup.MD': 'x' });
  try {
    const located = await locateProjectFiles(nodeFs, tree.root, null);
    assert.equal(located.readme?.label, 'readme.md');
    const found = located.files.map((f) => f.label);
    assert.ok(found.includes('makefile'));
    assert.ok(found.includes('Docs/Setup.MD'));
  } finally {
    tree.cleanup();
  }
});

test('locate: a folder named like a fixed file is not read as a file', async () => {
  assert.deepEqual(await labels({ 'composer.json': '{}', 'Makefile/x.txt': 'x', 'Jenkinsfile/y': 'y' }), []);
});

test('locate: docs are capped at MAX_DOCS_FILES', async () => {
  const files: Record<string, string> = { 'composer.json': '{}' };
  for (let i = 0; i < MAX_DOCS_FILES + 5; i++) files[`docs/page-${String(i).padStart(3, '0')}.md`] = 'x';
  assert.equal((await labels(files)).length, MAX_DOCS_FILES);
});

test('locate: docs exactly at the cap are all read', async () => {
  const files: Record<string, string> = { 'composer.json': '{}' };
  for (let i = 0; i < MAX_DOCS_FILES; i++) files[`docs/page-${String(i).padStart(3, '0')}.md`] = 'x';
  assert.equal((await labels(files)).length, MAX_DOCS_FILES);
});

test('locate: READMEs one folder down are capped at MAX_SUBFOLDER_READMES', async () => {
  const files: Record<string, string> = { 'composer.json': '{}' };
  for (let i = 0; i < MAX_SUBFOLDER_READMES + 3; i++) files[`pkg${String(i).padStart(2, '0')}/README.md`] = 'x';
  assert.equal((await labels(files)).length, MAX_SUBFOLDER_READMES);
});

test('read: a file over MAX_FILE_BYTES is left out, one at the limit is read', async () => {
  const tree = makeTree({
    'composer.json': '{}',
    'AGENTS.md': 'a'.repeat(MAX_FILE_BYTES + 1),
    'CLAUDE.md': 'b'.repeat(MAX_FILE_BYTES),
  });
  try {
    const located = await locateProjectFiles(nodeFs, tree.root, null);
    const { files } = await readProjectFiles(nodeFs, located);
    assert.equal(files.has('AGENTS.md'), false);
    assert.equal(files.get('CLAUDE.md')?.length, MAX_FILE_BYTES);
  } finally {
    tree.cleanup();
  }
});

// ---- monorepos: the scope rule ----

test('monorepo: CI at the workspace root is read for a package below it', async () => {
  const found = await labels(
    { 'packages/api/composer.json': '{}', '.github/workflows/ci.yml': 'composer test', 'Makefile': 'x', 'Jenkinsfile': 'x' },
    'packages/api',
    '',
  );
  assert.deepEqual(found, ['Jenkinsfile (workspace root)', 'Makefile (workspace root)', '.github/workflows/ci.yml (workspace root)']);
});

test('monorepo: only CI and build files at the root, never its docs, READMEs or shell scripts', async () => {
  const found = await labels(
    {
      'packages/api/composer.json': '{}',
      'CONTRIBUTING.md': 'x',
      'AGENTS.md': 'x',
      'docs/a.md': 'x',
      'build.sh': 'x',
      'other/README.md': 'x',
      'Dockerfile': 'x',
    },
    'packages/api',
    '',
  );
  assert.deepEqual(found, []);
});

test('monorepo: folders in between are not read', async () => {
  const found = await labels(
    { 'packages/api/composer.json': '{}', 'packages/Makefile': 'x', 'packages/.github/workflows/ci.yml': 'x' },
    'packages/api',
    '',
  );
  assert.deepEqual(found, []);
});

test('monorepo: nothing above the workspace folder is read', async () => {
  const found = await labels({ 'ws/packages/api/composer.json': '{}', 'Makefile': 'x', 'ws/Makefile': 'y' }, 'ws/packages/api', 'ws');
  assert.deepEqual(found, ['Makefile (workspace root)']);
});

test('monorepo: the closest file comes first', async () => {
  const found = await labels({ 'packages/api/composer.json': '{}', 'packages/api/Makefile': 'x', 'Makefile': 'y' }, 'packages/api', '');
  assert.deepEqual(found, ['Makefile', 'Makefile (workspace root)']);
});

test('monorepo: composer.json at the root is read once, without the root label', async () => {
  const found = await labels({ 'composer.json': '{}', 'Makefile': 'x' }, '', '');
  assert.deepEqual(found, ['Makefile']);
});

test('monorepo: a file outside every workspace folder reads only its own folder', async () => {
  const found = await labels({ 'packages/api/composer.json': '{}', 'Makefile': 'x' }, 'packages/api', null);
  assert.deepEqual(found, []);
});

test('monorepo: a workspace root that does not contain the composer.json is ignored', async () => {
  const found = await labels({ 'a/composer.json': '{}', 'b/Makefile': 'x' }, 'a', 'b');
  assert.deepEqual(found, []);
});

test('monorepo: a sibling folder sharing a name prefix is not an ancestor', async () => {
  const found = await labels({ 'api2/composer.json': '{}', 'api/Makefile': 'x' }, 'api2', 'api');
  assert.deepEqual(found, []);
});
