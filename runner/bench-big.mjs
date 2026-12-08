// قياس حقيقي: بيولّد ملف نص كبير بنفس المحتوى كل مرة، وبيفهرسه على كل الأنوية
// (كل عامل بيبني قطعته لوحده، مفيش دمج)، وبيرجّع الوقت الفعلي.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, rmSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import os from 'node:os';

const GB = Number(process.env.BENCH_GB || 1.2);
const SHARDS = Number(process.env.BENCH_SHARDS || Math.max(1, os.cpus().length));
const FILE = process.env.BENCH_FILE || '/tmp/bench-big.txt';
const DIR = '/tmp/bench-shards';

function newlineAt(fd, pos, size) {
  const buf = Buffer.alloc(1 << 20);
  let at = pos;
  while (at < size) {
    const n = readSync(fd, buf, 0, buf.length, at);
    if (!n) return size;
    const idx = buf.subarray(0, n).indexOf(10);
    if (idx >= 0) return at + idx + 1;
    at += n;
  }
  return size;
}

async function generate() {
  const words = ['the', 'emperor', 'city', 'river', 'كتاب', 'سطر', 'chapter', 'night', 'garden', 'stone', 'كلمة', 'بحر'];
  const out = createWriteStream(FILE);
  let written = 0;
  let i = 0;
  const target = Math.round(GB * 1024 ** 3);
  let buf = '';
  while (written < target) {
    const parts = [];
    for (let k = 0; k < 4000; k += 1) {
      i += 1;
      parts.push(`BIGMARK-${String(i).padStart(9, '0')} ${words[i % words.length]} ${words[(i * 7) % words.length]} ${words[(i * 13) % words.length]} line ${i}`);
    }
    buf = parts.join('\n') + '\n';
    written += Buffer.byteLength(buf);
    if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
  }
  await new Promise((r) => out.end(r));
  return written;
}

const t0 = Date.now();
const bytes = await generate();
const genMs = Date.now() - t0;
const size = statSync(FILE).size;
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
const fd = openSync(FILE, 'r');
const bounds = [0];
for (let k = 1; k < SHARDS; k += 1) bounds.push(newlineAt(fd, Math.round((size * k) / SHARDS), size));
bounds.push(size);
closeSync(fd);
const t1 = Date.now();
const results = await Promise.all(
  Array.from({ length: SHARDS }, (_, k) => new Promise((res, rej) => {
    const p = spawn(process.execPath, ['runner/index-chunk.mjs', FILE, String(bounds[k]), String(bounds[k + 1]), `${DIR}/seg-${String(k + 1).padStart(4, '0')}.db`, `bench-${k}`, `bench-${k}.txt`, 'txt'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('exit', (c) => (c === 0 ? res(JSON.parse(out.trim())) : rej(new Error(`worker ${k} exit ${c}`))));
  })),
);
const ms = Date.now() - t1;
let lines = 0;
let segBytes = 0;
for (const r of results) lines += r.lines;
for (let k = 1; k <= SHARDS; k += 1) { try { segBytes += statSync(`${DIR}/seg-${String(k).padStart(4, '0')}.db`).size; } catch { /* */ } }
console.log(`📊 BENCH ${(size / 1024 ** 3).toFixed(2)} جيجا · ${lines} سطر · ${SHARDS} قطعة · فهرسة ${(ms / 1000).toFixed(1)} ث · ${Math.round(lines / (ms / 1000))} سطر/ث · ${(size / 1048576 / (ms / 1000)).toFixed(2)} ميجا/ث · قطع ${(segBytes / 1048576).toFixed(0)} ميجا · توليد ${(genMs / 1000).toFixed(1)} ث · أنوية ${os.cpus().length}`);
