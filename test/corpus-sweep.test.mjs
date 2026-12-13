// امتى نمسح مجلد الفهرس؟ المساحة تقرر، مش العمر.
//
// القطع دي كاش البحث: القطعة بتتنزّل مرة، وكل استعلام بعد كده بيقرا منها.
// المسح بالعمر بس (أقدم من ٢٠ دقيقة) كان بيمسح الكاش وهو شغال: استعلام بارد
// خد ١١ دقيقة و٤٠ ثانية، ونفس الاستعلام بعديه على طول خد ١٦ دقيقة و٣٠
// ثانية، والديسك فيه ١١٦ جيجا فاضي.
//
// الاختبار ده بيحرس الحد من الناحيتين: فوقه القطع بتفضل، وتحته التنضيف
// القديم بيرجع بالظبط — عشان الرانر اللي مات عند ٢.٥ جيجا ما يتكررش.
import { shouldSweepCorpusDir, CORPUS_SWEEP_MIN_FREE_BYTES, corpusSweepCutoffMs } from '../runner/corpus-sweep.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const GB = 1024 ** 3;

// ١) فوق الحد: القطع بتفضل (الرانر الحقيقي كان فيه ١١٦ جيجا)
check('١١٦ جيجا فاضي = مفيش مسح', shouldSweepCorpusDir({ freeBytes: 116 * GB }) === false);
check('٦٠ جيجا فاضي = مفيش مسح', shouldSweepCorpusDir({ freeBytes: 60 * GB }) === false);
check('الحد بالظبط = مفيش مسح', shouldSweepCorpusDir({ freeBytes: 40 * GB, minFreeBytes: 40 * GB }) === false);

// ٢) تحت الحد: التنضيف القديم بيرجع
check('٣٠ جيجا فاضي = بنمسح', shouldSweepCorpusDir({ freeBytes: 30 * GB }) === true);
check('٢.٥ جيجا (الحالة اللي قتلت تشغيل) = بنمسح', shouldSweepCorpusDir({ freeBytes: 2.5 * GB }) === true);

// ٣) مساحة مش معروفة = بنمسح (الأمان أولاً)
check('مساحة مش معروفة = بنمسح', shouldSweepCorpusDir({ freeBytes: NaN }) === true);
check('مساحة مش معروفة خالص = بنمسح', shouldSweepCorpusDir({}) === true);

// ٤) الحد بيتغيّر من البيئة (الافتراضي ٤٠ جيجا)
check('الافتراضي ٤٠ جيجا', CORPUS_SWEEP_MIN_FREE_BYTES === 40 * GB, String(CORPUS_SWEEP_MIN_FREE_BYTES));
check('حد مخصص: ١٠٠ جيجا بيمسح عند ٨٠', shouldSweepCorpusDir({ freeBytes: 80 * GB, minFreeBytes: 100 * GB }) === true);

// ٥) العمر بيتحسب من دلوقتي (٢٠ دقيقة) — ده اللي بيتطبق لما نمسح
const now = 1_700_000_000_000;
check('العمر ٢٠ دقيقة', corpusSweepCutoffMs({ now }) === now - 20 * 60 * 1000, String(corpusSweepCutoffMs({ now })));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
