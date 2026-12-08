// قياس الاستخراج: ملف واحد ورا التاني مقابل مجموعة عمّال.
//   node bench/extract-throughput.mjs [المجلد] [العدد] [التوازي...]
// بيقيس الطريقتين: الاستدعاء المتزامن (زي الأول) والـ worker pool (زي دلوقتي).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extractText } from '../extractor/extract-text.mjs';
import { extractInWorker } from '../runner/extract-pool.mjs';

const DIR = process.argv[2] || '/tmp/extbench';
const files = readdirSync(DIR).filter((f) => f.endsWith('.pdf')).sort();
const N = Math.min(Number(process.argv[3] || files.length), files.length);
const conc = (process.argv[4] || '1,8').split(',').map(Number);
const jobs = files.slice(0, N).map((f) => ({ path: join(DIR, f), ext: 'pdf', mime: 'application/pdf' }));

async function runPool(concurrency, mode) {
  const queue = [...jobs];
  let done = 0;
  const t0 = process.hrtime.bigint();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) {
      const job = queue.shift();
      if (!job) return;
      const buffer = await readFile(job.path); // بتحاكي تنزيل من تيليجرام
      if (mode === 'worker') await extractInWorker({ buffer, ext: job.ext, mime: job.mime, passwords: [] });
      else extractText({ buffer, ext: job.ext, mime: job.mime, passwords: [] });
      done += 1;
    }
  }));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { mode, concurrency, files: done, ms: Math.round(ms), perMinute: Math.round((done / ms) * 60000) };
}

const single = readFileSync(jobs[0].path);
const t0 = process.hrtime.bigint();
extractText({ buffer: single, ext: 'pdf', mime: 'application/pdf', passwords: [] });
const cpuMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e6);

const rows = [];
for (const mode of ['sync', 'worker']) {
  for (const c of conc) rows.push(await runPool(c, mode));
}
console.log(JSON.stringify({ dir: DIR, files: N, sizeKB: Math.round(statSync(jobs[0].path).size / 1024), singleFileMs: cpuMs, rows }, null, 1));
