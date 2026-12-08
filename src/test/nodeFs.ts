import { promises as fsp, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EntryKind, FileSystemLike, MAX_FILE_BYTES } from '../projectFiles';

/** `FileSystemLike` over the real disk, with posix-style paths (as `Uri.path` gives them). */
export const nodeFs: FileSystemLike = {
  async readFile(path) {
    try {
      const stat = await fsp.stat(path);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
      return await fsp.readFile(path, 'utf8');
    } catch {
      return null;
    }
  },
  async readDirectory(path) {
    try {
      const entries = await fsp.readdir(path, { withFileTypes: true });
      const result: Array<[string, EntryKind]> = [];
      for (const entry of entries) {
        if (entry.isDirectory()) result.push([entry.name, 'directory']);
        else if (entry.isFile()) result.push([entry.name, 'file']);
      }
      return result;
    } catch {
      return [];
    }
  },
};

export function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

/** A fresh folder holding `files` (relative path -> content); call the returned cleanup when done. */
export function makeTree(files: Record<string, string>): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'composer-companion-'));
  for (const [relative, content] of Object.entries(files)) {
    const full = join(root, relative);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return { root: toPosix(root), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
