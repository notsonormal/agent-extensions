import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BARE_SUCCESS_RESULT,
  DIFF_SHOWN_RESULT,
  classifyEditResult,
  isBashCommandReread,
  isBashSegmentReread,
  isReadToolPathMatch,
} from './edit-rereads.mjs';

const EDITED_PATH = '/repo/src/price.ts';
const CWD = '/repo';

test('edit results are classified as bare success, diff shown, or neither', () => {
  assert.equal(
    classifyEditResult('Successfully replaced 1 block(s) in src/price.ts.'),
    BARE_SUCCESS_RESULT,
  );
  const diffText =
    'Edited src/price.ts (1 replacement). Changed lines (- old, + new):\n  1 | - old\n  1 | + new';
  assert.equal(classifyEditResult(diffText), DIFF_SHOWN_RESULT);
  assert.equal(
    classifyEditResult(diffText.replace('(1 replacement)', '(2 replacements)')),
    DIFF_SHOWN_RESULT,
  );
  assert.equal(classifyEditResult('Failed to edit src/price.ts'), null);
  assert.equal(
    classifyEditResult(`prefix ${diffText}`),
    null,
  );
  assert.equal(
    classifyEditResult('Edited src/price.ts (1 replacement). Changed lines (- old, + new):'),
    null,
  );
});

test('a bash segment counts as a re-read only for a read command naming the edited file', () => {
  assert.equal(isBashSegmentReread('cat /repo/src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isBashSegmentReread('head -20 src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isBashSegmentReread('tail -n 20 src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isBashSegmentReread('nl -ba src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isBashSegmentReread("grep -n 'total' src/price.ts", EDITED_PATH, CWD), true);
  assert.equal(isBashSegmentReread('rg total src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isBashSegmentReread("sed -n '1,20p' src/price.ts", EDITED_PATH, CWD), true);
  assert.equal(isBashSegmentReread("sed '1,20p' src/price.ts", EDITED_PATH, CWD), false);
  assert.equal(isBashSegmentReread('cat price.ts', EDITED_PATH, CWD), true);
  assert.equal(isBashSegmentReread('cat price.ts.bak', EDITED_PATH, CWD), false);
  assert.equal(isBashSegmentReread('cat other/src/price.ts', EDITED_PATH, CWD), false);
  assert.equal(isBashSegmentReread('cat src/price.ts', EDITED_PATH, '/elsewhere'), true);
  assert.equal(isBashSegmentReread('cat price.ts', EDITED_PATH, '/elsewhere'), true);
});

test('git commands do not count as bash re-reads through separators or command words', () => {
  assert.equal(isBashCommandReread('git add foo.rs | tail -1', '/repo/foo.rs', CWD), false);
  assert.equal(isBashCommandReread('git add tail.rs', '/repo/tail.rs', CWD), false);
  assert.equal(isBashCommandReread('git add src/price.ts', EDITED_PATH, CWD), false);
});

test('a bash command splits on separators and counts a read segment naming the file', () => {
  assert.equal(isBashCommandReread('cd /repo && cat src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isBashCommandReread('git status; head src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isBashCommandReread('cat src/price.ts | tail -20', EDITED_PATH, CWD), true);
  assert.equal(isBashCommandReread('cat src/price.ts\ntrue', EDITED_PATH, CWD), true);
});

test('a read tool path matches only the edited path normalised against the session cwd', () => {
  assert.equal(isReadToolPathMatch('/repo/src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isReadToolPathMatch('src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isReadToolPathMatch('./src/price.ts', EDITED_PATH, CWD), true);
  assert.equal(isReadToolPathMatch('price.ts', EDITED_PATH, CWD), false);
  assert.equal(isReadToolPathMatch('other/src/price.ts', EDITED_PATH, CWD), false);
  assert.equal(isReadToolPathMatch('src/price.ts.bak', EDITED_PATH, CWD), false);
});
