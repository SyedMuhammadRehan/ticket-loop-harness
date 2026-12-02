#!/usr/bin/env node
// Makes the repo the ticket loop is tested on. The agent under test gets the app, its tickets
// and a profile; the answer key stays here.
//
// usage: node bench/new-bench.js <target folder> [--suite depot|ledgerline]
'use strict';
const path = require('path');
const { forSuite } = require('./lib.js');

const argv = process.argv.slice(2);
const at = argv.indexOf('--suite');
const suiteName = at >= 0 ? argv[at + 1] : 'depot';
const target = argv.find((a, i) => !a.startsWith('-') && argv[i - 1] !== '--suite');
if (!target) {
  console.error('usage: node bench/new-bench.js <target folder> [--suite depot|ledgerline]');
  process.exit(1);
}
try {
  const suite = forSuite(suiteName);
  const dest = suite.makeRepo(path.resolve(target));
  const first = suite.ticketIds()[0];
  const suiteFlag = suiteName === 'depot' ? '' : ` --suite ${suiteName}`;
  console.log(`new-bench: ${suite.label} is ready at ${dest}`);
  console.log(`  tickets: ${suite.ticketIds().join(', ')} under tickets/`);
  console.log('  next: open a NEW Claude Code session in that folder, then /ticket-loop:setup');
  console.log(`  run one: /ticket-loop ${first}   (paste tickets/${first}.md when it asks for the ticket)`);
  console.log(`  score it: node ${path.join('bench', 'score.js')} ${first} ${dest}${suiteFlag}`);
} catch (err) {
  console.error(`new-bench: ${err.message}`);
  process.exit(1);
}
