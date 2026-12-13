// أي مسار بيكتب نص في الكوربس لازم يرجّع {added:true}. لو رمى بعد ما القطع
// اتعملت، الملف ما بيتعلّمش "مفهرس"، بيرجع الطابور، ويتقرا تاني للأبد —
// والعدّاد بيقف والطابور بيكبر. ده اللي حصل فعلًا: tSlot is not defined.
import { rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
// الحد بيتقرا وقت تحميل الموديول، فلازم قبل الـ import
process.env.SHARD_MIN_BYTES = '200000';
const { createCorpus } = await import('../runner/corpus.mjs');

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

// مسار التقسيم بيبدأ من ٢٠ ميجا — بننزّل الحد في الاختبار بدل ما نكتب ٢٠ ميجا
const work = join(tmpdir(), `reven-shardret-${process.pid}`);
mkdirSync(work, { recursive: true });
const logs = [];
const c = createCorpus({ dir: join(work, 'c'), upload: async (n) => ({ asset: n, bytes: 1 }), manifest: [], log: (m) => logs.push(String(m)) });

// نص كبير بما يكفي يدخل مسار التقسيم (SHARD_MIN_BYTES) — بنعدّي الحد
const big = Array.from({ length: 40000 }, (_, i) => `سطر رقم ${i} فيه كلام للبحث`).join('\n');
let threw = ''; let res = null;
try { res = await c.addSharded('uid-sharded', big, { title: 'ملف كبير', ext: 'txt' }, 2); }
catch (err) { threw = String(err?.message || err); }
check('addSharded ما بترميش', threw === '', threw);
check('بترجّع added:true', Boolean(res && res.added === true), JSON.stringify(res));
check('بترجّع عدد سطور', Boolean(res && res.lines > 0), JSON.stringify(res));
check('سطر اللوج اتنفذ', logs.some((l) => l.includes('🧩')), JSON.stringify(logs.slice(-2)));
// بعد الرفع النسخة المحلية بتتشال، فالبحث مش هيلاقي حاجة هنا — المهم إن
// مفيش خطأ اتسجل وإن الدالة رجّعت نجاح.
check('مفيش تحذير اتسجل', !logs.some((l) => l.startsWith('⚠️')), JSON.stringify(logs.filter((l) => l.startsWith('⚠️'))));

rmSync(work, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
