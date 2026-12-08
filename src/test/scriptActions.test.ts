import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ComposerScript, ScriptUsage, parseComposerJson } from '../composerScripts';
import { detectFormatting, hoverContent, referenceSearchPattern, removeScript } from '../scriptActions';

const SPACES4 = { insertSpaces: true, tabSize: 4, eol: '\n' };

function scriptNames(text: string): string[] {
  const parsed = parseComposerJson(text);
  assert.equal(parsed.kind, 'ok');
  return parsed.kind === 'ok' ? parsed.scripts.map((s) => s.name) : [];
}

// ---- removeScript ----

const BASE = `{
    "name": "acme/app",
    "scripts": {
        "test": "phpunit",
        "legacy": ["@test", "php old.php"],
        "lint": "phpcs"
    },
    "scripts-descriptions": {
        "legacy": "Old import",
        "lint": "Style"
    },
    "scripts-aliases": {
        "legacy": ["old"],
        "lint": ["cs"]
    }
}`;

test('remove: the script, its description and its aliases; the rest is untouched', () => {
  const result = removeScript(BASE, 'legacy', SPACES4);
  assert.ok(result !== null);
  assert.deepEqual(scriptNames(result), ['test', 'lint']);
  const json = JSON.parse(result);
  assert.deepEqual(json['scripts-descriptions'], { lint: 'Style' });
  assert.deepEqual(json['scripts-aliases'], { lint: ['cs'] });
  assert.equal(json.name, 'acme/app');
  assert.equal(result.includes('"legacy"'), false);
});

test('remove: the first and the last property keep the JSON valid', () => {
  for (const name of ['test', 'lint']) {
    const result = removeScript(BASE, name, SPACES4);
    assert.ok(result !== null, name);
    assert.equal(scriptNames(result).includes(name), false);
    assert.doesNotThrow(() => JSON.parse(result));
  }
});

test('remove: the only script leaves an empty scripts object', () => {
  const result = removeScript('{ "scripts": { "only": "x" } }', 'only', SPACES4);
  assert.ok(result !== null);
  assert.deepEqual(JSON.parse(result).scripts, {});
});

test('remove: without descriptions or aliases sections', () => {
  const result = removeScript('{\n  "scripts": {\n    "a": "x",\n    "b": "y"\n  }\n}', 'a', { insertSpaces: true, tabSize: 2, eol: '\n' });
  assert.equal(result, '{\n  "scripts": {\n    "b": "y"\n  }\n}');
});

test('remove: a repeated key is removed in every copy', () => {
  const result = removeScript('{ "scripts": { "a": "1", "b": "2", "a": "3" } }', 'a', SPACES4);
  assert.ok(result !== null);
  assert.deepEqual(scriptNames(result), ['b']);
});

test('remove: names with quotes, colons and regex characters', () => {
  for (const name of ['db:seed', 'a"b', 'x.y+z', 'pre-build']) {
    const text = JSON.stringify({ scripts: { [name]: 'x', keep: 'y' } }, null, 4);
    const result = removeScript(text, name, SPACES4);
    assert.ok(result !== null, name);
    assert.deepEqual(scriptNames(result), ['keep']);
  }
});

test('remove: CRLF files keep CRLF', () => {
  const text = '{\r\n    "scripts": {\r\n        "a": "x",\r\n        "b": "y"\r\n    }\r\n}';
  const result = removeScript(text, 'a', { insertSpaces: true, tabSize: 4, eol: '\r\n' });
  assert.ok(result !== null);
  assert.equal(result.includes('\r\n'), true);
  assert.equal(/[^\r]\n/.test(result), false);
});

test('remove: nothing to remove or invalid input gives null', () => {
  assert.equal(removeScript(BASE, 'missing', SPACES4), null);
  assert.equal(removeScript(BASE, '', SPACES4), null);
  assert.equal(removeScript('{ "scripts": { "a": "x", } }', 'a', SPACES4), null);
  assert.equal(removeScript('{ // c\n "scripts": { "a": "x" } }', 'a', SPACES4), null);
  assert.equal(removeScript('{ "scripts": ["a"] }', 'a', SPACES4), null);
  assert.equal(removeScript('[]', 'a', SPACES4), null);
  assert.equal(removeScript('', 'a', SPACES4), null);
  // A description with the name but no script: nothing to remove.
  assert.equal(removeScript('{ "scripts": {}, "scripts-descriptions": { "a": "x" } }', 'a', SPACES4), null);
});

// ---- detectFormatting ----

test('formatting: spaces, tabs, mixed, and none', () => {
  assert.deepEqual(detectFormatting('{\n    "a": {\n        "b": 1\n    }\n}', '\n'), { insertSpaces: true, tabSize: 4, eol: '\n' });
  assert.deepEqual(detectFormatting('{\n  "a": 1\n}', '\n'), { insertSpaces: true, tabSize: 2, eol: '\n' });
  assert.deepEqual(detectFormatting('{\n\t"a": 1\n}', '\r\n'), { insertSpaces: false, tabSize: 4, eol: '\r\n' });
  assert.deepEqual(detectFormatting('{"a":1}', '\n'), { insertSpaces: true, tabSize: 4, eol: '\n' });
  assert.deepEqual(detectFormatting('{\n   \n  "a": 1\n}', '\n'), { insertSpaces: true, tabSize: 2, eol: '\n' });
});

// ---- referenceSearchPattern (checked with JS RegExp, the same syntax ripgrep's PCRE2 accepts here) ----

test('search pattern: finds every way the script or an alias is called', () => {
  const pattern = new RegExp(referenceSearchPattern(['test', 'tst']));
  for (const text of ['"@test"', 'composer test', 'composer run test', 'composer -n run-script --timeout=0 test', 'php composer.phar tst', '@composer test']) {
    assert.match(text, pattern, text);
  }
});

test('search pattern: whole names only, regex characters literal', () => {
  const pattern = new RegExp(referenceSearchPattern(['test']));
  for (const text of ['composer test-integration', 'composer test:unit', '@test2', 'npm test', 'the test']) {
    assert.doesNotMatch(text, pattern, text);
  }
  const dotted = new RegExp(referenceSearchPattern(['a.b']));
  assert.match('composer a.b', dotted);
  assert.doesNotMatch('composer axb', dotted);
});

test('search pattern: no lookaround, so ripgrep\'s default engine accepts it; the name may end the line', () => {
  const source = referenceSearchPattern(['test', 'a.b']);
  assert.doesNotMatch(source, /\(\?<?[=!]/);
  assert.match('run: composer test', new RegExp(source));
  assert.match('"@test",', new RegExp(source));
});

test('search pattern: empty names are dropped', () => {
  assert.equal(referenceSearchPattern(['', 'x']), referenceSearchPattern(['x']));
});

// ---- hoverContent ----

function usage(verdict: ScriptUsage['verdict'], reason: string, aliases: string[] = []): ScriptUsage {
  const script: ComposerScript = { name: 's', command: 'x', nameOffset: 0, nameLength: 3, aliases };
  return { script, verdict, reason };
}

test('hover: one headline per verdict, reason as a sentence, aliases listed', () => {
  assert.deepEqual(hoverContent(usage('USED_IN_CI', 'called from Makefile'), false), {
    headline: 'Used',
    detail: 'Called from Makefile.',
    aliases: [],
  });
  assert.equal(hoverContent(usage('USED_IN_OWN_COMPOSER_JSON', 'called from x'), false).headline, 'Used');
  assert.equal(hoverContent(usage('USED_IN_README', 'mentioned in README.md'), false).headline, 'Used');
  assert.equal(hoverContent(usage('LIFECYCLE_HOOK', 'a Composer event, run by Composer itself'), false).headline, 'Run by Composer itself');
  assert.equal(hoverContent(usage('ORPHANED', 'no reference found'), false).headline, 'Possibly unused');
  assert.deepEqual(hoverContent(usage('USED_IN_CI', 'called from x', ['t']), false).aliases, ['t']);
});

test('hover: an ignored orphan says it is ignored; an ignored used script still says where', () => {
  assert.equal(hoverContent(usage('ORPHANED', 'no reference found'), true).headline, 'Ignored in this workspace');
  assert.equal(hoverContent(usage('USED_IN_CI', 'called from x'), true).headline, 'Used');
});
