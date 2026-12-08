/**
 * Pure helpers behind the Quick Fixes and the hover: removing a script from
 * composer.json text, the search pattern for its callers, and what the hover
 * says about it. No `vscode` dependency, so each is tested under `node --test`.
 */

import { applyEdits, FormattingOptions, modify, parseTree, findNodeAtLocation, ParseError } from 'jsonc-parser';
import { ScriptUsage } from './composerScripts';

const NAME_CONTINUATION = '[A-Za-z0-9_:.@/-]';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isStrictJson(text: string): boolean {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  return errors.length === 0 && root !== undefined && root.type === 'object';
}

/** Repeated keys are possible in a hand-edited file; never loop forever on one. */
const MAX_REMOVALS_PER_PATH = 10;

/**
 * The text of composer.json without the script `scriptName`, its `scripts-descriptions` entry and
 * its `scripts-aliases` entry. Null when the text isn't valid JSON, the script isn't there, or the
 * result wouldn't be valid JSON (the editor then offers nothing rather than a broken file).
 */
export function removeScript(text: string, scriptName: string, formatting: FormattingOptions): string | null {
  if (!isStrictJson(text)) return null;
  const root = parseTree(text);
  const scripts = root === undefined ? undefined : findNodeAtLocation(root, ['scripts']);
  if (scripts === undefined || scripts.type !== 'object') return null;
  if (findNodeAtLocation(scripts, [scriptName]) === undefined) return null;

  let result = text;
  for (const section of ['scripts', 'scripts-descriptions', 'scripts-aliases']) {
    for (let i = 0; i < MAX_REMOVALS_PER_PATH; i++) {
      const current = parseTree(result);
      const container = current === undefined ? undefined : findNodeAtLocation(current, [section]);
      if (container === undefined || container.type !== 'object' || findNodeAtLocation(container, [scriptName]) === undefined) break;
      result = applyEdits(result, modify(result, [section, scriptName], undefined, { formattingOptions: formatting }));
    }
  }
  return isStrictJson(result) ? result : null;
}

/**
 * A regular expression for VS Code's search (ripgrep) that finds the ways a script can be called:
 * `@name` and `composer [options] [run|run-script] [options] name`, for the name and each alias.
 * Wider than the extension's own matcher on purpose: a search should show doubtful places too.
 * No lookaround: ripgrep's default engine rejects it, so the end of the name is a character
 * that can't continue a name, or the end of the line.
 */
export function referenceSearchPattern(names: string[]): string {
  const alternatives = names.filter((n) => n !== '').map(escapeRegExp).join('|');
  return `(?:@|composer(?:\\.phar)?\\s+(?:\\S+\\s+)*?)(?:${alternatives})(?:[^${NAME_CONTINUATION.slice(1, -1)}]|$)`;
}

/**
 * The file's own indentation, so removing a script keeps its formatting: tabs when the first
 * indented line starts with a tab, otherwise the width of the smallest space indent (4 if none).
 */
export function detectFormatting(text: string, eol: '\n' | '\r\n'): FormattingOptions {
  let smallest = Infinity;
  for (const line of text.split(/\r?\n/)) {
    const indent = /^[ \t]+(?=\S)/.exec(line)?.[0];
    if (indent === undefined) continue;
    if (indent.startsWith('\t')) return { insertSpaces: false, tabSize: 4, eol };
    smallest = Math.min(smallest, indent.length);
  }
  return { insertSpaces: true, tabSize: Number.isFinite(smallest) ? smallest : 4, eol };
}

export interface HoverContent {
  /** Plain text; the extension escapes it when building the hover. */
  headline: string;
  detail: string;
  aliases: string[];
}

function capitalize(text: string): string {
  return text === '' ? text : text[0].toUpperCase() + text.slice(1);
}

export function hoverContent(usage: ScriptUsage, ignored: boolean): HoverContent {
  const aliases = usage.script.aliases;
  switch (usage.verdict) {
    case 'LIFECYCLE_HOOK':
      return { headline: 'Run by Composer itself', detail: capitalize(usage.reason) + '.', aliases };
    case 'ORPHANED':
      return ignored
        ? { headline: 'Ignored in this workspace', detail: 'Listed in phpComposerScriptCompanion.ignoredScripts, so it is not flagged.', aliases }
        : { headline: 'Possibly unused', detail: capitalize(usage.reason) + '.', aliases };
    default:
      return { headline: 'Used', detail: capitalize(usage.reason) + '.', aliases };
  }
}
