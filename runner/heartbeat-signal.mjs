// قرار الحارس: البوت ميّت ولا لسه بيشتغل؟
//
// ⚠️ الحارس كان بيقرا النبضة من الداتابيز بس. البوت بيكتبها وقت الحفظ، والحفظ
// بيحصل بين الملفات، فملف واحد كبير بيخلّي النبضة تعدّي الحد والحارس يقفل
// تشغيل سليم (حصل فعلًا: تشغيل مات بعد 56 دقيقة وهو بيبني).
// بقى فيه ملف نبضة صغير على الفرع بيتكتب لوحده، والحارس بياخد الأحدث من
// الاتنين — والحد بقى 10 دقايق بدل 4.

/** الأحدث بين نبضة الداتابيز ونبضة الملف (ثواني). */
export function pickHeartbeat(dbSeconds, fileSeconds) {
  const a = Number(dbSeconds) || 0;
  const b = Number(fileSeconds) || 0;
  return Math.max(a, b);
}

/** النبضة قديمة؟ لو مفيش نبضة خالص، بنعتبرها قديمة. */
export function isStale(nowSeconds, heartbeatSeconds, staleSeconds) {
  const hb = Number(heartbeatSeconds) || 0;
  if (!hb) return true;
  return Number(nowSeconds) - hb >= Number(staleSeconds);
}
