// تنضيف مجلد الفهرس: امتى نمسح القطع القديمة؟
//
// الحكاية: كان فيه مؤقت كل ٥ دقايق بيمسح أي ملف في مجلد الفهرس عمره أكتر من
// ٢٠ دقيقة، من غير ما يسأل عن المساحة الفاضية أصلاً. القطع هي كاش البحث:
// القطعة بتتنزّل مرة وبتتقرا منها كل استعلام بعد كده. مسحها بالعمر بس كان
// بيمسح الكاش وهو لسه شغال — قياس حقيقي: استعلام واحد قعد ١١ دقيقة و٤٠
// ثانية، ونفس الاستعلام بعديه على طول قعد ١٦ دقيقة و٣٠ ثانية، والقطعة اللي
// اتقتلت في النص هي السبب. والديسك وقتها كان فيه ١١٦ جيجا فاضي.
//
// القاعدة الجديدة: المساحة هي اللي تقرر، مش العمر. فوق الحد بنسيب القطع
// (هي كاش)، وتحت الحد بننضّف زي الأول بالظبط. الحد الافتراضي ٤٠ جيجا: فوق
// أرضية حارس المساحة (٢٥ جيجا) بهامش، وتحت اللي بيبقى فاضي فعلاً على
// الرانر (١١٦ جيجا) بكتير.
export const CORPUS_SWEEP_MIN_FREE_BYTES = Number(process.env.CORPUS_SWEEP_MIN_FREE_BYTES || 40 * 1024 ** 3);

/** نمسح مجلد الفهرس في اللفة دي؟ */
export function shouldSweepCorpusDir({ freeBytes, minFreeBytes = CORPUS_SWEEP_MIN_FREE_BYTES } = {}) {
  const free = Number(freeBytes);
  const floor = Number(minFreeBytes);
  // مش عارفين المساحة: ننضّف زي الأول. مساحة مش معروفة مش سبب نسيب الديسك يتملى.
  if (!Number.isFinite(free)) return true;
  if (!Number.isFinite(floor)) return true;
  return free < floor;
}

/** القطع الأقدم من كده بتتمسح (لما نمسح). */
export function corpusSweepCutoffMs({ now = Date.now(), olderThanMs = 20 * 60 * 1000 } = {}) {
  return Number(now) - Number(olderThanMs);
}
