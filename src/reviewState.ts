/**
 * Pure state of the one-time rating prompt, so it is tested without VS Code.
 * Only one-way fingerprints of findings are stored, never a file path.
 */

import { createHash } from 'node:crypto';

export const HITS_BEFORE_PROMPT = 10;
/** Caps how many fingerprints are kept; well above HITS_BEFORE_PROMPT. */
export const MAX_TRACKED_KEYS = 200;

/** One-way, fixed-length (16 hex characters) fingerprint of a finding key. */
export function fingerprint(findingKey: string): string {
  return createHash('sha256').update(findingKey, 'utf8').digest('hex').slice(0, 16);
}

/** The key of one finding: the file and the script's name, never its line, so editing above it doesn't count it again. */
export function findingKey(documentKey: string, script: { name: string; nameOffset: number }): string {
  return `${documentKey}#${script.name}`;
}

export interface HitResult {
  /** The list to store, or null when nothing changed. */
  seen: string[] | null;
  showPrompt: boolean;
}

/**
 * `answered`: the user rated or chose "Don't ask again". `shownThisSession`: the prompt
 * was already shown since VS Code started; closing it without choosing lets it come back
 * once in a later session, after a new finding.
 */
export function recordHitState(
  seen: readonly string[],
  findingKey: string,
  answered: boolean,
  shownThisSession: boolean,
): HitResult {
  if (answered) return { seen: null, showPrompt: false };
  const print = fingerprint(findingKey);
  if (seen.includes(print)) return { seen: null, showPrompt: false };
  const updated = [...seen, print].slice(-MAX_TRACKED_KEYS);
  return { seen: updated, showPrompt: updated.length >= HITS_BEFORE_PROMPT && !shownThisSession };
}
