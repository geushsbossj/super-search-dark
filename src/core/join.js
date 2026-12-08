// ═══════════════════════════════════════════════════════════════════════
//  ضم أجزاء الأرشيف: بنلزق الأجزاء بالترتيب في بافر واحد وبعدين نفتحه.
//  ده لللأجزاء اللي بتدخل الذاكرة (المجموع تحت الحد). المجموعات الضخمة
//  بتتسجل بسببها صراحة بدل ما نحاول ونقع.
// ═══════════════════════════════════════════════════════════════════════

/** الحد الافتراضي للمجموع اللي بيدخل الذاكرة (512 ميجا) */
export const DEFAULT_JOIN_LIMIT = 512 * 1024 * 1024;

/**
 * @param {{order:number, buffer:Buffer}[]} pieces  الأجزاء (أي ترتيب، بنرتب بالـ order)
 * @returns {Buffer}
 */
export function joinParts(pieces = []) {
  const list = [...pieces].sort((a, b) => Number(a.order) - Number(b.order));
  const total = list.reduce((n, p) => n + p.buffer.length, 0);
  const out = Buffer.allocUnsafe(total);
  let at = 0;
  for (const p of list) {
    p.buffer.copy(out, at);
    at += p.buffer.length;
  }
  return out;
}

/** هل المجموعة صالحة للضم في الذاكرة؟ بيرجّع {ok, reason} */
export function canJoin(bytes, limit = DEFAULT_JOIN_LIMIT) {
  if (!Number.isFinite(Number(bytes)) || Number(bytes) <= 0) return { ok: false, reason: 'حجم غير معروف' };
  if (Number(bytes) > limit) {
    return { ok: false, reason: `المجموعة ${(Number(bytes) / 1e9).toFixed(1)} جيجا — أكبر من حد الضم في الذاكرة` };
  }
  return { ok: true, reason: '' };
}
