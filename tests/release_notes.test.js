'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { REPO_ROOT } = require('./helpers.js');
const { notesFor } = require(path.join(REPO_ROOT, 'scripts', 'release-notes.js'));

const changelog = '# Changelog\r\n\r\n## 1.2.0 — 2026-01-02\r\n\r\n- New.\r\n\r\n## 1.1.0 — 2026-01-01\r\n\r\n- Old.\r\n';

test('the notes are the section of the version the tag names, and no other', () => {
  assert.strictEqual(notesFor('v1.2.0', { version: '1.2.0', changelog }), '- New.\n');
});

test('a tag that is not the version in the manifests is refused', () => {
  for (const tag of ['v1.1.0', '1.2.0', '']) assert.throws(() => notesFor(tag, { version: '1.2.0', changelog }), /should be v1\.2\.0/);
});

test('a version with nothing in the changelog is refused', () => {
  assert.throws(() => notesFor('v1.3.0', { version: '1.3.0', changelog }), /nothing under 1\.3\.0/);
});
