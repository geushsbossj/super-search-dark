// سياسة الاحتفاظ بنسخة السيرفر المحلي من الأرشيفات.
//
// البوت بيسيب نسخة كل أرشيف على ديسك الرانر عشان مرور التغطية التاني ما
// ينزّلش الملف تاني. لكن النسخ دي بتاكل المساحة: وسط التشغيل الفاضي بينزل
// لحد 7 جيجا، وأي ملف كبير محتاج هامش أكبر من كده بيترمي "مفيش مساحة"
// (شوفنا 3 ملفات كده في اللوج، واحد منهم 4 جيجا كان محتاج 9.1 جيجا).
// فبنحتفظ بالنسخ بس طول ما فيه مساحة مريحة، وبنسيبها أول ما المساحة تقل.
export const KEEP_CACHE_MIN_BYTES = Number(process.env.KEEP_CACHE_MIN_BYTES || 60 * 1024 * 1024 * 1024);

/**
 * @param {{isArchive:boolean, freeBytes:number, thresholdBytes?:number}} p
 * @returns {boolean} نسيب النسخة للسيرفر ولا نشيلها
 */
export function shouldKeepServerCopy({ isArchive, freeBytes, thresholdBytes = KEEP_CACHE_MIN_BYTES }) {
  if (!isArchive) return false;
  const free = Number(freeBytes);
  if (!Number.isFinite(free)) return true; // مش عارفين المساحة: ما نمسحش
  return free >= Number(thresholdBytes);
}
