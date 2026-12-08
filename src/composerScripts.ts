/**
 * Pure logic -- no `vscode` dependency, so it runs under `node --test`.
 * Ported from the IntelliJ-family php-composer-script-companion
 * (ComposerJsonParser, LifecycleScripts, ScriptReferenceMatcher,
 * UsageScanner). composer.json is read with `jsonc-parser` instead of
 * `JSON.parse()`: it keeps the offset of every key, so a hint is anchored
 * on the script's own name and never on the same text elsewhere in the file.
 */

import { parseTree, findNodeAtLocation, Node, ParseError } from 'jsonc-parser';

export interface ComposerScript {
  name: string;
  /** Array values are joined with a newline, so text matching sees every command. */
  command: string;
  /** Offset and length of the name's string literal, quotes included. */
  nameOffset: number;
  nameLength: number;
  /** `"scripts-aliases"` (Composer 2.7+): they run the script just as its own name does. */
  aliases: string[];
}

export function invocationNames(script: ComposerScript): string[] {
  return [script.name, ...script.aliases];
}

export type UsageVerdict = 'LIFECYCLE_HOOK' | 'USED_IN_OWN_COMPOSER_JSON' | 'USED_IN_CI' | 'USED_IN_README' | 'ORPHANED';

export interface ScriptUsage {
  script: ComposerScript;
  verdict: UsageVerdict;
  reason: string;
}

/**
 * - `unparseable`: the text is not valid JSON right now (often mid-typing).
 *   The caller keeps the hints it already shows instead of clearing them.
 * - `ok`: `scripts` may be empty (no `"scripts"` object, or an empty one).
 */
export type ParseResult = { kind: 'unparseable' } | { kind: 'ok'; scripts: ComposerScript[] };

export function parseComposerJson(text: string): ParseResult {
  const errors: ParseError[] = [];
  // Composer itself reads strict JSON: no comments, no trailing commas.
  const root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  if (errors.length > 0 || root === undefined) return { kind: 'unparseable' };
  if (root.type !== 'object') return { kind: 'ok', scripts: [] };

  const scriptsNode = findNodeAtLocation(root, ['scripts']);
  if (scriptsNode === undefined || scriptsNode.type !== 'object') return { kind: 'ok', scripts: [] };

  const aliases = readAliases(findNodeAtLocation(root, ['scripts-aliases']));
  // A repeated key: PHP's json_decode (what Composer runs) keeps the last one.
  const byName = new Map<string, ComposerScript>();
  for (const property of scriptsNode.children ?? []) {
    const [keyNode, valueNode] = property.children ?? [];
    if (keyNode === undefined || valueNode === undefined || typeof keyNode.value !== 'string') continue;
    const command = commandOf(valueNode);
    if (command === undefined) continue;
    byName.delete(keyNode.value);
    byName.set(keyNode.value, {
      name: keyNode.value,
      command,
      nameOffset: keyNode.offset,
      nameLength: keyNode.length,
      aliases: aliases.get(keyNode.value) ?? [],
    });
  }
  return { kind: 'ok', scripts: [...byName.values()] };
}

function commandOf(value: Node): string | undefined {
  if (value.type === 'string' && typeof value.value === 'string') return value.value;
  if (value.type === 'array') {
    return (value.children ?? [])
      .filter((entry) => entry.type === 'string' && typeof entry.value === 'string')
      .map((entry) => entry.value as string)
      .join('\n');
  }
  return undefined;
}

/** `"scripts-aliases": {"phpstan": ["stan", "analyze"]}`; a single string is accepted too. */
function readAliases(node: Node | undefined): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (node === undefined || node.type !== 'object') return result;
  for (const property of node.children ?? []) {
    const [keyNode, valueNode] = property.children ?? [];
    if (keyNode === undefined || valueNode === undefined || typeof keyNode.value !== 'string') continue;
    if (valueNode.type === 'string' && typeof valueNode.value === 'string') {
      result.set(keyNode.value, [valueNode.value]);
    } else if (valueNode.type === 'array') {
      const names = (valueNode.children ?? [])
        .filter((entry) => entry.type === 'string' && typeof entry.value === 'string' && entry.value !== '')
        .map((entry) => entry.value as string);
      result.set(keyNode.value, names);
    }
  }
  return result;
}

// Composer script event names Composer itself invokes automatically --
// never orphans, their "caller" is the Composer CLI. From Composer's own
// documented event list (getcomposer.org/doc/articles/scripts.md).
const ALWAYS_USED = new Set([
  // Command events
  'pre-install-cmd', 'post-install-cmd',
  'pre-update-cmd', 'post-update-cmd',
  'pre-status-cmd', 'post-status-cmd',
  'pre-archive-cmd', 'post-archive-cmd',
  'pre-autoload-dump', 'post-autoload-dump',
  'post-root-package-install', 'post-create-project-cmd',
  // Installer events
  'pre-operations-exec',
  // Package events
  'pre-package-install', 'post-package-install',
  'pre-package-update', 'post-package-update',
  'pre-package-uninstall', 'post-package-uninstall',
  // Plugin events
  'init', 'command', 'pre-file-download', 'post-file-download',
  'pre-command-run', 'pre-pool-create',
]);

/** A fixed Composer event name, or a pre-/post- prefix of a real sibling script. */
export function isAlwaysUsed(name: string, allScriptNames: Set<string>): boolean {
  if (ALWAYS_USED.has(name)) return true;
  let base: string | null = null;
  if (name.startsWith('pre-')) base = name.slice('pre-'.length);
  else if (name.startsWith('post-')) base = name.slice('post-'.length);
  if (base === null) return false;
  return base !== '' && allScriptNames.has(base);
}

const NAME_CONTINUATION = '[A-Za-z0-9_:.@/-]';
/** `-n`, `--no-dev`, `--timeout=0`, and the two options that take a separate value. */
const OPTION = String.raw`(?:(?:-d|--working-dir|--timeout)\s+\S+|--?[A-Za-z][\w-]*(?:=\S+)?)`;
/** `composer`, `composer.phar`, a path to either (`bin/composer`), or `@composer` inside a script. */
const COMPOSER = String.raw`(?<![\w.-])(?:[\w./-]*/)?composer(?:\.phar)?`;
const RUNNER = String.raw`${COMPOSER}(?:\s+${OPTION})*(?:\s+(?:run-script|run)(?:\s+${OPTION})*)?\s+`;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A real invocation of a Composer script by name, in the shapes Composer
 * documents (getcomposer.org/doc/articles/scripts.md and doc/03-cli.md):
 * `composer run-script <name>`, its alias `composer run <name>`, and
 * `composer <name>`, with options in between. Names are matched whole:
 * `test` never matches `test-integration` or `test:unit`.
 */
export function isReferenced(text: string, scriptName: string): boolean {
  return new RegExp(`${RUNNER}${escapeRegExp(scriptName)}(?!${NAME_CONTINUATION})`).test(text);
}

const DYNAMIC_INVOCATION = new RegExp(String.raw`${RUNNER}(?:\$\{\{|\$\{?[A-Za-z_]|\$\()`);

/** `composer ${{ matrix.task }}`, `composer run $SCRIPT`, `composer $(ARGS)`: the name comes from a variable. */
export function hasDynamicInvocation(text: string): boolean {
  return DYNAMIC_INVOCATION.test(text);
}

/**
 * The name written as a value a variable can take: a list item (`[phpstan, smoke]`,
 * `- phpstan`), a mapping value (`task: phpstan`), an assignment (`SCRIPT=phpstan`) or a
 * quoted string. In `vendor/bin/php-cs-fixer fix`, `fix` is an argument of another tool,
 * not the `fix` script. Comment lines (`#`) are skipped.
 */
export function mentionsName(text: string, scriptName: string): boolean {
  const code = text
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  const name = escapeRegExp(scriptName);
  return new RegExp(String.raw`(?:^[ \t]*-[ \t]*|[\[,][ \t]*|:[ \t]+|=|["'])${name}(?:["']|[ \t]*(?:[,\]#]|$))`, 'm').test(code);
}

/** From another script's command: any `isReferenced` shape, or Composer's own `@<name>`. */
export function isReferencedFromScript(command: string, scriptName: string): boolean {
  const name = escapeRegExp(scriptName);
  return new RegExp(`(?<![\\w@])@${name}(?!${NAME_CONTINUATION})`).test(command) || isReferenced(command, scriptName);
}

export interface Readme {
  label: string;
  text: string;
}

/**
 * Verdict priority: lifecycle event, another script in the same file, a project file
 * (in the order given: the closest first), a dynamic call next to the name, the README.
 */
export function scanUsage(scripts: ComposerScript[], projectFiles: Map<string, string>, readme: Readme | null): ScriptUsage[] {
  const allNames = new Set(scripts.map((s) => s.name));
  return scripts.map((script) => evaluate(script, scripts, allNames, projectFiles, readme));
}

function evaluate(
  script: ComposerScript,
  allScripts: ComposerScript[],
  allNames: Set<string>,
  projectFiles: Map<string, string>,
  readme: Readme | null,
): ScriptUsage {
  if (isAlwaysUsed(script.name, allNames)) {
    return { script, verdict: 'LIFECYCLE_HOOK', reason: 'a Composer event, run by Composer itself' };
  }
  const names = invocationNames(script);

  const caller = allScripts.find(
    (other) => other.name !== script.name && names.some((name) => isReferencedFromScript(other.command, name)),
  );
  if (caller) {
    return { script, verdict: 'USED_IN_OWN_COMPOSER_JSON', reason: `called from this composer.json's own "${caller.name}" script` };
  }

  for (const [label, text] of projectFiles) {
    if (names.some((name) => isReferenced(text, name))) {
      return { script, verdict: 'USED_IN_CI', reason: `called from ${label}` };
    }
  }

  for (const [label, text] of projectFiles) {
    if (hasDynamicInvocation(text) && names.some((name) => mentionsName(text, name))) {
      return { script, verdict: 'USED_IN_CI', reason: `possibly called from ${label}, through a variable` };
    }
  }

  if (readme !== null && names.some((name) => isReferenced(readme.text, name))) {
    return { script, verdict: 'USED_IN_README', reason: `mentioned in ${readme.label}` };
  }

  return {
    script,
    verdict: 'ORPHANED',
    reason: "no reference found in this composer.json's other scripts, the project's CI configs and build files, or its README",
  };
}
