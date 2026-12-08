import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ComposerScript,
  hasDynamicInvocation,
  isAlwaysUsed,
  isReferenced,
  isReferencedFromScript,
  mentionsName,
  parseComposerJson,
  scanUsage,
} from '../composerScripts';

function scriptsOf(text: string): ComposerScript[] {
  const parsed = parseComposerJson(text);
  assert.equal(parsed.kind, 'ok', `expected valid JSON: ${text}`);
  return parsed.kind === 'ok' ? parsed.scripts : [];
}

function script(name: string, command: string, aliases: string[] = []): ComposerScript {
  return { name, command, aliases, nameOffset: 0, nameLength: name.length + 2 };
}

// ---- parseComposerJson ----

test('parse: a string script', () => {
  const [s] = scriptsOf('{ "scripts": { "test": "phpunit" } }');
  assert.equal(s.name, 'test');
  assert.equal(s.command, 'phpunit');
});

test('parse: an array script is joined with newlines, non-strings skipped', () => {
  const [s] = scriptsOf('{ "scripts": { "build": ["step-one", 3, null, "step-two"] } }');
  assert.equal(s.command, 'step-one\nstep-two');
});

test('parse: values Composer rejects (number, object, null, bool) are not scripts', () => {
  assert.deepEqual(scriptsOf('{ "scripts": { "a": 1, "b": {}, "c": null, "d": true } }'), []);
});

test('parse: no scripts section, scripts not an object, empty object, root not an object', () => {
  assert.deepEqual(scriptsOf('{ "name": "my/package" }'), []);
  assert.deepEqual(scriptsOf('{ "scripts": ["test"] }'), []);
  assert.deepEqual(scriptsOf('{ "scripts": "test" }'), []);
  assert.deepEqual(scriptsOf('{ "scripts": {} }'), []);
  assert.deepEqual(scriptsOf('[]'), []);
  assert.deepEqual(scriptsOf('"text"'), []);
});

test('parse: invalid or half-typed JSON is unparseable, never "no scripts" (hints are kept)', () => {
  for (const text of [
    '',
    '   ',
    '{',
    '{ "scripts": { "test": "phpunit", } }', // trailing comma: Composer rejects it
    '{ "scripts": { "test": "phpu',
    '{ // comment\n "scripts": {} }',
    '{ "scripts": { "test": phpunit } }',
  ]) {
    assert.equal(parseComposerJson(text).kind, 'unparseable', JSON.stringify(text));
  }
});

test('parse: the anchor is the key inside "scripts", not the same text elsewhere', () => {
  const text = '{\n  "name": "lint",\n  "extra": { "lint": "x" },\n  "scripts": {\n    "lint": "phpcs"\n  }\n}';
  const [s] = scriptsOf(text);
  assert.equal(text.slice(s.nameOffset, s.nameOffset + s.nameLength), '"lint"');
  assert.equal(s.nameOffset, text.lastIndexOf('"lint"'));
});

test('parse: CRLF line endings and a BOM-free file anchor correctly', () => {
  const text = '{\r\n  "scripts": {\r\n    "a": "x",\r\n    "b": "y"\r\n  }\r\n}';
  const scripts = scriptsOf(text);
  assert.equal(text.slice(scripts[1].nameOffset, scripts[1].nameOffset + scripts[1].nameLength), '"b"');
});

test('parse: a repeated key keeps the last one, like PHP json_decode', () => {
  const text = '{ "scripts": { "a": "first", "a": "second" } }';
  const scripts = scriptsOf(text);
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].command, 'second');
  assert.equal(scripts[0].nameOffset, text.lastIndexOf('"a"'));
});

test('parse: scripts-aliases as array, as string, and invalid shapes', () => {
  const scripts = scriptsOf(
    '{ "scripts": { "phpstan": "x", "cs": "y", "z": "z", "w": "w" },' +
      ' "scripts-aliases": { "phpstan": ["stan", "analyze", 3, ""], "cs": "style", "z": {}, "w": 1 } }',
  );
  const byName = new Map(scripts.map((s) => [s.name, s.aliases]));
  assert.deepEqual(byName.get('phpstan'), ['stan', 'analyze']);
  assert.deepEqual(byName.get('cs'), ['style']);
  assert.deepEqual(byName.get('z'), []);
  assert.deepEqual(byName.get('w'), []);
});

test('parse: escaped characters in a name keep the right anchor', () => {
  const text = '{ "scripts": { "a\\"b": "x" } }';
  const [s] = scriptsOf(text);
  assert.equal(s.name, 'a"b');
  assert.equal(text.slice(s.nameOffset, s.nameOffset + s.nameLength), '"a\\"b"');
});

// ---- isAlwaysUsed ----

test('isAlwaysUsed: Composer events, from each documented group', () => {
  for (const name of ['post-install-cmd', 'pre-autoload-dump', 'post-update-cmd', 'pre-operations-exec', 'post-package-uninstall', 'pre-pool-create']) {
    assert.equal(isAlwaysUsed(name, new Set()), true, name);
  }
});

test('isAlwaysUsed: pre-/post- around a real sibling, not around a missing one, not bare prefixes', () => {
  assert.equal(isAlwaysUsed('pre-build', new Set(['build'])), true);
  assert.equal(isAlwaysUsed('post-build', new Set(['build'])), true);
  assert.equal(isAlwaysUsed('pre-build', new Set(['other'])), false);
  assert.equal(isAlwaysUsed('pre-', new Set([''])), false);
  assert.equal(isAlwaysUsed('lint', new Set(['lint'])), false);
  assert.equal(isAlwaysUsed('Post-Install-Cmd', new Set()), false);
});

// ---- isReferenced (ported from the IntelliJ ScriptReferenceMatcherTest) ----

test('isReferenced: composer run-script and bare composer <name>', () => {
  assert.equal(isReferenced('composer run-script test', 'test'), true);
  assert.equal(isReferenced('composer test', 'test'), true);
});

test('isReferenced: every invocation shape Composer documents', () => {
  for (const text of [
    'composer run test',
    'composer run-script --timeout=0 test',
    'composer run-script --timeout 0 test',
    'composer -n run test',
    'composer --no-interaction --working-dir=app test',
    'composer -d app test',
    'php composer.phar run-script test',
    './composer.phar test',
    'bin/composer test',
    '@composer run test',
    'COMPOSER_MEMORY_LIMIT=-1 composer test -- --filter Foo',
    'run: composer test',
    '"composer test"',
    'composer\ttest',
  ]) {
    assert.equal(isReferenced(text, 'test'), true, text);
  }
});

test('isReferenced: names are matched whole', () => {
  assert.equal(isReferenced('composer test-integration', 'test'), false);
  assert.equal(isReferenced('composer test:unit', 'test:unit'), true);
  assert.equal(isReferenced('composer test:unit', 'test'), false);
  assert.equal(isReferenced('composer test', 'test:unit'), false);
  assert.equal(isReferenced('composer test.php', 'test'), false);
  assert.equal(isReferenced('composer test/x', 'test'), false);
  assert.equal(isReferenced('composer tes', 'test'), false);
});

test('isReferenced: not composer, or composer without the name', () => {
  assert.equal(isReferenced('This project uses Composer for dependency management.', 'test'), false);
  assert.equal(isReferenced('Run the test suite before merging.', 'test'), false);
  assert.equal(isReferenced('composer-normalize test', 'test'), false);
  assert.equal(isReferenced('mycomposer test', 'test'), false);
  assert.equal(isReferenced('composer install', 'test'), false);
  assert.equal(isReferenced('', 'test'), false);
  assert.equal(isReferenced('@test', 'test'), false); // @name only counts inside composer.json
});

test('isReferenced: regex characters in a name are literal', () => {
  assert.equal(isReferenced('composer a.b', 'a.b'), true);
  assert.equal(isReferenced('composer axb', 'a.b'), false);
  assert.equal(isReferenced('composer x+y', 'x+y'), true);
  assert.equal(isReferenced('composer xxy', 'x+y'), false);
  assert.equal(isReferenced('composer (a)', '(a)'), true);
  assert.equal(isReferenced('composer $x', '$x'), true);
});

// ---- isReferencedFromScript ----

test('isReferencedFromScript: Composer @name inside composer.json', () => {
  assert.equal(isReferencedFromScript('@lint', 'lint'), true);
  assert.equal(isReferencedFromScript('@lint --fix', 'lint'), true);
  assert.equal(isReferencedFromScript('@php vendor/bin/x\n@lint', 'lint'), true);
  assert.equal(isReferencedFromScript('@composer lint', 'lint'), true);
  assert.equal(isReferencedFromScript('@lint:strict', 'lint'), false);
  assert.equal(isReferencedFromScript('@lint2', 'lint'), false);
  assert.equal(isReferencedFromScript('email@lint', 'lint'), false);
  assert.equal(isReferencedFromScript('@@lint', 'lint'), false);
  assert.equal(isReferencedFromScript('@putenv X=1', 'lint'), false);
});

// ---- dynamic invocations ----

test('mentionsName: only as a value a variable can take', () => {
  assert.equal(mentionsName('task: [phpstan, smoke]', 'phpstan'), true);
  assert.equal(mentionsName('task: [phpstan, smoke]', 'smoke'), true);
  assert.equal(mentionsName('  - command: phpstan\n', 'phpstan'), true);
  assert.equal(mentionsName('matrix:\n  - smoke\n', 'smoke'), true);
  assert.equal(mentionsName('matrix:\r\n  - smoke\r\n', 'smoke'), true);
  assert.equal(mentionsName('echo "export GRUMPHP_COMMAND=grumphp_complete" >> $BASH_ENV', 'grumphp_complete'), true);
  assert.equal(mentionsName('run: vendor/bin/php-cs-fixer fix --dry-run', 'fix'), false);
  assert.equal(mentionsName('task: [phpstan-baseline]', 'phpstan'), false);
  assert.equal(mentionsName("      # not the 'fix' script: the tool itself", 'fix'), false);
});

test('hasDynamicInvocation', () => {
  assert.equal(hasDynamicInvocation('run: composer ${{ matrix.command }}'), true);
  assert.equal(hasDynamicInvocation('composer run ${GRUMPHP_COMMAND}'), true);
  assert.equal(hasDynamicInvocation('composer run-script $TASK'), true);
  assert.equal(hasDynamicInvocation('docker compose run app composer $(ARGS)'), true);
  assert.equal(hasDynamicInvocation('composer install --no-progress'), false);
  assert.equal(hasDynamicInvocation('echo $TASK'), false);
  assert.equal(hasDynamicInvocation(''), false);
});

// ---- scanUsage (ported from the IntelliJ UsageScannerTest) ----

test('scan: called from another script with composer <name>', () => {
  const usages = scanUsage([script('build', 'composer lint'), script('lint', 'phpcs')], new Map(), null);
  assert.equal(usages.find((u) => u.script.name === 'lint')?.verdict, 'USED_IN_OWN_COMPOSER_JSON');
});

test('scan: reused with @name is not orphaned (bug in 0.1.1)', () => {
  const scripts = scriptsOf('{ "scripts": { "test": ["@lint", "@phpunit"], "lint": "phpcs", "phpunit": "phpunit" } }');
  const usages = new Map(scanUsage(scripts, new Map(), null).map((u) => [u.script.name, u]));
  assert.equal(usages.get('lint')?.verdict, 'USED_IN_OWN_COMPOSER_JSON');
  assert.equal(usages.get('phpunit')?.verdict, 'USED_IN_OWN_COMPOSER_JSON');
  assert.equal(usages.get('lint')?.reason, 'called from this composer.json\'s own "test" script');
});

test('scan: a script calling itself is still orphaned', () => {
  const usages = scanUsage([script('loop', '@loop')], new Map(), null);
  assert.equal(usages[0].verdict, 'ORPHANED');
});

test('scan: used in a project file, the first file in order names the reason', () => {
  const files = new Map([
    ['.github/workflows/ci.yml', 'run: composer test'],
    ['Makefile', 'test:\n\tcomposer test'],
  ]);
  const usages = scanUsage([script('test', 'phpunit')], files, null);
  assert.equal(usages[0].verdict, 'USED_IN_CI');
  assert.equal(usages[0].reason, 'called from .github/workflows/ci.yml');
});

test('scan: README', () => {
  const usages = scanUsage([script('test', 'phpunit')], new Map(), { label: 'readme.md', text: 'Run `composer test` first.' });
  assert.equal(usages[0].verdict, 'USED_IN_README');
  assert.equal(usages[0].reason, 'mentioned in readme.md');
});

test('scan: lifecycle event with zero references', () => {
  assert.equal(scanUsage([script('post-install-cmd', 'echo hi')], new Map(), null)[0].verdict, 'LIFECYCLE_HOOK');
});

test('scan: run through one of its scripts-aliases', () => {
  const usages = scanUsage([script('phpstan', 'phpstan analyse', ['stan'])], new Map([['Makefile', 'lint:\n\tcomposer stan']]), null);
  assert.equal(usages[0].verdict, 'USED_IN_CI');
});

test('scan: reused through an alias with @alias', () => {
  const usages = scanUsage([script('phpstan', 'x', ['stan']), script('check', '@stan')], new Map(), null);
  assert.equal(usages[0].verdict, 'USED_IN_OWN_COMPOSER_JSON');
});

test('scan: picked from a CI matrix by a dynamic invocation', () => {
  const workflow = 'matrix:\n  include:\n    - command: phpstan\n    - command: smoke\nsteps:\n  - run: composer ${{ matrix.command }}';
  const scripts = [script('phpstan', 'phpstan'), script('smoke', 'php smoke.php'), script('legacy', 'php old.php')];
  const usages = new Map(scanUsage(scripts, new Map([['.github/workflows/ci.yml', workflow]]), null).map((u) => [u.script.name, u]));
  assert.equal(usages.get('phpstan')?.verdict, 'USED_IN_CI');
  assert.equal(usages.get('phpstan')?.reason, 'possibly called from .github/workflows/ci.yml, through a variable');
  assert.equal(usages.get('smoke')?.verdict, 'USED_IN_CI');
  assert.equal(usages.get('legacy')?.verdict, 'ORPHANED');
});

test('scan: a name in a value without any dynamic composer call proves nothing', () => {
  const usages = scanUsage([script('phpstan', 'x')], new Map([['ci.yml', 'task: [phpstan]\nrun: vendor/bin/phpstan analyse']]), null);
  assert.equal(usages[0].verdict, 'ORPHANED');
});

test('scan: no reference anywhere', () => {
  const usages = scanUsage([script('old-task', 'echo legacy')], new Map(), { label: 'README.md', text: 'Nothing about old-task here.' });
  assert.equal(usages[0].verdict, 'ORPHANED');
  // No double hyphen, em dash (0x2014) or en dash (0x2013) in user-facing text.
  const dashes = new RegExp(['--', String.fromCharCode(0x2014), String.fromCharCode(0x2013)].join('|'));
  assert.doesNotMatch(usages[0].reason, dashes);
});
