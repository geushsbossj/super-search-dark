// نسخ السيرفر المحلي المحفوظة على ديسك الرانر: سجل واحد، ومسح عند الحاجة.
//
// ⚠️ السياسة كانت بتتقرر عند خلاص الملف بس: الملف اللي بيخلص بيتشال نسخته لو
// المساحة ضاقت، لكن الملف اللي بيفشل أو بيتخطى بيسيب نسخته (عشان المحاولة
// الجاية). في تشغيل طويل النسخ دي بتتراكم لحد ما الفاضي ينزل تحت الأرضية،
// وبعدها الملفات الكبيرة بتتخطى "مفيش مساحة" وهي كانت هتتقري لو النسخ القديمة
// اتشالت. السجل ده بيخلّي المسح ممكن في أي لحظة، والأكبر الأول.
export function createRetainedCopies({ drop } = {}) {
  const kept = new Map(); // مسار -> بايت
  return {
    keep(path, bytes) {
      if (!path) return;
      kept.set(String(path), Math.max(0, Number(bytes) || 0));
    },
    forget(path) {
      if (path) kept.delete(String(path));
    },
    has(path) { return kept.has(String(path)); },
    get count() { return kept.size; },
    get bytes() {
      let t = 0;
      for (const b of kept.values()) t += b;
      return t;
    },
    /**
     * بيمسح الأكبر الأول لحد ما يتفك needBytes (أو يخلص السجل).
     * drop بيرجّع true لو الملف اتشال فعلًا.
     */
    async reap(needBytes) {
      const want = Math.max(0, Number(needBytes) || 0);
      if (!want) return { freed: 0, n: 0 };
      let freed = 0;
      let n = 0;
      const items = [...kept.entries()].sort((a, b) => b[1] - a[1]);
      for (const [p, b] of items) {
        if (freed >= want) break;
        let gone = false;
        try { gone = drop ? await drop(p) : false; } catch { gone = false; }
        kept.delete(p);
        if (gone) { freed += b; n += 1; }
      }
      return { freed, n };
    },
  };
}
