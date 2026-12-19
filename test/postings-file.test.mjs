// ملف البوستنجز على الديسك: نفس نتيجة المصفوفة في الذاكرة، من غير تحميلها.
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePostingsFile, openPostingsFile, mergePostingsFiles, RECORD_BYTES } from '../runner/postings-file.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const work = mkdtempSync(join(tmpdir(), 'postings-'));

const SPAN = 1 << 20;
const N = 200_000;
const recs = new Float64Array(N);
for (let i = 0; i < N; i += 1) {
  const h = Math.floor(Math.random() * 5000);          // ٥٠٠٠ كلمة مختلفة
  const g = Math.floor(Math.random() * 800);            // ٨٠٠ ملف
  recs[i] = h * SPAN + g;
}

const p = join(work, 'postings.bin');
const n = writePostingsFile(p, recs);
ok('اتكتب', n === N, `${n}`);

const f = openPostingsFile(p);
ok('المقاس ٨ بايت للسجل', f.size === N * RECORD_BYTES, `${f.size}`);

// المقارنة مع مرجع في الذاكرة لنفس المدخلات
const sorted = Array.from(recs).sort((a, b) => a - b);
function refLookup(h) {
  const base = h * SPAN;
  const out = [];
  for (const v of sorted) { if (v >= base && v < base + SPAN) out.push(v - base); if (v >= base + SPAN) break; }
  return out;
}

let mismatches = 0;
const t0 = Date.now();
const probes = 300;
for (let k = 0; k < probes; k += 1) {
  const h = Math.floor(Math.random() * 5000);
  const got = f.lookup(h).sort((a, b) => a - b);
  const want = refLookup(h);
  if (got.length !== want.length || got.some((v, i) => v !== want[i])) mismatches += 1;
}
const ms = Date.now() - t0;
ok('كل الاستعلامات مطابقة للمرجع', mismatches === 0, `${mismatches} اختلاف`);
ok(`الاستعلام سريع (${probes} استعلام في ${ms} مللي)`, ms < 1500, `${ms} مللي`);

// كلمة مش موجودة
ok('كلمة مش موجودة = فاضي', f.lookup(999999).length === 0);
f.close();

// الدمج
const p2 = join(work, 'delta.bin');
writePostingsFile(p2, [1 * SPAN + 5, 1 * SPAN + 6, 2 * SPAN + 7]);
const p3 = join(work, 'merged.bin');
const total = mergePostingsFiles(p3, [p, p2]);
ok('الدمج جمع العدد', total === N + 3, `${total}`);
const m = openPostingsFile(p3);
ok('بعد الدمج الكلمة القديمة موجودة', m.lookup(1).length >= 2);
ok('بعد الدمج كلمة الدلتا موجودة', m.lookup(2).includes(7));
ok('الملف المدموج مرتّب', (() => { let prev = -1; for (let i = 0; i < Math.min(5000, m.count); i += 1) { const v = m.at(i); if (v < prev) return false; prev = v; } return true; })());
m.close();

// ملف مش موجود = null مش رمي
ok('ملف مش موجود = null', openPostingsFile(join(work, 'nope.bin')) === null);

rmSync(work, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
