import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, MAX_ADDITIONAL_PATTERNS, isIgnored, readSettings } from '../settings';

test('settings: nothing set gives the defaults and no problems', () => {
  assert.deepEqual(readSettings({}), { settings: DEFAULTS, problems: [] });
});

test('settings: every valid severity is accepted', () => {
  for (const severity of ['hint', 'information', 'warning']) {
    const { settings, problems } = readSettings({ severity });
    assert.equal(settings.severity, severity);
    assert.deepEqual(problems, []);
  }
});

test('settings: an invalid severity falls back to information and names the setting', () => {
  for (const severity of ['Warning', 'error', '', null, 3, true, ['hint']]) {
    const { settings, problems } = readSettings({ severity });
    assert.equal(settings.severity, 'information', JSON.stringify(severity));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /phpComposerScriptCompanion\.severity/);
  }
});

test('settings: enabled must be a boolean', () => {
  assert.equal(readSettings({ enabled: false }).settings.enabled, false);
  for (const enabled of ['false', 0, null, {}]) {
    const { settings, problems } = readSettings({ enabled });
    assert.equal(settings.enabled, true);
    assert.match(problems[0], /phpComposerScriptCompanion\.enabled/);
  }
});

test('settings: ignoredScripts keeps valid names and reports each bad entry by position', () => {
  const { settings, problems } = readSettings({ ignoredScripts: ['legacy', '', '  ', 5, null, 'deploy:old'] });
  assert.deepEqual(settings.ignoredScripts, ['legacy', 'deploy:old']);
  assert.equal(problems.length, 4);
  assert.match(problems[0], /ignoredScripts entry 2 /);
  assert.ok(isIgnored(settings, 'legacy'));
  assert.ok(!isIgnored(settings, 'Legacy'));
  assert.ok(!isIgnored(settings, 'legac'));
});

test('settings: ignoredScripts that is not a list is reported and ignored', () => {
  for (const ignoredScripts of ['legacy', {}, 1]) {
    const { settings, problems } = readSettings({ ignoredScripts });
    assert.deepEqual(settings.ignoredScripts, []);
    assert.match(problems[0], /ignoredScripts must be a list/);
  }
});

test('settings: additionalFiles accepts relative patterns, trimmed', () => {
  const { settings, problems } = readSettings({ additionalFiles: ['ci/**/*.groovy', ' deploy.sh ', '*.yml', 'a..b/x'] });
  assert.deepEqual(settings.additionalFiles, ['ci/**/*.groovy', 'deploy.sh', '*.yml', 'a..b/x']);
  assert.deepEqual(problems, []);
});

test('settings: additionalFiles rejects patterns that leave the folder or are not patterns', () => {
  const bad = ['../ci/x', 'a/../../b', '/etc/passwd', 'C:/x', 'c:x', 'ci\\x.yml', '', '   ', 3, null];
  const { settings, problems } = readSettings({ additionalFiles: bad });
  assert.deepEqual(settings.additionalFiles, []);
  assert.equal(problems.length, bad.length);
  problems.forEach((problem, i) => assert.match(problem, new RegExp(`additionalFiles entry ${i + 1} `)));
  // The value itself is never repeated in the message.
  assert.ok(!problems.some((problem) => problem.includes('passwd')));
});

test('settings: additionalFiles is capped at MAX_ADDITIONAL_PATTERNS, the rest reported', () => {
  const exact = Array.from({ length: MAX_ADDITIONAL_PATTERNS }, (_, i) => `p${i}/*.sh`);
  assert.equal(readSettings({ additionalFiles: exact }).settings.additionalFiles.length, MAX_ADDITIONAL_PATTERNS);
  assert.deepEqual(readSettings({ additionalFiles: exact }).problems, []);
  const over = [...exact, 'extra/*.sh', 'more/*.sh'];
  const { settings, problems } = readSettings({ additionalFiles: over });
  assert.equal(settings.additionalFiles.length, MAX_ADDITIONAL_PATTERNS);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /over the limit of 20/);
});

test('settings: additionalFiles that is not a list is reported', () => {
  const { settings, problems } = readSettings({ additionalFiles: 'ci/*.groovy' });
  assert.deepEqual(settings.additionalFiles, []);
  assert.match(problems[0], /additionalFiles must be a list/);
});
