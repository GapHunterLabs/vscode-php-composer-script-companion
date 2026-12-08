/**
 * Integration checks inside a real extension host, on a copy of
 * demo/project-sources (only `legacy-import` and `fix` are unused there).
 * Plain async checks, run in order; the first failure rejects `run()`.
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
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

function namePosition(document: vscode.TextDocument, name: string): vscode.Position {
  const index = document.getText().indexOf(`"${name}"`);
  assert.ok(index >= 0, `"${name}" is in composer.json`);
  return document.positionAt(index + 2);
}

/** Our hover text at a script name, with MarkdownString's escaping removed; '' when there is none. */
async function hoverText(document: vscode.TextDocument, name: string): Promise<string> {
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, namePosition(document, name));
  return (hovers ?? [])
    .flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : c.value)))
    .filter((text) => text.includes('Composer script'))
    .join('\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/\\(.)/g, '$1');
}

async function ourActions(document: vscode.TextDocument, name: string): Promise<vscode.CodeAction[]> {
  const position = namePosition(document, name);
  const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
    'vscode.executeCodeActionProvider',
    document.uri,
    new vscode.Range(position, position),
    vscode.CodeActionKind.QuickFix.value,
  );
  return (actions ?? []).filter((a) => a.title.includes(`"${name}"`));
}

async function setSetting(key: string, value: unknown): Promise<void> {
  await vscode.workspace.getConfiguration('phpComposerScriptCompanion').update(key, value, vscode.ConfigurationTarget.Workspace);
}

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
    ['a change made outside VS Code refreshes the hints', async () => {
      // Written by another program: the event comes from the OS file watcher, which on Windows spells the drive
      // letter in lower case while the workspace folder and the document keep the case they were opened with.
      const makefile = vscode.Uri.joinPath(folder.uri, 'Makefile').fsPath;
      const original = fs.readFileSync(makefile, 'utf8');
      fs.writeFileSync(makefile, `${original}\nimport:\n\tcomposer legacy-import\n`);
      try {
        await waitFor('legacy-import to be cleared by an outside change', () => flaggedNames(composerUri), (n) => JSON.stringify(n) === '["fix"]');
      } finally {
        fs.writeFileSync(makefile, original);
      }
      await waitFor('legacy-import flagged again after the outside change is undone', () => flaggedNames(composerUri), (n) => JSON.stringify(n) === JSON.stringify(EXPECTED));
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
    ['hover says where a script is used, that an orphan is possibly unused, and lists aliases', async () => {
      await settled();
      assert.match(await hoverText(document, 'release'), /"release": Used\. Called from Makefile\./);
      assert.match(await hoverText(document, 'fix'), /"fix": Possibly unused\./);
      assert.match(await hoverText(document, 'coverage'), /Aliases: cov/);
    }],
    ['an orphan gets three Quick Fixes, a used script none', async () => {
      const titles = (await ourActions(document, 'fix')).map((a) => a.title).sort();
      assert.deepEqual(titles, [
        'Ignore "fix" in this workspace',
        'Remove the script "fix" from composer.json',
        'Search the workspace for calls to "fix"',
      ]);
      assert.deepEqual(await ourActions(document, 'release'), []);
    }],
    ['Ignore writes ignoredScripts in the workspace and clears the hint', async () => {
      const ignore = (await ourActions(document, 'fix')).find((a) => a.title.startsWith('Ignore'));
      assert.ok(ignore?.command);
      try {
        await vscode.commands.executeCommand(ignore.command.command, ...(ignore.command.arguments ?? []));
        await waitFor('fix to be ignored', () => flaggedNames(composerUri), (n) => JSON.stringify(n) === '["legacy-import"]');
        const inspected = vscode.workspace.getConfiguration('phpComposerScriptCompanion', composerUri).inspect('ignoredScripts');
        assert.deepEqual(inspected?.workspaceValue, ['fix']);
        assert.match(await hoverText(document, 'fix'), /Ignored in this workspace/);
        // Running it again doesn't add the name twice.
        await vscode.commands.executeCommand(ignore.command.command, ...(ignore.command.arguments ?? []));
        assert.deepEqual(vscode.workspace.getConfiguration('phpComposerScriptCompanion', composerUri).inspect('ignoredScripts')?.workspaceValue, ['fix']);
      } finally {
        await setSetting('ignoredScripts', undefined);
      }
      await settled();
    }],
    ['Remove deletes the script, and the file stays valid JSON', async () => {
      const remove = (await ourActions(document, 'legacy-import')).find((a) => a.title.startsWith('Remove'));
      assert.ok(remove?.edit);
      try {
        assert.ok(await vscode.workspace.applyEdit(remove.edit));
        const text = document.getText();
        assert.equal(text.includes('"legacy-import"'), false);
        assert.doesNotThrow(() => JSON.parse(text));
        await waitFor('only fix flagged', () => flaggedNames(composerUri), (n) => JSON.stringify(n) === '["fix"]');
      } finally {
        await vscode.commands.executeCommand('workbench.action.files.revert');
      }
      await settled();
    }],
    ['Search opens the workspace search without failing', async () => {
      await vscode.commands.executeCommand('phpComposerScriptCompanion.searchScriptReferences', ['legacy-import']);
      await vscode.commands.executeCommand('phpComposerScriptCompanion.searchScriptReferences', 'not a list');
      await vscode.window.showTextDocument(document);
    }],
    ['each severity value is applied', async () => {
      const expected: Array<[string, vscode.DiagnosticSeverity]> = [
        ['hint', vscode.DiagnosticSeverity.Hint],
        ['warning', vscode.DiagnosticSeverity.Warning],
        ['information', vscode.DiagnosticSeverity.Information],
      ];
      try {
        for (const [value, severity] of expected) {
          await setSetting('severity', value);
          await waitFor(`severity ${value}`, () => vscode.languages.getDiagnostics(composerUri).map((d) => d.severity), (s) => s.length === 2 && s.every((x) => x === severity));
        }
      } finally {
        await setSetting('severity', undefined);
      }
    }],
    ['an invalid setting is reported by name and falls back to the default', async () => {
      try {
        await setSetting('severity', 'loud');
        await setSetting('additionalFiles', ['../outside/*.sh']);
        await waitFor('both problems reported', () => api.reportedProblems().join('\n'), (p) => p.includes('phpComposerScriptCompanion.severity') && p.includes('additionalFiles entry 1'));
        await settled();
        assert.ok(vscode.languages.getDiagnostics(composerUri).every((d) => d.severity === vscode.DiagnosticSeverity.Information));
        assert.equal(api.reportedProblems().some((p) => p.includes('outside')), false, 'the value is not repeated');
      } finally {
        await setSetting('severity', undefined);
        await setSetting('additionalFiles', undefined);
      }
    }],
    ['enabled: false clears the hints and the hover; true brings them back', async () => {
      try {
        await setSetting('enabled', false);
        await waitFor('no hints', () => flaggedNames(composerUri), (n) => n.length === 0);
        assert.equal(await hoverText(document, 'fix'), '');
      } finally {
        await setSetting('enabled', undefined);
      }
      await settled();
    }],
    ['additionalFiles reads matching files, and its watcher refreshes on change', async () => {
      const groovy = vscode.Uri.joinPath(folder.uri, 'ci', 'deploy.groovy');
      await vscode.workspace.fs.writeFile(groovy, Buffer.from("sh 'composer legacy-import'\n"));
      await sleep(1000);
      assert.deepEqual(flaggedNames(composerUri), EXPECTED, 'not read without the setting');
      try {
        await setSetting('additionalFiles', ['ci/**/*.groovy']);
        await waitFor('legacy-import cleared by ci/deploy.groovy', () => flaggedNames(composerUri), (n) => JSON.stringify(n) === '["fix"]');
        assert.equal(api.extraWatcherCount(), 1);
        await vscode.workspace.fs.writeFile(groovy, Buffer.from("sh 'echo nothing'\n"));
        await settled();
      } finally {
        await setSetting('additionalFiles', undefined);
      }
      await waitFor('extra watcher disposed', () => api.extraWatcherCount(), (n) => n === 0);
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
