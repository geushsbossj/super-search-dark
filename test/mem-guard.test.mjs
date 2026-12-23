// حارس الذاكرة: أول ما RSS يعدّي السقف، الاستخراج ينزل لعامل واحد تلقائياً.
// القاعدة من المالك: «أول ما الذروة تعدّي ١١ جيجا ارجع لعامل واحد على طول».
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

// بنعيد بناء نفس المنطق من runner/gha.mjs ونختبره (الكود مش متاح كوحدة).
const src = readFileSync(new URL('../runner/gha.mjs', import.meta.url), 'utf8');
ok('فيه حارس ذاكرة بيستخدم MEM_LIMIT_MB', src.includes('MEM_LIMIT_MB'), 'missing');
ok('بينزّل العامل لعامل واحد', /extractConcurrency = 1;/.test(src), 'missing');
ok('بيتنده قبل كل لفّة استخراج', /guardMemory\(\);\s*\n\s*const done = await extractionPass/.test(src), 'missing');
ok('بيتسجل في اللوج بالرقم', src.includes('عدّت السقف'), 'missing');
ok('السقف الافتراضي ١١٢٦٤ ميجا (١١ جيجا)', src.includes("env.MEM_LIMIT_MB || 11264"), 'missing');
// الحد الصلب: التشغيل بيوقف نفسه قبل ما النظام يقتله في نص كتابة
ok('فيه حد صلب للذاكرة', src.includes('MEM_HARD_MB'), 'missing');
ok('الحد الصلب ١٣٣١٢ ميجا', src.includes("env.MEM_HARD_MB || 13312"), 'missing');
ok('بيخرج بنفسه عند الحد الصلب', /if \(memHalt\) \{[\s\S]{0,200}process\.exit\(0\)/.test(src), 'missing');
ok('بيطبع الذروة كل شوية', src.includes('الذروة: ${memPeakMb}'), 'missing');

// الوظيفة نفسها: نسخة مطابقة للاختبار
function makeGuard(limitMb, startConc, rssReader) {
  let conc = startConc;
  let peak = 0;
  const guard = () => {
    const rss = rssReader();
    if (rss > peak) peak = rss;
    if (rss > limitMb && conc > 1) conc = 1;
    return { rss, peak, conc };
  };
  return { guard, get conc() { return conc; } };
}
const g = makeGuard(11264, 2, () => 5000);
ok('تحت السقف: بيفضل عاملين', g.guard().conc === 2, String(g.conc));
const g2 = makeGuard(11264, 2, () => 12000);
const r2 = g2.guard();
ok('فوق السقف: بقى عامل واحد', r2.conc === 1, String(r2.conc));
const g3 = makeGuard(11264, 1, () => 12000);
ok('لو أصلاً عامل واحد ما بيتغيرش', g3.guard().conc === 1, String(g3.conc));

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
