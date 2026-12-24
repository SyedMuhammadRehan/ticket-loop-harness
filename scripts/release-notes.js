#!/usr/bin/env node
// Prints the CHANGELOG section a version tag releases, and fails when the tag is not the version
// the manifests carry: `plugin update` compares versions, so a wrong tag names code nobody gets.
//
// usage: node scripts/release-notes.js v0.74.1
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function notesFor(tag, { version, changelog }) {
  if (tag !== `v${version}`) throw new Error(`the tag is "${tag}" and package.json says ${version}, so the tag should be v${version}`);
  const sections = changelog.replace(/\r\n/g, '\n').split(/^## /m).slice(1);
  const section = sections.find((s) => s.startsWith(`${version} `) || s.startsWith(`${version}\n`));
  const body = section ? section.slice(section.indexOf('\n') + 1).trim() : '';
  if (!body) throw new Error(`CHANGELOG.md has nothing under ${version}`);
  return `${body}\n`;
}

function main() {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  try {
    process.stdout.write(notesFor(process.argv[2] || '', { version, changelog }));
  } catch (err) {
    console.error(`release-notes: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();
module.exports = { notesFor };
