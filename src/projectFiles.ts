/**
 * Every project file that may invoke a Composer script. Pure logic behind a
 * small file-system interface, so tests run against real folders without VS
 * Code. Ported from the IntelliJ-family CiFileLocator, whose list was chosen
 * from a corpus of 200 real PHP repositories: CI configs, build files, git
 * hook managers, container files, contributor and coding-agent docs, Markdown
 * under docs/, shell scripts, and READMEs one folder down.
 *
 * Fixed paths and shallow, capped folder listings only: never a walk of the
 * whole project. File names are matched ignoring case (readme.md, makefile).
 *
 * Scope, in this order (the closest file names the reason):
 * 1. the folder holding composer.json: the full list below;
 * 2. the root of its workspace folder, when that is a different folder: only
 *    the CI and build files (FIXED_CI_PATHS, workflows, composite actions),
 *    so a monorepo package whose CI lives at the root is not flagged. Folders
 *    in between (`packages/` in `packages/api/composer.json`) are not read,
 *    and nothing above the workspace folder is ever read.
 */

export type EntryKind = 'file' | 'directory';

export interface FileSystemLike {
  /** The file's text, or null when it is missing, not a file, unreadable or too large. */
  readFile(path: string): Promise<string | null>;
  /** The folder's entries, or an empty list when it is missing or not a folder. */
  readDirectory(path: string): Promise<Array<[string, EntryKind]>>;
}

/** Files above this size are not read (a generated docs page, a vendored bundle). */
export const MAX_FILE_BYTES = 1_000_000;

const FIXED_CI_PATHS = [
  '.gitlab-ci.yml', '.circleci/config.yml', '.travis.yml', 'bitbucket-pipelines.yml',
  'Jenkinsfile', 'azure-pipelines.yml',
  'Makefile', 'package.json', 'captainhook.json', 'grumphp.yml', 'grumphp.yml.dist',
];

const FIXED_LOCAL_ONLY_PATHS = [
  'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml',
  // contributor docs (the README is read separately), and instructions for coding agents
  'CONTRIBUTING.md', '.github/CONTRIBUTING.md',
  'AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md',
];

/** Every file with one of these extensions directly inside the folder ('' = the folder itself). */
const SHELL_FOLDERS: Array<[string, string[]]> = [
  ['', ['sh']],
  ['bin', ['sh']],
  ['scripts', ['sh']],
  ['build', ['sh']],
];

const WORKFLOW_EXTENSIONS = ['yml', 'yaml'];
const DOCS_FOLDERS = ['docs', 'doc'];
const DOCS_DEPTH = 2;
export const MAX_DOCS_FILES = 200;
export const MAX_SUBFOLDER_READMES = 40;

/** Folders never entered while listing. */
const SKIPPED_FOLDERS = new Set(['vendor', 'node_modules']);

export interface ProjectFile {
  /** Shown in the hint: relative to composer.json's folder, or to the workspace root. */
  label: string;
  path: string;
}

export interface LocatedFiles {
  files: ProjectFile[];
  readme: ProjectFile | null;
}

export function joinPath(dir: string, relative: string): string {
  if (relative === '') return dir;
  return dir.endsWith('/') ? dir + relative : `${dir}/${relative}`;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Directory listings are cached for one locate call only. */
class Lister {
  private readonly cache = new Map<string, Promise<Array<[string, EntryKind]>>>();
  constructor(private readonly fs: FileSystemLike) {}

  list(dir: string): Promise<Array<[string, EntryKind]>> {
    let entries = this.cache.get(dir);
    if (entries === undefined) {
      entries = this.fs.readDirectory(dir).catch(() => []);
      this.cache.set(dir, entries);
    }
    return entries;
  }

  /** `relativePath` under `dir`, each segment matched exactly first, then ignoring case. */
  async find(dir: string, relativePath: string, kind: EntryKind): Promise<string | null> {
    const segments = relativePath.split('/');
    let current = dir;
    for (let i = 0; i < segments.length; i++) {
      const wanted = i === segments.length - 1 ? kind : 'directory';
      const entries = await this.list(current);
      const match =
        entries.find(([name, type]) => name === segments[i] && type === wanted) ??
        entries.find(([name, type]) => name.toLowerCase() === segments[i].toLowerCase() && type === wanted);
      if (match === undefined) return null;
      current = joinPath(current, match[0]);
    }
    return current;
  }

  async filesWithExtensions(dir: string, extensions: string[]): Promise<string[]> {
    const entries = await this.list(dir);
    return entries
      .filter(([name, type]) => type === 'file' && extensions.includes(extensionOf(name)))
      .map(([name]) => name)
      .sort()
      .map((name) => joinPath(dir, name));
  }
}

function relativeTo(base: string, path: string): string {
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

async function ciAndBuildFiles(lister: Lister, dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const relative of FIXED_CI_PATHS) {
    const path = await lister.find(dir, relative, 'file');
    if (path !== null) found.push(path);
  }
  const workflows = await lister.find(dir, '.github/workflows', 'directory');
  if (workflows !== null) found.push(...(await lister.filesWithExtensions(workflows, WORKFLOW_EXTENSIONS)));

  // Composite actions: .github/actions/<name>/action.yml
  const actions = await lister.find(dir, '.github/actions', 'directory');
  if (actions !== null) {
    const children = (await lister.list(actions)).filter(([, type]) => type === 'directory').map(([name]) => name).sort();
    for (const child of children) {
      const actionDir = joinPath(actions, child);
      const action = (await lister.find(actionDir, 'action.yml', 'file')) ?? (await lister.find(actionDir, 'action.yaml', 'file'));
      if (action !== null) found.push(action);
    }
  }
  return found;
}

async function collectMarkdown(lister: Lister, dir: string, depth: number, into: string[]): Promise<void> {
  const entries = [...(await lister.list(dir))].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [name, type] of entries) {
    if (into.length >= MAX_DOCS_FILES) return;
    const path = joinPath(dir, name);
    if (type === 'directory') {
      if (depth > 1 && !SKIPPED_FOLDERS.has(name)) await collectMarkdown(lister, path, depth - 1, into);
    } else if (extensionOf(name) === 'md') {
      into.push(path);
    }
  }
}

async function localOnlyFiles(lister: Lister, dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const relative of FIXED_LOCAL_ONLY_PATHS) {
    const path = await lister.find(dir, relative, 'file');
    if (path !== null) found.push(path);
  }
  for (const [folder, extensions] of SHELL_FOLDERS) {
    const folderPath = folder === '' ? dir : await lister.find(dir, folder, 'directory');
    if (folderPath !== null) found.push(...(await lister.filesWithExtensions(folderPath, extensions)));
  }

  // Markdown under docs/ (docs/DEVELOPER.md, docs/meta/contributing.md...), shared cap.
  const docs: string[] = [];
  for (const folder of DOCS_FOLDERS) {
    const docsDir = await lister.find(dir, folder, 'directory');
    if (docsDir !== null) await collectMarkdown(lister, docsDir, DOCS_DEPTH, docs);
  }
  found.push(...docs);

  // READMEs one folder down (scripts/README.md, tests/README.md...).
  const subfolders = (await lister.list(dir))
    .filter(([name, type]) => type === 'directory' && !SKIPPED_FOLDERS.has(name) && !name.startsWith('.'))
    .map(([name]) => name)
    .sort();
  let readmes = 0;
  for (const name of subfolders) {
    if (readmes >= MAX_SUBFOLDER_READMES) break;
    const readme = await lister.find(joinPath(dir, name), 'README.md', 'file');
    if (readme !== null) {
      found.push(readme);
      readmes++;
    }
  }
  return found;
}

/**
 * The files to read for one composer.json, closest first. `workspaceRoot` is the root of
 * the workspace folder that holds it (null for a file outside every workspace folder).
 */
export async function locateProjectFiles(fs: FileSystemLike, composerDir: string, workspaceRoot: string | null): Promise<LocatedFiles> {
  const lister = new Lister(fs);
  const seen = new Set<string>();
  const files: ProjectFile[] = [];
  const add = (path: string, label: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    files.push({ path, label });
  };

  for (const path of await ciAndBuildFiles(lister, composerDir)) add(path, relativeTo(composerDir, path));
  for (const path of await localOnlyFiles(lister, composerDir)) add(path, relativeTo(composerDir, path));

  const readmePath = await lister.find(composerDir, 'README.md', 'file');
  const readme = readmePath === null ? null : { path: readmePath, label: relativeTo(composerDir, readmePath) };

  if (workspaceRoot !== null && isStrictAncestor(workspaceRoot, composerDir)) {
    for (const path of await ciAndBuildFiles(lister, workspaceRoot)) {
      add(path, `${relativeTo(workspaceRoot, path)} (workspace root)`);
    }
  }
  return { files, readme };
}

/**
 * True when `path` is one of the CI and build files read at a workspace root (step 2 of the
 * scope): a fixed CI path, a workflow, or a composite action. Names are compared ignoring case.
 */
export function isRootCiPath(workspaceRoot: string, path: string): boolean {
  if (!isStrictAncestor(workspaceRoot, path)) return false;
  const relative = path.slice((workspaceRoot.endsWith('/') ? workspaceRoot : `${workspaceRoot}/`).length).toLowerCase();
  if (FIXED_CI_PATHS.some((fixed) => fixed.toLowerCase() === relative)) return true;
  const segments = relative.split('/');
  if (segments.length === 3 && segments[0] === '.github' && segments[1] === 'workflows') {
    return WORKFLOW_EXTENSIONS.includes(extensionOf(segments[2]));
  }
  return segments.length === 4 && segments[0] === '.github' && segments[1] === 'actions' && (segments[3] === 'action.yml' || segments[3] === 'action.yaml');
}

/** True when `ancestor` is a parent folder of `path` (not the same folder). Case-sensitive. */
export function isStrictAncestor(ancestor: string, path: string): boolean {
  const prefix = ancestor.endsWith('/') ? ancestor : `${ancestor}/`;
  return path.startsWith(prefix) && path.length > prefix.length;
}

/** Reads every located file once; files that can't be read are left out. */
export async function readProjectFiles(fs: FileSystemLike, located: LocatedFiles): Promise<{
  files: Map<string, string>;
  readme: { label: string; text: string } | null;
}> {
  const files = new Map<string, string>();
  for (const file of located.files) {
    const text = await fs.readFile(file.path).catch(() => null);
    if (text !== null) files.set(file.label, text);
  }
  let readme: { label: string; text: string } | null = null;
  if (located.readme !== null) {
    const text = await fs.readFile(located.readme.path).catch(() => null);
    if (text !== null) readme = { label: located.readme.label, text };
  }
  return { files, readme };
}
