import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WatchedDocument, documentsToRefresh, isIgnoredPath, pathKey } from '../refreshRouting';

test('pathKey: only a leading Windows drive letter is lower-cased', () => {
  assert.equal(pathKey('/C:/Proj/Makefile'), '/c:/Proj/Makefile');
  assert.equal(pathKey('/c:/Proj/Makefile'), '/c:/Proj/Makefile');
  assert.equal(pathKey('/home/Me/Makefile'), '/home/Me/Makefile');
  assert.equal(pathKey('/ws/C:/x'), '/ws/C:/x');
  assert.equal(pathKey('C:/x'), 'C:/x');
  assert.equal(pathKey('/CD:/x'), '/CD:/x');
  assert.equal(pathKey(''), '');
});

// Windows: the document was opened as `code C:\proj ...` (upper case), the OS watcher reports `/c:/`.
const upper: WatchedDocument = {
  key: 'file:///c%3A/proj/composer.json',
  composerDir: '/C:/proj',
  workspaceRoot: '/C:/proj',
  readPaths: new Set(['/C:/proj/Makefile']),
};

test('drive letter case: change, create and delete events still reach the document', () => {
  assert.deepEqual(documentsToRefresh('change', '/c:/proj/Makefile', [upper]), [upper.key]);
  assert.deepEqual(documentsToRefresh('create', '/c:/proj/bin/deploy.sh', [upper]), [upper.key]);
  assert.deepEqual(documentsToRefresh('delete', '/c:/proj/.gitlab-ci.yml', [upper]), [upper.key]);
  // And the other way round: a document opened with `/c:/`, an event spelled `/C:/`.
  const lower = { ...upper, composerDir: '/c:/proj', workspaceRoot: '/c:/proj', readPaths: new Set(['/c:/proj/Makefile']) };
  assert.deepEqual(documentsToRefresh('change', '/C:/proj/Makefile', [lower]), [lower.key]);
});

test('drive letter case: other drives, other folders and the rest of the path still differ', () => {
  assert.deepEqual(documentsToRefresh('change', '/d:/proj/Makefile', [upper]), []);
  assert.deepEqual(documentsToRefresh('change', '/c:/proj2/Makefile', [upper]), []);
  assert.deepEqual(documentsToRefresh('change', '/c:/PROJ/Makefile', [upper]), []);
  assert.deepEqual(documentsToRefresh('create', '/c:/proj-old/x.sh', [upper]), []);
  assert.deepEqual(documentsToRefresh('create', '/c:/proj/vendor/x/Makefile', [upper]), []);
});

const api: WatchedDocument = {
  key: 'file:///ws/packages/api/composer.json',
  composerDir: '/ws/packages/api',
  workspaceRoot: '/ws',
  readPaths: new Set(['/ws/packages/api/Makefile', '/ws/.github/workflows/ci.yml', '/ws/packages/api/README.md']),
};
const web: WatchedDocument = {
  key: 'file:///ws/packages/web/composer.json',
  composerDir: '/ws/packages/web',
  workspaceRoot: '/ws',
  readPaths: new Set(['/ws/packages/web/Makefile']),
};

test('ignored paths: vendor, node_modules and .git at any depth', () => {
  assert.equal(isIgnoredPath('/ws/vendor/acme/pkg/README.md'), true);
  assert.equal(isIgnoredPath('/ws/packages/api/vendor/x/Makefile'), true);
  assert.equal(isIgnoredPath('/ws/node_modules/x/package.json'), true);
  assert.equal(isIgnoredPath('/ws/.git/hooks/pre-commit.sh'), true);
  assert.equal(isIgnoredPath('/ws/vendors/README.md'), false);
  assert.equal(isIgnoredPath('/ws/my-vendor/README.md'), false);
  assert.equal(isIgnoredPath('/ws/.github/workflows/ci.yml'), false);
});

test('500 events inside vendor/ and node_modules/ refresh nothing', () => {
  let refreshes = 0;
  // Inside the package's own folder, where any other new file would trigger a re-check.
  for (let i = 0; i < 250; i++) {
    refreshes += documentsToRefresh('create', `/ws/packages/api/vendor/pkg${i}/README.md`, [api, web]).length;
    refreshes += documentsToRefresh('delete', `/ws/packages/api/node_modules/p${i}/Makefile`, [api, web]).length;
  }
  assert.equal(refreshes, 0);
});

test('a change refreshes only the documents that read that file', () => {
  assert.deepEqual(documentsToRefresh('change', '/ws/packages/api/Makefile', [api, web]), [api.key]);
  assert.deepEqual(documentsToRefresh('change', '/ws/.github/workflows/ci.yml', [api, web]), [api.key]);
  assert.deepEqual(documentsToRefresh('change', '/ws/packages/other/Makefile', [api, web]), []);
});

test('a created or deleted file refreshes the documents whose scope contains it', () => {
  assert.deepEqual(documentsToRefresh('create', '/ws/packages/api/AGENTS.md', [api, web]), [api.key]);
  assert.deepEqual(documentsToRefresh('delete', '/ws/Makefile', [api, web]), [api.key, web.key]);
  assert.deepEqual(documentsToRefresh('create', '/ws/.github/workflows/new.yaml', [api, web]), [api.key, web.key]);
  assert.deepEqual(documentsToRefresh('create', '/ws/.GitHub/Actions/setup/action.yml', [api, web]), [api.key, web.key]);
  // Root docs, READMEs and shell scripts are not in the root scope.
  assert.deepEqual(documentsToRefresh('create', '/ws/CONTRIBUTING.md', [api, web]), []);
  assert.deepEqual(documentsToRefresh('create', '/ws/.github/workflows/notes.md', [api, web]), []);
  assert.deepEqual(documentsToRefresh('create', '/ws/packages/Makefile', [api, web]), []);
  assert.deepEqual(documentsToRefresh('create', '/elsewhere/Makefile', [api, web]), []);
  assert.deepEqual(documentsToRefresh('create', '/ws2/Makefile', [api, web]), []);
});

test('no open documents, nothing to refresh', () => {
  assert.deepEqual(documentsToRefresh('change', '/ws/Makefile', []), []);
});
