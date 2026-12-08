import * as vscode from 'vscode';
import { ComposerScript, ScriptUsage, invocationNames, parseComposerJson, scanUsage } from './composerScripts';
import { EntryKind, FileSystemLike, MAX_FILE_BYTES, ProjectFile, locateProjectFiles, readProjectFiles } from './projectFiles';
import { FileEventKind, WatchedDocument, documentsToRefresh, isIgnoredPath, pathKey } from './refreshRouting';
import { RESET_COMMAND, deleteLegacyState, recordHit, resetReviewPrompt } from './reviewPrompt';
import { findingKey } from './reviewState';
import { detectFormatting, hoverContent, referenceSearchPattern, removeScript } from './scriptActions';
import { MAX_ADDITIONAL_FILES, SECTION, Settings, Severity, isIgnored, readSettings } from './settings';

const DEBOUNCE_MS = 300;
const SOURCE = 'PHP Composer Script Companion';
const DIAGNOSTIC_CODE = 'possibly-unused-script';
const IGNORE_COMMAND = 'phpComposerScriptCompanion.ignoreScript';
const SEARCH_COMMAND = 'phpComposerScriptCompanion.searchScriptReferences';
const COMPOSER_JSON: vscode.DocumentSelector = { pattern: '**/composer.json' };
const EXCLUDED_FOLDERS = '{**/vendor/**,**/node_modules/**,**/.git/**}';

/**
 * The files a composer.json's scripts may be called from: CI configs, build
 * files, docs. A bounded pattern (never `**` + `/*`), and events under vendor/,
 * node_modules/ or .git/ are dropped before anything else (see refreshRouting).
 */
const WATCH_GLOB =
  '**/{.github/workflows/*.yml,.github/workflows/*.yaml,.github/actions/*/action.yml,.github/actions/*/action.yaml,' +
  '.gitlab-ci.yml,.circleci/config.yml,.travis.yml,bitbucket-pipelines.yml,Jenkinsfile,azure-pipelines.yml,' +
  'Makefile,makefile,package.json,captainhook.json,grumphp.yml,grumphp.yml.dist,Dockerfile,' +
  'docker-compose.yml,docker-compose.yaml,compose.yml,compose.yaml,*.md,*.sh}';

const SEVERITY: Record<Severity, vscode.DiagnosticSeverity> = {
  hint: vscode.DiagnosticSeverity.Hint,
  information: vscode.DiagnosticSeverity.Information,
  warning: vscode.DiagnosticSeverity.Warning,
};

interface ScanResult {
  usages: Map<string, ScriptUsage>;
  ignored: Set<string>;
}

let diagnostics: vscode.DiagnosticCollection;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const generations = new Map<string, number>();
const watched = new Map<string, WatchedDocument>();
const results = new Map<string, ScanResult>();
/** Watchers for `additionalFiles`, keyed by composer.json folder + pattern, and which documents need each. */
const extraWatchers = new Map<string, vscode.FileSystemWatcher>();
const extraWatcherKeys = new Map<string, Set<string>>();
const reportedProblems = new Set<string>();
const decoder = new TextDecoder('utf-8');

function basename(uri: vscode.Uri): string {
  return uri.path.slice(uri.path.lastIndexOf('/') + 1);
}

function isComposerJson(document: vscode.TextDocument): boolean {
  return basename(document.uri) === 'composer.json';
}

/** `FileSystemLike` over `workspace.fs`, for paths on the same scheme and authority as `base`. */
function workspaceFileSystem(base: vscode.Uri): FileSystemLike {
  const at = (path: string): vscode.Uri => base.with({ path });
  return {
    async readFile(path) {
      try {
        const uri = at(path);
        const stat = await vscode.workspace.fs.stat(uri);
        if ((stat.type & vscode.FileType.File) === 0 || stat.size > MAX_FILE_BYTES) return null;
        return decoder.decode(await vscode.workspace.fs.readFile(uri));
      } catch {
        return null;
      }
    },
    async readDirectory(path) {
      try {
        const entries = await vscode.workspace.fs.readDirectory(at(path));
        const result: Array<[string, EntryKind]> = [];
        for (const [name, type] of entries) {
          if (type & vscode.FileType.Directory) result.push([name, 'directory']);
          else if (type & vscode.FileType.File) result.push([name, 'file']);
        }
        return result;
      } catch {
        return [];
      }
    },
  };
}

/** Settings for one composer.json; every problem is shown once per session, naming the setting. */
function settingsFor(uri: vscode.Uri): Settings {
  const config = vscode.workspace.getConfiguration(SECTION, uri);
  const { settings, problems } = readSettings({
    enabled: config.get('enabled'),
    severity: config.get('severity'),
    ignoredScripts: config.get('ignoredScripts'),
    additionalFiles: config.get('additionalFiles'),
  });
  for (const problem of problems) {
    if (reportedProblems.has(problem)) continue;
    reportedProblems.add(problem);
    void vscode.window.showWarningMessage(`PHP Composer Script Companion: ${problem}`);
  }
  return settings;
}

/** Files matching `additionalFiles` under the composer.json folder, inside the workspace, capped. */
async function findAdditionalFiles(composerDir: vscode.Uri, patterns: string[], skip: Set<string>): Promise<ProjectFile[]> {
  const found: ProjectFile[] = [];
  const prefix = pathKey(`${composerDir.path}/`);
  const seen = new Set([...skip].map(pathKey));
  for (const pattern of patterns) {
    if (found.length >= MAX_ADDITIONAL_FILES) break;
    const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(composerDir, pattern), EXCLUDED_FOLDERS, MAX_ADDITIONAL_FILES);
    for (const uri of uris.sort((a, b) => (a.path < b.path ? -1 : 1))) {
      if (found.length >= MAX_ADDITIONAL_FILES) break;
      const key = pathKey(uri.path);
      if (seen.has(key) || isIgnoredPath(uri.path) || !key.startsWith(prefix)) continue;
      seen.add(key);
      found.push({ path: uri.path, label: uri.path.slice(prefix.length) });
    }
  }
  return found;
}

function ensureExtraWatchers(context: vscode.ExtensionContext, documentKey: string, composerDir: vscode.Uri, patterns: string[]): void {
  const keys = new Set(patterns.map((pattern) => `${composerDir.toString()}\n${pattern}`));
  extraWatcherKeys.set(documentKey, keys);
  patterns.forEach((pattern) => {
    const key = `${composerDir.toString()}\n${pattern}`;
    if (extraWatchers.has(key)) return;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(composerDir, pattern));
    watcher.onDidChange((uri) => onFileEvent(context, 'change', uri));
    watcher.onDidCreate((uri) => onFileEvent(context, 'create', uri));
    watcher.onDidDelete((uri) => onFileEvent(context, 'delete', uri));
    extraWatchers.set(key, watcher);
  });
  pruneExtraWatchers();
}

function pruneExtraWatchers(): void {
  const needed = new Set<string>();
  for (const keys of extraWatcherKeys.values()) keys.forEach((key) => needed.add(key));
  for (const [key, watcher] of extraWatchers) {
    if (needed.has(key)) continue;
    watcher.dispose();
    extraWatchers.delete(key);
  }
}

function forget(key: string): void {
  watched.delete(key);
  results.delete(key);
  extraWatcherKeys.delete(key);
  pruneExtraWatchers();
}

function schedule(context: vscode.ExtensionContext, document: vscode.TextDocument): void {
  const key = document.uri.toString();
  if (!isComposerJson(document)) {
    diagnostics.delete(document.uri);
    return;
  }
  const pending = timers.get(key);
  if (pending !== undefined) clearTimeout(pending);
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      void refresh(context, document);
    }, DEBOUNCE_MS),
  );
}

async function refresh(context: vscode.ExtensionContext, document: vscode.TextDocument): Promise<void> {
  const key = document.uri.toString();
  const generation = (generations.get(key) ?? 0) + 1;
  generations.set(key, generation);
  const version = document.version;
  const stale = (): boolean => document.isClosed || document.version !== version || generations.get(key) !== generation;

  const settings = settingsFor(document.uri);
  if (!settings.enabled) {
    diagnostics.delete(document.uri);
    forget(key);
    return;
  }

  const parsed = parseComposerJson(document.getText());
  if (parsed.kind === 'unparseable') return; // mid-typing: keep the hints already shown
  if (parsed.scripts.length === 0) {
    diagnostics.delete(document.uri);
    forget(key);
    return;
  }

  const composerDir = vscode.Uri.joinPath(document.uri, '..');
  const workspaceRoot = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.path ?? null;
  const fs = workspaceFileSystem(composerDir);
  const located = await locateProjectFiles(fs, composerDir.path, workspaceRoot);
  if (settings.additionalFiles.length > 0) {
    const skip = new Set(located.files.map((file) => file.path));
    if (located.readme !== null) skip.add(located.readme.path);
    located.files.push(...(await findAdditionalFiles(composerDir, settings.additionalFiles, skip)));
  }
  const { files, readme } = await readProjectFiles(fs, located);
  if (stale()) return;

  const readPaths = new Set(located.files.map((file) => file.path));
  if (located.readme !== null) readPaths.add(located.readme.path);
  watched.set(key, { key, composerDir: composerDir.path, workspaceRoot, readPaths });
  ensureExtraWatchers(context, key, composerDir, settings.additionalFiles);

  const usages = scanUsage(parsed.scripts, files, readme);
  const ignored = new Set(parsed.scripts.map((s) => s.name).filter((name) => isIgnored(settings, name)));
  results.set(key, { usages: new Map(usages.map((usage) => [usage.script.name, usage])), ignored });

  const result = usages
    .filter((usage) => usage.verdict === 'ORPHANED' && !ignored.has(usage.script.name))
    .map((usage) => {
      const { script } = usage;
      const diagnostic = new vscode.Diagnostic(
        nameRange(document, script),
        `"${script.name}" looks unused: ${usage.reason}.`,
        SEVERITY[settings.severity],
      );
      diagnostic.source = SOURCE;
      diagnostic.code = DIAGNOSTIC_CODE;
      diagnostic.tags = [vscode.DiagnosticTag.Unnecessary];
      recordHit(context, findingKey(key, script));
      return diagnostic;
    });
  diagnostics.set(document.uri, result);
}

function nameRange(document: vscode.TextDocument, script: ComposerScript): vscode.Range {
  return new vscode.Range(document.positionAt(script.nameOffset), document.positionAt(script.nameOffset + script.nameLength));
}

/** The script whose name is under `position`, from the current text (offsets may have moved since the scan). */
function scriptAt(document: vscode.TextDocument, position: vscode.Position): ComposerScript | undefined {
  const parsed = parseComposerJson(document.getText());
  if (parsed.kind !== 'ok') return undefined;
  const offset = document.offsetAt(position);
  return parsed.scripts.find((s) => offset >= s.nameOffset && offset < s.nameOffset + s.nameLength);
}

class ScriptHoverProvider implements vscode.HoverProvider {
  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const result = results.get(document.uri.toString());
    const script = scriptAt(document, position);
    if (result === undefined || script === undefined) return undefined;
    const usage = result.usages.get(script.name);
    if (usage === undefined) return undefined;
    const content = hoverContent(usage, result.ignored.has(script.name));
    const markdown = new vscode.MarkdownString();
    markdown.appendMarkdown('**Composer script** ');
    markdown.appendText(`"${script.name}": ${content.headline}. ${content.detail}`);
    if (content.aliases.length > 0) {
      markdown.appendMarkdown('\n\n');
      markdown.appendText(`Aliases: ${content.aliases.join(', ')}`);
    }
    return new vscode.Hover(markdown, nameRange(document, script));
  }
}

class ScriptQuickFixProvider implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix];

  provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    const parsed = parseComposerJson(document.getText());
    if (parsed.kind !== 'ok') return actions;
    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== SOURCE || diagnostic.code !== DIAGNOSTIC_CODE) continue;
      const script = parsed.scripts.find((s) => nameRange(document, s).isEqual(diagnostic.range));
      if (script === undefined) continue;

      if (vscode.workspace.getWorkspaceFolder(document.uri) !== undefined) {
        const ignore = new vscode.CodeAction(`Ignore "${script.name}" in this workspace`, vscode.CodeActionKind.QuickFix);
        ignore.command = { title: ignore.title, command: IGNORE_COMMAND, arguments: [document.uri, script.name] };
        ignore.diagnostics = [diagnostic];
        actions.push(ignore);
      }

      const search = new vscode.CodeAction(`Search the workspace for calls to "${script.name}"`, vscode.CodeActionKind.QuickFix);
      search.command = { title: search.title, command: SEARCH_COMMAND, arguments: [invocationNames(script)] };
      search.diagnostics = [diagnostic];
      actions.push(search);

      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const updated = removeScript(document.getText(), script.name, detectFormatting(document.getText(), eol));
      if (updated !== null) {
        const remove = new vscode.CodeAction(`Remove the script "${script.name}" from composer.json`, vscode.CodeActionKind.QuickFix);
        remove.edit = new vscode.WorkspaceEdit();
        remove.edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), updated);
        remove.diagnostics = [diagnostic];
        actions.push(remove);
      }
    }
    return actions;
  }
}

/** Adds the name to `ignoredScripts` of the workspace folder (multi-root) or the workspace. */
async function ignoreScript(uri: vscode.Uri, scriptName: string): Promise<void> {
  if (typeof scriptName !== 'string' || scriptName === '' || vscode.workspace.getWorkspaceFolder(uri) === undefined) return;
  const config = vscode.workspace.getConfiguration(SECTION, uri);
  const multiRoot = vscode.workspace.workspaceFile !== undefined;
  const target = multiRoot ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace;
  const inspected = config.inspect<unknown>('ignoredScripts');
  const current = multiRoot ? inspected?.workspaceFolderValue : inspected?.workspaceValue;
  const list = Array.isArray(current) ? current.filter((entry): entry is string => typeof entry === 'string') : [];
  if (list.includes(scriptName)) return;
  await config.update('ignoredScripts', [...list, scriptName], target);
}

async function searchReferences(names: unknown): Promise<void> {
  if (!Array.isArray(names)) return;
  const valid = names.filter((name): name is string => typeof name === 'string' && name !== '');
  if (valid.length === 0) return;
  await vscode.commands.executeCommand('workbench.action.findInFiles', {
    query: referenceSearchPattern(valid),
    isRegex: true,
    isCaseSensitive: true,
    matchWholeWord: false,
    triggerSearch: true,
  });
}

function onFileEvent(context: vscode.ExtensionContext, kind: FileEventKind, uri: vscode.Uri): void {
  const keys = documentsToRefresh(kind, uri.path, watched.values());
  if (keys.length === 0) return;
  for (const document of vscode.workspace.textDocuments) {
    if (keys.includes(document.uri.toString())) schedule(context, document);
  }
}

/** Only returned when VS Code runs the extension's own integration tests (ExtensionMode.Test). */
export interface TestApi {
  globalState: vscode.Memento;
  deleteLegacyState(): void;
  reportedProblems(): string[];
  extraWatcherCount(): number;
}

export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  diagnostics = vscode.languages.createDiagnosticCollection('phpComposerScriptCompanion');
  context.subscriptions.push(diagnostics);
  deleteLegacyState(context);

  vscode.workspace.textDocuments.forEach((document) => schedule(context, document));

  const watcher = vscode.workspace.createFileSystemWatcher(WATCH_GLOB);
  context.subscriptions.push(
    watcher,
    watcher.onDidChange((uri) => onFileEvent(context, 'change', uri)),
    watcher.onDidCreate((uri) => onFileEvent(context, 'create', uri)),
    watcher.onDidDelete((uri) => onFileEvent(context, 'delete', uri)),
    vscode.commands.registerCommand(RESET_COMMAND, () => resetReviewPrompt(context)),
    vscode.commands.registerCommand(IGNORE_COMMAND, (uri: vscode.Uri, name: string) => ignoreScript(uri, name)),
    vscode.commands.registerCommand(SEARCH_COMMAND, (names: unknown) => searchReferences(names)),
    vscode.languages.registerHoverProvider(COMPOSER_JSON, new ScriptHoverProvider()),
    vscode.languages.registerCodeActionsProvider(COMPOSER_JSON, new ScriptQuickFixProvider(), {
      providedCodeActionKinds: ScriptQuickFixProvider.kinds,
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(SECTION)) return;
      vscode.workspace.textDocuments.forEach((document) => schedule(context, document));
    }),
    vscode.workspace.onDidOpenTextDocument((document) => schedule(context, document)),
    vscode.workspace.onDidChangeTextDocument((event) => schedule(context, event.document)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const key = document.uri.toString();
      const pending = timers.get(key);
      if (pending !== undefined) clearTimeout(pending);
      timers.delete(key);
      generations.delete(key);
      forget(key);
      diagnostics.delete(document.uri);
    }),
    { dispose: () => extraWatchers.forEach((w) => w.dispose()) },
  );

  if (context.extensionMode !== vscode.ExtensionMode.Test) return undefined;
  return {
    globalState: context.globalState,
    deleteLegacyState: () => deleteLegacyState(context),
    reportedProblems: () => [...reportedProblems],
    extraWatcherCount: () => extraWatchers.size,
  };
}

export function deactivate(): void {
  for (const pending of timers.values()) clearTimeout(pending);
  timers.clear();
  diagnostics?.dispose();
}
