// اختيار القطع اللي استعلام واحد يفتحها: بالبايتات مش بالعدد.
//
// ليه: السقف القديم كان ٦٠ قطعة. لما الفهرس كبر لـ٥٠٠٦ قطعة و٢٠٥ جيجا، وفيهم
// ٣٥٢ قطعة فوق ١٠٠ ميجا، الستين قطعة بقوا ٦-١٢ جيجا في الاستعلام الواحد —
// يعني ١٢-٣٠ دقيقة تنزيل قبل ما أي نتيجة تظهر. العدد مش مقياس للوقت؛
// البايتات هي.
//
// وقاعدة تانية: لو الكلمة بتشاور على قطع كتير، ناخد الأصغر الأول. القطعة
// الصغيرة بتغطي نفس الكلمة بـ١/٤ التنزيل، والنتيجة اللي المستخدم بيشوفها
// مش بتفرق.
export const PIECE_MAX_BYTES = Number(process.env.CORPUS_SEARCH_BYTES || 500 * 1024 * 1024);

/**
 * @param {{candidates:number[], metaByN:Map<number,{bytes?:number}>, maxBytes?:number, maxPieces?:number}} p
 * @returns {{picked:number[], bytes:number, skipped:number}}
 */
export function pickPiecesByBytes({ candidates = [], metaByN = new Map(), maxBytes = PIECE_MAX_BYTES, maxPieces = Infinity } = {}) {
  const items = [];
  const seen = new Set();
  for (const c of candidates || []) {
    const n = Number(c);
    if (!Number.isFinite(n) || seen.has(n)) continue;
    seen.add(n);
    const meta = metaByN.get(n);
    if (!meta) continue;
    items.push({ n, bytes: Math.max(0, Number(meta.bytes) || 0) });
  }
  // الأصغر الأول، وبعده رقم القطعة (ترتيب ثابت بين تشغيلين).
  items.sort((a, b) => a.bytes - b.bytes || a.n - b.n);
  const picked = [];
  let bytes = 0;
  for (const it of items) {
    if (picked.length >= maxPieces) break;
    // القطعة الأولى بتاخد مكانها مهما كان حجمها: استعلام من غير قطعة = صفر
    // نتيجة، والصفر أسوأ من انتظار طويل.
    if (picked.length && bytes + it.bytes > maxBytes) break;
    picked.push(it.n);
    bytes += it.bytes;
  }
  return { picked, bytes, skipped: items.length - picked.length };
}
