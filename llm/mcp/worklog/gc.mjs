#!/usr/bin/env node
import { collectSessions, defaultRoot, validateIdleDays } from './src/storage/gc.mjs';

function usage() {
  return 'usage: node gc.mjs [--idle-days N] [--apply] [--root PATH]';
}

function parseArgs(argv) {
  let idleDays = 30;
  let root = defaultRoot;
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') apply = true;
    else if (arg === '--idle-days') {
      if (i + 1 >= argv.length) throw new Error(usage());
      idleDays = validateIdleDays(argv[++i]);
    } else if (arg === '--root') {
      if (i + 1 >= argv.length) throw new Error(usage());
      root = argv[++i];
    } else throw new Error(usage());
  }
  return { idleDays, root, apply };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  try {
    const result = await collectSessions(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.stderr.write(`${usage()}\n`);
    process.exitCode = 2;
  }
}

export { parseArgs };
