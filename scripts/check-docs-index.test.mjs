import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { checkDocsIndex } from './check-docs-index.mjs';

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Writes a fixture tree (relative path -> text) into a fresh temp folder and returns its root.
function tree(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'docs-index-'));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    if (text === undefined) continue; // an override of `undefined` leaves the file out
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  return root;
}

const ADR_TABLE_HEAD = '# ADRs\n\n| No. | Title | Status | Decision | Governs |\n|---|---|---|---|---|\n';
const adrRow = (no, file) => `| ${no} | [Title](${file}) | Accepted | Decision. | \`x\` |\n`;

// A clean tree: a root README, a docs index, and an ADR index with one row per ADR file.
function cleanFiles(overrides = {}) {
  return {
    'README.md': '# Root\n\n- [docs](docs/README.md)\n',
    'docs/README.md': '# Docs\n\n- [adr](adr/README.md)\n',
    'docs/adr/README.md': `${ADR_TABLE_HEAD}${adrRow('0001', '0001-first.md')}${adrRow('0002', '0002-second.md')}`,
    'docs/adr/0001-first.md': '# First\n',
    'docs/adr/0002-second.md': '# Second\n',
    ...overrides,
  };
}

test('a clean tree has no problems', () => {
  assert.deepEqual(checkDocsIndex(tree(cleanFiles())), []);
});

test('two ADR files with the same number each need their own row', () => {
  const root = tree(
    cleanFiles({
      'docs/adr/README.md': `${ADR_TABLE_HEAD}${adrRow('0018', '0018-deploys-run-only-by-hand.md')}${adrRow('0018', '0018-no-backup.md')}`,
      'docs/adr/0018-deploys-run-only-by-hand.md': '# A\n',
      'docs/adr/0018-no-backup.md': '# B\n',
      'docs/adr/0001-first.md': undefined,
      'docs/adr/0002-second.md': undefined,
    }),
  );
  assert.deepEqual(checkDocsIndex(root), []);
});

test('an ADR file with no row is named', () => {
  const root = tree(
    cleanFiles({ 'docs/adr/README.md': `${ADR_TABLE_HEAD}${adrRow('0001', '0001-first.md')}` }),
  );
  assert.deepEqual(checkDocsIndex(root), ['docs/adr/0002-second.md: missing row in docs/adr/README.md']);
});

test('a row that names a missing file is reported with its line', () => {
  const root = tree(
    cleanFiles({
      'docs/adr/README.md': `${ADR_TABLE_HEAD}${adrRow('0001', '0001-first.md')}${adrRow('0002', '0002-second.md')}${adrRow('0003', '0003-gone.md')}`,
    }),
  );
  assert.deepEqual(checkDocsIndex(root), [
    'docs/adr/README.md:7: row names missing file 0003-gone.md',
  ]);
});

test('the same ADR file in two rows is reported as a duplicate', () => {
  const root = tree(
    cleanFiles({
      'docs/adr/README.md': `${ADR_TABLE_HEAD}${adrRow('0001', '0001-first.md')}${adrRow('0002', '0002-second.md')}${adrRow('0001', '0001-first.md')}`,
    }),
  );
  assert.deepEqual(checkDocsIndex(root), ['docs/adr/README.md: duplicate row (2) for 0001-first.md']);
});

test('a numbered row with no link is reported', () => {
  const root = tree(
    cleanFiles({
      'docs/adr/README.md': `${ADR_TABLE_HEAD}${adrRow('0001', '0001-first.md')}${adrRow('0002', '0002-second.md')}| 0003 | No link yet | Accepted | x | y |\n`,
    }),
  );
  assert.deepEqual(checkDocsIndex(root), ['docs/adr/README.md:7: row has no link']);
});

test('a broken relative link in each index README is reported with its file and line', () => {
  const root = tree(
    cleanFiles({
      'README.md': '# Root\n\n- [gone](missing.md)\n',
      'docs/README.md': '# Docs\n\n- [gone](nope/)\n',
      'docs/adr/README.md': `${ADR_TABLE_HEAD}${adrRow('0001', '0001-first.md')}${adrRow('0002', '0002-second.md')}\nSee [gone](gone.md).\n`,
    }),
  );
  assert.deepEqual(checkDocsIndex(root), [
    'README.md:3: broken link missing.md',
    'docs/README.md:3: broken link nope/',
    'docs/adr/README.md:8: broken link gone.md',
  ]);
});

test('links that are not local files are skipped, and so are fenced code blocks', () => {
  const root = tree(
    cleanFiles({
      'README.md': [
        '# Root',
        '- [web](https://example.com/x)',
        '- [mail](mailto:someone@example.com)',
        '- [anchor](#top)',
        '- [folder](docs/)',
        '- [section](docs/README.md#adr)',
        '- [escapes](../../outside.md)',
        '',
        '```',
        '[example](does-not-exist.md)',
        '```',
        '',
      ].join('\n'),
    }),
  );
  // Only the link escaping the repo is reported: it cannot be resolved inside the repo.
  assert.deepEqual(checkDocsIndex(root), ['README.md:7: broken link ../../outside.md']);
});

test('tilde fences and inline code spans are skipped', () => {
  const root = tree(
    cleanFiles({
      'README.md': [
        '# Root',
        '~~~markdown',
        '[example](does-not-exist.md)',
        '~~~',
        'Write a link as `[text](does-not-exist.md)` or ``[a `b`](also-missing.md)``.',
        '',
      ].join('\n'),
    }),
  );
  assert.deepEqual(checkDocsIndex(root), []);
});

test('a fence closes only on the same character, at least as long', () => {
  const root = tree(
    cleanFiles({
      'README.md': [
        '# Root',
        '````',
        '~~~',
        '```',
        '[inside](does-not-exist.md)',
        '````',
        '[outside](missing.md)',
        '',
      ].join('\n'),
    }),
  );
  assert.deepEqual(checkDocsIndex(root), ['README.md:7: broken link missing.md']);
});

test('link text with brackets or code is still checked', () => {
  const root = tree(
    cleanFiles({
      'README.md': '# Root\n\n- [a[0]](gone.md)\n- [`b[1]`](also-gone.md)\n- [`ok`](docs/README.md)\n',
    }),
  );
  assert.deepEqual(checkDocsIndex(root), [
    'README.md:3: broken link gone.md',
    'README.md:4: broken link also-gone.md',
  ]);
});

test('percent-encoded link targets are decoded before they are checked', () => {
  const root = tree(
    cleanFiles({
      'README.md': '# Root\n\n- [spaced](docs/my%20notes.md)\n',
      'docs/my notes.md': '# Notes\n',
    }),
  );
  assert.deepEqual(checkDocsIndex(root), []);
});

test('a link to an empty or whitespace-only file is reported; a folder link is not', () => {
  const root = tree(
    cleanFiles({
      'docs/README.md':
        '# Docs\n\n- [adr](adr/README.md)\n- [baseline](baseline/README.md)\n- [blank](blank.md)\n- [folder](baseline/)\n',
      'docs/baseline/README.md': '',
      'docs/blank.md': ' \n\t\r\n',
    }),
  );
  assert.deepEqual(checkDocsIndex(root), [
    'docs/README.md:4: link to empty file baseline/README.md',
    'docs/README.md:5: link to empty file blank.md',
  ]);
});

test('an empty ADR file is reported through its row', () => {
  const root = tree(cleanFiles({ 'docs/adr/0002-second.md': '' }));
  assert.deepEqual(checkDocsIndex(root), ['docs/adr/README.md:6: link to empty file 0002-second.md']);
});

test('several faults in one tree are all reported', () => {
  const root = tree(
    cleanFiles({
      'README.md': '# Root\n\n- [gone](missing.md)\n',
      'docs/adr/README.md': `${ADR_TABLE_HEAD}${adrRow('0001', '0001-first.md')}${adrRow('0003', '0003-gone.md')}`,
    }),
  );
  assert.deepEqual(checkDocsIndex(root), [
    'docs/adr/README.md:6: row names missing file 0003-gone.md',
    'docs/adr/0002-second.md: missing row in docs/adr/README.md',
    'README.md:3: broken link missing.md',
  ]);
});
