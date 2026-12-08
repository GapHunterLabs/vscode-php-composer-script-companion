/**
 * Reads and validates the extension's settings. Pure: it receives the raw values
 * VS Code returns, so every invalid shape is tested without VS Code. An invalid
 * value is never ignored silently: it falls back to the default and is reported
 * as a problem that names the setting, which the extension shows once.
 */

export const SECTION = 'phpComposerScriptCompanion';

export type Severity = 'hint' | 'information' | 'warning';
const SEVERITIES: readonly Severity[] = ['hint', 'information', 'warning'];

/** Caps for `additionalFiles`, so a broad pattern can't make every keystroke read the whole project. */
export const MAX_ADDITIONAL_PATTERNS = 20;
export const MAX_ADDITIONAL_FILES = 50;

export interface Settings {
  enabled: boolean;
  severity: Severity;
  ignoredScripts: string[];
  additionalFiles: string[];
}

export const DEFAULTS: Settings = { enabled: true, severity: 'information', ignoredScripts: [], additionalFiles: [] };

export interface RawSettings {
  enabled?: unknown;
  severity?: unknown;
  ignoredScripts?: unknown;
  additionalFiles?: unknown;
}

export interface ReadResult {
  settings: Settings;
  /** One message per invalid setting or entry, naming it. Never repeats a value that could be long. */
  problems: string[];
}

const name = (key: string): string => `${SECTION}.${key}`;

export function readSettings(raw: RawSettings): ReadResult {
  const problems: string[] = [];
  const settings: Settings = { ...DEFAULTS, ignoredScripts: [], additionalFiles: [] };

  if (raw.enabled !== undefined) {
    if (typeof raw.enabled === 'boolean') settings.enabled = raw.enabled;
    else problems.push(`${name('enabled')} must be true or false; using true.`);
  }

  if (raw.severity !== undefined) {
    if (typeof raw.severity === 'string' && (SEVERITIES as readonly string[]).includes(raw.severity)) {
      settings.severity = raw.severity as Severity;
    } else {
      problems.push(`${name('severity')} must be one of ${SEVERITIES.join(', ')}; using information.`);
    }
  }

  if (raw.ignoredScripts !== undefined) {
    if (!Array.isArray(raw.ignoredScripts)) {
      problems.push(`${name('ignoredScripts')} must be a list of script names; ignoring it.`);
    } else {
      raw.ignoredScripts.forEach((entry, index) => {
        if (typeof entry === 'string' && entry.trim() !== '') settings.ignoredScripts.push(entry);
        else problems.push(`${name('ignoredScripts')} entry ${index + 1} is not a script name; skipping it.`);
      });
    }
  }

  if (raw.additionalFiles !== undefined) {
    if (!Array.isArray(raw.additionalFiles)) {
      problems.push(`${name('additionalFiles')} must be a list of glob patterns; ignoring it.`);
    } else {
      raw.additionalFiles.forEach((entry, index) => {
        const problem = patternProblem(entry);
        if (problem !== null) {
          problems.push(`${name('additionalFiles')} entry ${index + 1} ${problem}; skipping it.`);
        } else if (settings.additionalFiles.length >= MAX_ADDITIONAL_PATTERNS) {
          problems.push(`${name('additionalFiles')} entry ${index + 1} is over the limit of ${MAX_ADDITIONAL_PATTERNS} patterns; skipping it.`);
        } else {
          settings.additionalFiles.push((entry as string).trim());
        }
      });
    }
  }

  return { settings, problems };
}

/**
 * A pattern is relative to the folder holding composer.json and never leaves it: no
 * absolute path, no drive letter, no `..` segment, no backslash (patterns use `/`).
 */
function patternProblem(entry: unknown): string | null {
  if (typeof entry !== 'string' || entry.trim() === '') return 'is not a glob pattern';
  const pattern = entry.trim();
  if (pattern.includes('\\')) return 'uses a backslash (use / in patterns)';
  if (pattern.startsWith('/') || /^[A-Za-z]:/.test(pattern)) return 'is an absolute path (patterns are relative to the folder of composer.json)';
  if (pattern.split('/').includes('..')) return 'leaves the folder of composer.json (..)';
  return null;
}

export function isIgnored(settings: Settings, scriptName: string): boolean {
  return settings.ignoredScripts.includes(scriptName);
}
