// حارس القفل: تشغيلين على نفس الفهرس في نفس الوقت = فهرس خربان (قطعتين
// بيترفعوا بنفس الرقم، ومانيڤست بيتكتب من الاتنين). القفل الطبيعي بتاع
// GitHub (concurrency group) بيمنع التزامن، بس لو التشغيل القديم اتجمّد
// وماتشالش، بيفضل ماسك القفل ومحدش بيشتغل.
//
// عشان كده القرار هنا مش بيعتمد على "فيه تشغيل شغال" (الحالة دي بتفضل
// in_progress للأبد)، بيعتمد على إشارة الحياة الحقيقية: النبضة اللي البوت
// بيكتبها على فرع الحالة كل دورة. نبضة عمرها أقل من 10 دقايق = فيه حد
// شغال فعلاً، ما نبدأش. أقدم من كده = اللي قبله ساكت أو مات، نستلم القفل
// ونسجّل إننا استلمناه.
//
// ⚠️ ده مطفي افتراضيًا: بيتفعّل بـ STALE_LOCK_GUARD=1 لما يتقرر إنه آمن.
export const STALE_SECONDS = 10 * 60;

export function lockDecision({ prevBeat = 0, now = Math.floor(Date.now() / 1000), staleSeconds = STALE_SECONDS } = {}) {
  const beat = Number(prevBeat) || 0;
  if (!beat) return { take: true, reason: 'free', ageSec: null };
  // ساعة الرانر ممكن تكون ورا شوية: عمر سالب = نبضة جديدة، مش قديمة
  const ageSec = Math.max(0, Number(now) - beat);
  if (ageSec >= staleSeconds) return { take: true, reason: 'stale', ageSec };
  return { take: false, reason: 'alive', ageSec };
}
