// منطق حارس التعليق: إيه اللي بيتحسب تقدّم وإيه اللي لأ.
//
// ⚠️ الطابع الزمني في أول كل سطر بيتغيّر كل مرة، فمقارنة السطر كامل كانت
// بتخلّي نفس السطر المتكرر (أرقام النطاق كل دقيقتين) يبان تقدّم جديد.
// ولو استثنينا الأسطر الدورية من غير ما نشيل الطابع الزمني، بتحجب الشغل
// الحقيقي اللي قبلها لأن الحارس بيبص على آخر سطر مش دوري. الاتنين مع بعض.
export const NO_PROGRESS = /نبضة|heartbeat|⏸|اتحفظت على فرع state|⚠️ قطعة|ExperimentalWarning|trace-warnings|بحث ·|رد →|تحديث \d|ملف →|getUpdates|نطاق: \d|حجم بالميجا|إجمالي الحجم|تقدّم:/;

export function progressKey(line) {
  return String(line).replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*(\[[^\]]*\]\s*)?/, '');
}

// آخر سطر شغل حقيقي في اللوج. null معناها مفيش شغل في النافذة خالص.
export function lastProgressLineOf(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (NO_PROGRESS.test(line)) continue;
    return progressKey(line);
  }
  return null;
}
