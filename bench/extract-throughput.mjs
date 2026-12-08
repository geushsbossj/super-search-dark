// قياس سرعة الاستخراج: ملف واحد ورا التاني مقابل مجموعة عمّال.
//   node bench/extract-throughput.mjs [عدد الملفات] [التوازي]
// الملفات بتتولّد بـ reportlab في /tmp/extbench (شوف README).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { extractText } from '../extractor/extract-text.mjs';
import { applyExtractedText } from '../src/core/extract.js';

const DIR = process.env.EXTRACT_BENCH_DIR || '/tmp/extbench';
const files = readdirSync(DIR).filter((f) => f.endsWith('.pdf')).sort();
const N = Math.min(Number(process.argv[2] || files.length), files.length);

const jobs = files.slice(0, N).map((f, i) => ({
  uid: `B${i}`, title: f, clean_title: f, ext: 'pdf', mime_type: 'application/pdf',
  path: join(DIR, f),
}));

// ملف واحد: قراءة (بتحاكي تنزيل من تيليجرام) + استخراج + تحويل لداتابيز
async function one(job) {
  const buffer = await new Promise((res, rej) => {
    // قراءة غير متزامنة = نفس سلوك التنزيل في البوت
    import('node:fs').then(({ readFile }) => readFile(job.path, (e, b) => (e ? rej(e) : res(b))));
  });
  const out = extractText({ buffer, ext: job.ext, mime: job.mime_type, passwords: [] });
  applyExtractedText(job, out.text, 20000);
  return out.text.length;
}

async function runPool(concurrency) {
  const queue = [...jobs];
  let done = 0;
  const t0 = process.hrtime.bigint();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) {
      const job = queue.shift();
      if (!job) return;
      await one(job);
      done += 1;
    }
  }));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { concurrency, files: done, ms, perMinute: (done / ms) * 60000 };
}

// كلفة الاستخراج لوحده (CPU) على ملف واحد
const t0 = process.hrtime.bigint();
const buf = readFileSync(jobs[0].path);
for (let i = 0; i < 5; i += 1) extractText({ buffer: buf, ext: 'pdf', mime: 'application/pdf', passwords: [] });
const cpuMs = Number(process.hrtime.bigint() - t0) / 1e6 / 5;

const rows = [];
for (const c of [1, 8]) rows.push(await runPool(c));
console.log(JSON.stringify({ files: N, bytes: statSync(jobs[0].path).size, cpuMsPerFile: Math.round(cpuMs), rows }, null, 1));
