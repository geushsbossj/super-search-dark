// عامل واحد: بياخد جزء من ملف نصي بالبايت وبيبني له قطعة فهرس لوحده.
import { openSegment } from './corpus.mjs';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const [file, startByte, endByte, outDb, uid, title, ext] = process.argv.slice(2);
const start = Number(startByte);
const end = Number(endByte);
const db = openSegment(outDb);
const ins = db.prepare('INSERT INTO lines(uid, lineno, text) VALUES (?, ?, ?)');
const insFile = db.prepare('INSERT OR REPLACE INTO files(uid, title, ext, lines, added_at) VALUES (?, ?, ?, ?, ?)');
let n = 0;
let lineno = 0;
let pending = 0;
const BATCH = 5000;
db.exec('BEGIN');
const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8', start, end }), crlfDelay: Infinity });
let first = start > 0;
for await (const line of rl) {
  if (first) { first = false; continue; } // أول سطر مقطوع من نص الملف
  lineno += 1;
  if (!line.trim()) continue;
  ins.run(uid, lineno, line.length > 4000 ? line.slice(0, 4000) : line);
  n += 1;
  pending += 1;
  if (pending >= BATCH) { pending = 0; db.exec('COMMIT'); await new Promise((r) => setImmediate(r)); db.exec('BEGIN'); }
}
db.exec('COMMIT');
try { db.exec("INSERT INTO lines_fts(lines_fts) VALUES('optimize')"); db.exec('ANALYZE'); } catch { /* مش أساسي */ }
insFile.run(uid, title || '', ext || 'txt', n, Math.floor(Date.now() / 1000));
console.log(JSON.stringify({ out: outDb, lines: n }));
