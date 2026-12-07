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
  const result: string[] = [];
  for (const document of documents) {
    if (kind === 'change') {
      if (document.readPaths.has(path)) result.push(document.key);
      continue;
    }
    // A new or deleted file can change which files are read: re-check every composer.json
    // whose scope contains it (anything under its own folder, or a CI/build file at its root).
    if (isStrictAncestor(document.composerDir, path) || (document.workspaceRoot !== null && isRootCiPath(document.workspaceRoot, path))) {
      result.push(document.key);
    }
  }
  return result;
}
