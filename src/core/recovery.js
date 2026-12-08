// ═══════════════════════════════════════════════════════════════════════
//  "رجعت أشتغل": البوت كان واقف فترة، فلازم يقول للمالك.
//
//  مفيش تخمين: بنقارن وقت النبضة اللي فاتت بوقت النهارده. سلسلة عادية
//  (تشغيل بيسلّم لتشغيل) بتسيب النبضة عمرها ثواني، فوقفة الحارس أو الـ cron
//  بتسيبها دقايق. الفرق ده هو اللي بيقرر إذا كان فيه حاجة تتقال.
// ═══════════════════════════════════════════════════════════════════════

/** أقل مدة وقفة تستاهل رسالة (دقايق) */
export const RECOVERY_MIN_MINUTES = 5;

/** الوقفة بالدقايق من آخر نبضة (0 لو مفيش نبضة قديمة) */
export function recoveryMinutes(prevBeat, now) {
  const prev = Number(prevBeat) || 0;
  if (prev <= 0) return 0;
  const gap = Math.floor(Number(now) || 0) - prev;
  return gap > 0 ? Math.round(gap / 60) : 0;
}

/** هل الوقفة طويلة كفاية عشان نقول للمالك؟ */
export function shouldAnnounceRecovery(prevBeat, now, minMinutes = RECOVERY_MIN_MINUTES) {
  return recoveryMinutes(prevBeat, now) >= minMinutes;
}

/** نص الرسالة — سطر واحد، بنفس صوت رسالة استرجاع السلسلة */
export function recoveryMessage(minutes) {
  const m = Math.max(1, Math.round(Number(minutes) || 1));
  return `رجعت أشتغل تاني — كنت واقف حوالي ${m} دقيقة. كل حاجة زي ما هي.`;
}
