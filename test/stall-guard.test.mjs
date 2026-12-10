// حارس التعليق لازم يشوف الشغل الحقيقي (📄/🧩/☁️) حتى لو الأسطر الدورية
// (النبضة + أرقام النطاق) جاية بعده، وما يعتبرش نفس السطر المتكرر تقدّم.
import { lastProgressLineOf, progressKey, NO_PROGRESS } from '../runner/stall-guard.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const T = (ts, rest) => `2026-12-10T${ts}Z [2026-12-10T${ts}Z] ${rest}`;
const stats = (ts) => [T(ts, 'نبضة: 884 ملف · مستني 60 · شغال 0 · نص في الطابور 793'), T(ts, 'نطاق: 173 ملف بنص · 345823027 سطر'), T(ts, 'حجم بالميجا: txt 190202 · zip 136555'), T(ts, 'إجمالي الحجم: 450.1 جيجا')];

// 1) شغل حقيقي بعدين أرقام دورية: لازم يرجع سطر الشغل
const working = [...stats('11:30:00'), T('11:30:20', '  📄 33a0bb72 · 1189 ميجا — 93 ميجا نص'), ...stats('11:32:00'), T('11:32:05', '☁️ قطعة seg-1001.enc اترفعت (54.8 ميجا)'), ...stats('11:34:00')];
const key1 = lastProgressLineOf(working);
ok('بيلاقي الشغل اللي ورا الأرقام الدورية', /seg-1001|📄/.test(String(key1)), String(key1));

// 2) وقوف حقيقي: نبضة وأرقام و⏸ بس
const idle = [T('11:36:00', '  💾 x · 1189 ميجا — بننزّله على الديسك'), ...stats('11:38:00'), T('11:38:30', '  ⏸ x · 1189 ميجا — واقف عند 0 ميجا'), ...stats('11:40:00'), T('11:40:30', '  ⏸ x · 1189 ميجا — واقف عند 0 ميجا'), ...stats('11:42:00')];
const key2 = lastProgressLineOf(idle);
ok('وقوف: آخر شغل حقيقي هو سطر التنزيل', /💾/.test(String(key2)), String(key2));

// 3) نفس الأرقام الدورية في وقتين مختلفين = مش تقدّم
ok('الأرقام الدورية مش تقدّم', progressKey(stats('11:40:00')[3]) === progressKey(stats('11:50:00')[3]), 'اتغيّرت');
ok('الأسطر الدورية مستثناة', stats('11:40:00').every((l) => NO_PROGRESS.test(l)));
ok('النبضة مستثناة', NO_PROGRESS.test(T('11:40:00', 'نبضة: 884 ملف')));

// 4) سطر شغل متكرر بنفس النص (نفس الملف واقف) مش تقدّم جديد
const same = [T('11:40:00', '  ⏸ x · 1 ميجا — واقف'), T('11:41:00', '  📄 x · 1 ميجا — 10 ميجا نص')];
ok('سطر الشغل بيرجع من غير طابع زمني', !String(lastProgressLineOf(same)).includes('2026-12-10'), String(lastProgressLineOf(same)));

// 5) لوج فيه أسطر دورية بس = مفيش تقدّم
ok('أسطر دورية بس = null', lastProgressLineOf([...stats('11:50:00')]) === null, String(lastProgressLineOf([...stats('11:50:00')])));

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
