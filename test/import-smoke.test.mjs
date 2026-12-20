// كل موديول في الرانر والمستخرج لازم يتحمّل من غير خطأ.
//
// ⚠️ ليه الاختبار ده موجود: ٢٠ ديسمبر، patch استخدم tmpdir() في gha.mjs من غير
// ما يستوردها. node --check عدّى (فحص نحوي بس)، والتشغيل مات عند الإقلاع:
// ReferenceError قبل أي سطر لوج. تشغيل كامل اتحرق على اسم مش موجود.
// الاختبار هنا بيعمل import حقيقي لكل موديول، فأي اسم ناقص بيفشل في السويت
// مش في الإنتاج.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const MODULES = [
  'runner/gha.mjs',
  'runner/runtime.mjs',
  'runner/watchdog.mjs',
  'runner/revive.mjs',
  'runner/recover.mjs',
  'runner/corpus.mjs',
  'runner/wordindex.mjs',
  'extractor/archive.mjs',
  'extractor/extract-text.mjs',
  'extractor/transcribe.mjs',
  'src/adapters/sql-store.js',
];

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

// ⚠️ بنفس متغيرات البيئة اللي التشغيل بيشتغل بيها: الخطأ اللي حصل كان جوه
// فرع at top level بيتنفّذ بس لما TRANSCRIBE_SAMPLE=1. الاستيراد ببيئة فاضية
// عدّى والتشغيل مات، فالاختبار بيشغّل الاستيراد والرايات مفعّلة.
const ENV = {
  ...process.env,
  TRANSCRIBE_SAMPLE: '1',
  TRANSCRIBE: '1',
  TRANSCRIBE_BACKEND: 'local',
  REQUEUE_TEXT: '1',
};

for (const rel of MODULES) {
  const code = `import(${JSON.stringify(`file://${join(root, rel)}`)}).then(()=>process.exit(0)).catch((e)=>{console.error(String(e && e.message || e));process.exit(1)})`;
  try {
    execFileSync(process.execPath, ['-e', code], { timeout: 60_000, stdio: ['ignore', 'ignore', 'pipe'], env: ENV });
    check(`بيتحمّل: ${rel}`, true);
  } catch (err) {
    const msg = String((err.stderr && err.stderr.toString()) || err.message || err).split('\n')[0].slice(0, 160);
    check(`بيتحمّل: ${rel}`, false, msg);
  }
}

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
