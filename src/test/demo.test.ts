import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseComposerJson, scanUsage } from '../composerScripts';
import { locateProjectFiles, readProjectFiles } from '../projectFiles';
import { nodeFs, toPosix } from './nodeFs';

// The demo project on disk (demo/project-sources, documented in its README):
// every script is used a different way, and two are really unused.
const DEMO = toPosix(resolve(__dirname, '..', '..', 'demo', 'project-sources'));

async function audit(): Promise<Map<string, { verdict: string; reason: string }>> {
  const parsed = parseComposerJson(readFileSync(`${DEMO}/composer.json`, 'utf8'));
  assert.equal(parsed.kind, 'ok');
  const located = await locateProjectFiles(nodeFs, DEMO, DEMO);
  const { files, readme } = await readProjectFiles(nodeFs, located);
  const usages = scanUsage(parsed.kind === 'ok' ? parsed.scripts : [], files, readme);
  return new Map(usages.map((u) => [u.script.name, { verdict: u.verdict, reason: u.reason }]));
}

test('demo: every script gets the verdict its README documents', async () => {
  const verdicts = new Map([...(await audit())].map(([name, u]) => [name, u.verdict]));
  assert.deepEqual(
    verdicts,
    new Map([
      ['test', 'USED_IN_CI'],
      ['lint', 'USED_IN_OWN_COMPOSER_JSON'],
      ['phpunit', 'USED_IN_OWN_COMPOSER_JSON'],
      ['phpstan', 'USED_IN_CI'],
      ['smoke', 'USED_IN_CI'],
      ['release', 'USED_IN_CI'],
      ['docs:build', 'USED_IN_CI'],
      ['db:seed', 'USED_IN_CI'],
      ['agent:check', 'USED_IN_CI'],
      ['coverage', 'USED_IN_CI'],
      ['hook:pre-commit', 'USED_IN_CI'],
      ['legacy-import', 'ORPHANED'],
      ['fix', 'ORPHANED'],
    ]),
  );
});

test('demo: where each use was found', async () => {
  const reasons = new Map([...(await audit())].map(([name, u]) => [name, u.reason]));
  assert.equal(reasons.get('release'), 'called from Makefile');
  assert.equal(reasons.get('docs:build'), 'called from CONTRIBUTING.md');
  assert.equal(reasons.get('db:seed'), 'called from docs/setup/database.md');
  assert.equal(reasons.get('agent:check'), 'called from AGENTS.md');
  assert.equal(reasons.get('coverage'), 'called from bin/ci.sh');
  assert.equal(reasons.get('hook:pre-commit'), 'called from captainhook.json');
  assert.equal(reasons.get('smoke'), 'possibly called from .github/workflows/ci.yml, through a variable');
});
