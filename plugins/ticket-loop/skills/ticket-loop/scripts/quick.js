#!/usr/bin/env node
// The quick path for a small ticket: each step runs the harness commands a full run makes one
// by one, in order, and stops at the first that fails. Every record is written by the command
// that writes it on the full path, so a quick run's chain reads the same.
'use strict';

const USAGE =
  'usage: quick.js begin <TICKET> --why "<the change, and why it is small>"\n' +
  '       quick.js contract <runDir> --files <glob>[,<glob>]\n' +
  '       quick.js check <runDir> --decision "<line>"... [--tokens <n> --ms <n>]\n' +
  '       quick.js finish <runDir> --tokens <n> --ms <n> --summary "<text>"\n' +
  '       quick.js escalate <runDir> "<why the ticket is not small>"\n';

function main() {
  const [cmd] = process.argv.slice(2);
  switch (cmd) {
    default:
      process.stderr.write(USAGE);
      process.exit(1);
  }
}

if (require.main === module) main();
