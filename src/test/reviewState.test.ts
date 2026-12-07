import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HITS_BEFORE_PROMPT, MAX_TRACKED_KEYS, findingKey, fingerprint, recordHitState } from '../reviewState';
import { parseComposerJson } from '../composerScripts';

test('a finding keeps its key when lines are inserted above it (bug in 0.1.1: keyed by line)', () => {
  const before = '{\n  "scripts": {\n    "legacy": "x"\n  }\n}';
  const after = '{\n  "name": "a/b",\n  "description": "added",\n  "scripts": {\n    "legacy": "x"\n  }\n}';
  const keyOf = (text: string): string => {
    const parsed = parseComposerJson(text);
    assert.equal(parsed.kind, 'ok');
    assert.ok(parsed.kind === 'ok');
    return findingKey('file:///p/composer.json', parsed.scripts[0]);
  };
  assert.equal(keyOf(before), keyOf(after));
  const a = { name: 'a', nameOffset: 0 };
  assert.notEqual(findingKey('file:///p/composer.json', a), findingKey('file:///p/composer.json', { name: 'b', nameOffset: 0 }));
  assert.notEqual(findingKey('file:///p/composer.json', a), findingKey('file:///q/composer.json', a));
});

const KEY = 'file:///c%3A/Users/someone/projects/secret-client/composer.json#legacy-import';

test('fingerprint: fixed length, stable, one-way, distinct per key', () => {
  assert.match(fingerprint(KEY), /^[0-9a-f]{16}$/);
  assert.equal(fingerprint(KEY), fingerprint(KEY));
  assert.notEqual(fingerprint(KEY), fingerprint(`${KEY}2`));
  assert.match(fingerprint(''), /^[0-9a-f]{16}$/);
});

test('stored state never contains the file path or the script name', () => {
  let seen: string[] = [];
  for (let i = 0; i < HITS_BEFORE_PROMPT + 3; i++) {
    const result = recordHitState(seen, `${KEY}${i}`, false, false);
    if (result.seen !== null) seen = result.seen;
  }
  const stored = JSON.stringify(seen);
  assert.equal(stored.includes('secret-client'), false);
  assert.equal(stored.includes('composer.json'), false);
  assert.equal(stored.includes('legacy-import'), false);
});

test('the same finding is counted once', () => {
  const first = recordHitState([], KEY, false, false);
  assert.deepEqual(first.seen?.length, 1);
  const again = recordHitState(first.seen ?? [], KEY, false, false);
  assert.equal(again.seen, null);
  assert.equal(again.showPrompt, false);
});

test('prompt at exactly HITS_BEFORE_PROMPT distinct findings, not one before', () => {
  let seen: string[] = [];
  for (let i = 1; i < HITS_BEFORE_PROMPT; i++) {
    const result = recordHitState(seen, `k${i}`, false, false);
    assert.equal(result.showPrompt, false, `hit ${i}`);
    seen = result.seen ?? seen;
  }
  assert.equal(recordHitState(seen, 'k-last', false, false).showPrompt, true);
});

test('closed without choosing: prompts again after a new finding in a later session, never twice per session', () => {
  let seen: string[] = [];
  for (let i = 0; i < HITS_BEFORE_PROMPT; i++) seen = recordHitState(seen, `k${i}`, false, false).seen ?? seen;
  assert.equal(recordHitState(seen, 'k-new', false, true).showPrompt, false); // same session
  assert.equal(recordHitState(seen, 'k-new', false, false).showPrompt, true); // later session
});

test('answered: no count, no prompt', () => {
  const result = recordHitState([], KEY, true, false);
  assert.equal(result.seen, null);
  assert.equal(result.showPrompt, false);
});

test('the stored list is capped at MAX_TRACKED_KEYS', () => {
  let seen: string[] = [];
  for (let i = 0; i < MAX_TRACKED_KEYS + 25; i++) seen = recordHitState(seen, `k${i}`, false, true).seen ?? seen;
  assert.equal(seen.length, MAX_TRACKED_KEYS);
});
