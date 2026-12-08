/**
 * Integration checks inside a real extension host, on a copy of
 * demo/project-sources (only `legacy-import` and `fix` are unused there).
 * Plain async checks, run in order; the first failure rejects `run()`.
 */
import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { TestApi } from '../../extension';

const EXTENSION_ID = 'GapHunterLabs.php-composer-script-companion';
const HASHES = 'phpComposerScriptCompanion.review.seenFindingHashes';
const LEGACY = 'phpComposerScriptCompanion.review.seenFindings';
const ANSWERED = 'phpComposerScriptCompanion.review.answered';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(what: string, read: () => T, ok: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const start = Date.now();
  let value = read();
  while (!ok(value)) {
    if (Date.now() - start > timeoutMs) assert.fail(`timed out waiting for ${what}; last value: ${JSON.stringify(value)}`);
    await sleep(100);
    value = read();
  }
  return value;
}

function flaggedNames(uri: vscode.Uri): string[] {
  return vscode.languages
    .getDiagnostics(uri)
    .filter((d) => d.source === 'PHP Composer Script Companion')
    .map((d) => /^"(.+)" looks unused/.exec(d.message)?.[1] ?? `?${d.message}`)
    .sort();
}

const EXPECTED = ['fix', 'legacy-import'];
const same = (a: string[]): boolean => JSON.stringify(a) === JSON.stringify(EXPECTED);

function assertAnchors(document: vscode.TextDocument): void {
  for (const d of vscode.languages.getDiagnostics(document.uri)) {
    const name = /^"(.+)" looks unused/.exec(d.message)?.[1];
    assert.equal(document.getText(d.range), `"${name}"`, 'the hint covers the script name inside "scripts"');
    assert.equal(d.severity, vscode.DiagnosticSeverity.Information);
    assert.equal(d.code, 'possibly-unused-script');
    assert.deepEqual(d.tags, [vscode.DiagnosticTag.Unnecessary]);
    assert.doesNotMatch(d.message, /--/);
  }
}

type Check = [string, () => Promise<void>];

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<TestApi | undefined>(EXTENSION_ID);
  assert.ok(extension, 'extension is installed in the test host');
  const api = await extension.activate();
  assert.ok(api, 'the test API is returned in ExtensionMode.Test');

  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'the demo workspace is open');
  const composerUri = vscode.Uri.joinPath(folder.uri, 'composer.json');
  const document = await vscode.workspace.openTextDocument(composerUri);
  const editor = await vscode.window.showTextDocument(document);
  const settled = (): Promise<string[]> => waitFor('the two expected hints', () => flaggedNames(composerUri), same);

  const checks: Check[] = [
    ['only the two unused scripts are flagged, anchored on their names', async () => {
      await settled();
      assertAnchors(document);
    }],
    ['hints move with the names when lines are inserted above them', async () => {
      await editor.edit((b) => b.insert(new vscode.Position(1, 0), '    "license": "MIT",\n    "type": "project",\n'));
      await sleep(800);
      await settled();
      assertAnchors(document);
    }],
    ['half-typed JSON keeps the hints instead of clearing them', async () => {
      await editor.edit((b) => b.insert(new vscode.Position(1, 0), '    "broken": ,\n'));
      await sleep(800);
      assert.deepEqual(flaggedNames(composerUri), EXPECTED);
      await vscode.commands.executeCommand('undo');
      await sleep(800);
      await settled();
    }],
    ['a new file calling a script clears its hint; deleting it brings it back', async () => {
      const script = vscode.Uri.joinPath(folder.uri, 'run-import.sh');
      await vscode.workspace.fs.writeFile(script, Buffer.from('#!/bin/sh\ncomposer run legacy-import\n'));
      await waitFor('legacy-import to be cleared', () => flaggedNames(composerUri), (n) => JSON.stringify(n) === '["fix"]');
      await vscode.workspace.fs.delete(script);
      await settled();
    }],
    ['editing a file that was already read refreshes the hints', async () => {
      const makefile = vscode.Uri.joinPath(folder.uri, 'Makefile');
      const original = await vscode.workspace.fs.readFile(makefile);
      await vscode.workspace.fs.writeFile(makefile, Buffer.from(`${Buffer.from(original).toString('utf8')}\nimport:\n\tcomposer legacy-import\n`));
      try {
        await waitFor('legacy-import to be cleared', () => flaggedNames(composerUri), (n) => JSON.stringify(n) === '["fix"]');
      } finally {
        await vscode.workspace.fs.writeFile(makefile, original);
      }
      await settled();
    }],
    ['a file under vendor/ is never read', async () => {
      const vendorReadme = vscode.Uri.joinPath(folder.uri, 'vendor', 'acme', 'README.md');
      await vscode.workspace.fs.writeFile(vendorReadme, Buffer.from('composer fix\ncomposer legacy-import\n'));
      await sleep(1500);
      assert.deepEqual(flaggedNames(composerUri), EXPECTED);
    }],
    ['the rating prompt stores fingerprints only, never a path or a name', async () => {
      const hashes = await waitFor('stored fingerprints', () => api.globalState.get<string[]>(HASHES), (h) => Array.isArray(h) && h.length >= 2);
      for (const hash of hashes ?? []) assert.match(hash, /^[0-9a-f]{16}$/);
      const stored = JSON.stringify(hashes);
      assert.equal(stored.includes('composer'), false);
      assert.equal(stored.includes('legacy-import'), false);
    }],
    ['the 0.1.1 list of file paths is deleted', async () => {
      await api.globalState.update(LEGACY, ['file:///c%3A/secret/composer.json:12']);
      api.deleteLegacyState();
      await waitFor('the legacy list to be gone', () => api.globalState.get(LEGACY), (v) => v === undefined);
    }],
    ['the reset command deletes everything the prompt stored', async () => {
      await api.globalState.update(ANSWERED, true);
      await vscode.commands.executeCommand('phpComposerScriptCompanion.resetReviewPrompt');
      assert.equal(api.globalState.get(HASHES), undefined);
      assert.equal(api.globalState.get(ANSWERED), undefined);
      assert.equal(api.globalState.get(LEGACY), undefined);
    }],
    ['with the prompt turned off, nothing is counted', async () => {
      const config = vscode.workspace.getConfiguration('phpComposerScriptCompanion');
      await config.update('reviewPrompt.enabled', false, vscode.ConfigurationTarget.Global);
      try {
        await vscode.commands.executeCommand('phpComposerScriptCompanion.resetReviewPrompt');
        await editor.edit((b) => b.insert(new vscode.Position(1, 0), '    "homepage": "https://example.com",\n'));
        await sleep(1000);
        await settled();
        assert.equal(api.globalState.get(HASHES), undefined);
      } finally {
        await config.update('reviewPrompt.enabled', undefined, vscode.ConfigurationTarget.Global);
      }
    }],
  ];

  const failures: string[] = [];
  for (const [name, check] of checks) {
    try {
      await check();
      console.log(`ok - ${name}`);
    } catch (error) {
      failures.push(name);
      console.log(`not ok - ${name}\n${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await vscode.commands.executeCommand('workbench.action.files.revert');
  console.log(`# integration: ${checks.length - failures.length}/${checks.length} passed`);
  if (failures.length > 0) throw new Error(`${failures.length} integration check(s) failed: ${failures.join('; ')}`);
}
