/**
 * Which open composer.json files a file-system event should re-check. Pure,
 * so the filtering is tested without VS Code: an event inside vendor/,
 * node_modules/ or .git/ (a `composer install`, an `npm install`, a commit)
 * never triggers a scan.
 */

import { isRootCiPath, isStrictAncestor } from './projectFiles';

const IGNORED_SEGMENTS = ['vendor', 'node_modules', '.git'];

/** Posix-style path (VS Code `Uri.path`), any case of the separators already normalized. */
export function isIgnoredPath(path: string): boolean {
  const segments = path.split('/');
  return segments.some((segment) => IGNORED_SEGMENTS.includes(segment));
}

/**
 * A path for comparing, with a Windows drive letter in lower case (`/C:/x` and `/c:/x` are the same file). VS Code
 * keeps the case a document or folder was opened with (`code C:\project` gives `/C:/`), while the OS file watcher
 * reports `/c:/`. Only the leading drive letter changes: the rest of the path keeps its case.
 */
export function pathKey(path: string): string {
  return path.replace(/^\/([A-Za-z]):/, (_match, drive: string) => `/${drive.toLowerCase()}:`);
}

export interface WatchedDocument {
  key: string;
  composerDir: string;
  workspaceRoot: string | null;
  /** Every file read on the last scan (README included). */
  readPaths: Set<string>;
}

export type FileEventKind = 'change' | 'create' | 'delete';

export function documentsToRefresh(kind: FileEventKind, path: string, documents: Iterable<WatchedDocument>): string[] {
  if (isIgnoredPath(path)) return [];
  const key = pathKey(path);
  const result: string[] = [];
  for (const document of documents) {
    if (kind === 'change') {
      for (const read of document.readPaths) {
        if (pathKey(read) === key) {
          result.push(document.key);
          break;
        }
      }
      continue;
    }
    // A new or deleted file can change which files are read: re-check every composer.json
    // whose scope contains it (anything under its own folder, or a CI/build file at its root).
    const root = document.workspaceRoot === null ? null : pathKey(document.workspaceRoot);
    if (isStrictAncestor(pathKey(document.composerDir), key) || (root !== null && isRootCiPath(root, key))) {
      result.push(document.key);
    }
  }
  return result;
}
