// بيبني البوت في ملف واحد (bot.mjs) عشان ينفع يتحط في ريبو GitHub
// من محرر النصوص مباشرة، من غير رفع شجرة ملفات.
//   node deploy/build-bot.mjs [outfile]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const out = process.argv[2] || '/downloads/bot.mjs';
const schema = readFileSync('schema.sql', 'utf8');
execFileSync('./node_modules/.bin/esbuild', [
  'runner/gha.mjs',
  '--bundle',
  '--platform=node',
  '--format=esm',
  '--target=node22',
  `--outfile=${out}`,
  '--external:node:*',
  `--define:__REVEN_SCHEMA__=${JSON.stringify(schema)}`,
  '--log-level=warning',
], { stdio: 'inherit' });
console.log(`تم: ${out}`);
