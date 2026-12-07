import * as vscode from 'vscode';
import { parseComposerJson, scanUsage } from './composerScripts';
import { EntryKind, FileSystemLike, MAX_FILE_BYTES, locateProjectFiles, readProjectFiles } from './projectFiles';
import { FileEventKind, WatchedDocument, documentsToRefresh } from './refreshRouting';
import { RESET_COMMAND, deleteLegacyState, recordHit, resetReviewPrompt } from './reviewPrompt';
import { findingKey } from './reviewState';

const DEBOUNCE_MS = 300;
const SOURCE = 'PHP Composer Script Companion';
const DIAGNOSTIC_CODE = 'possibly-unused-script';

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

let diagnostics: vscode.DiagnosticCollection;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const generations = new Map<string, number>();
const watched = new Map<string, WatchedDocument>();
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

  const parsed = parseComposerJson(document.getText());
  if (parsed.kind === 'unparseable') return; // mid-typing: keep the hints already shown
  if (parsed.scripts.length === 0) {
    diagnostics.delete(document.uri);
    watched.delete(key);
    return;
  }

  const composerDir = vscode.Uri.joinPath(document.uri, '..');
  const workspaceRoot = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.path ?? null;
  const fs = workspaceFileSystem(composerDir);
  const located = await locateProjectFiles(fs, composerDir.path, workspaceRoot);
  const { files, readme } = await readProjectFiles(fs, located);
  if (stale()) return;

  const readPaths = new Set(located.files.map((file) => file.path));
  if (located.readme !== null) readPaths.add(located.readme.path);
  watched.set(key, { key, composerDir: composerDir.path, workspaceRoot, readPaths });

  const result = scanUsage(parsed.scripts, files, readme)
    .filter((usage) => usage.verdict === 'ORPHANED')
    .map((usage) => {
      const { script } = usage;
      const range = new vscode.Range(
        document.positionAt(script.nameOffset),
        document.positionAt(script.nameOffset + script.nameLength),
      );
      const diagnostic = new vscode.Diagnostic(
        range,
        `"${script.name}" looks unused: ${usage.reason}.`,
        vscode.DiagnosticSeverity.Information,
      );
      diagnostic.source = SOURCE;
      diagnostic.code = DIAGNOSTIC_CODE;
      diagnostic.tags = [vscode.DiagnosticTag.Unnecessary];
      recordHit(context, findingKey(key, script));
      return diagnostic;
    });
  diagnostics.set(document.uri, result);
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
}

export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  diagnostics = vscode.languages.createDiagnosticCollection('phpComposerScriptCompanion');
  context.subscriptions.push(diagnostics);
  deleteLegacyState(context);
  context.subscriptions.push(vscode.commands.registerCommand(RESET_COMMAND, () => resetReviewPrompt(context)));

  vscode.workspace.textDocuments.forEach((document) => schedule(context, document));

  const watcher = vscode.workspace.createFileSystemWatcher(WATCH_GLOB);
  context.subscriptions.push(
    watcher,
    watcher.onDidChange((uri) => onFileEvent(context, 'change', uri)),
    watcher.onDidCreate((uri) => onFileEvent(context, 'create', uri)),
    watcher.onDidDelete((uri) => onFileEvent(context, 'delete', uri)),
    vscode.workspace.onDidOpenTextDocument((document) => schedule(context, document)),
    vscode.workspace.onDidChangeTextDocument((event) => schedule(context, event.document)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const key = document.uri.toString();
      const pending = timers.get(key);
      if (pending !== undefined) clearTimeout(pending);
      timers.delete(key);
      generations.delete(key);
      watched.delete(key);
      diagnostics.delete(document.uri);
    }),
  );

  if (context.extensionMode !== vscode.ExtensionMode.Test) return undefined;
  return { globalState: context.globalState, deleteLegacyState: () => deleteLegacyState(context) };
}

export function deactivate(): void {
  for (const pending of timers.values()) clearTimeout(pending);
  timers.clear();
  diagnostics?.dispose();
}
