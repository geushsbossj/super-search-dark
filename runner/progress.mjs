// سطر تقدّم القراية الكاملة: الرقم كان بيطبع مرة واحدة عند بداية التشغيل،
// فالمتابعة كانت بتستنتج التقدّم من سطور "خلصت ملف" بدل رقم. السطر ده بيطبع
// كل شوية، ومعاه الفرق عن آخر طبع — عشان الرقم يبقى مقروء وهو شغال.
export function fullTextLine({ now = 0, prev = null, listed = 0, pending = 0 } = {}) {
  const delta = prev === null ? null : Number(now) - Number(prev);
  const deltaText = delta === null ? 'أول قراية' : `${delta >= 0 ? '+' : ''}${delta} من آخر طبع`;
  return `📊 قراية كاملة: ${Number(now)} ملف · ${deltaText} · متسجل بالأسماء: ${Number(listed)} · لسه ما اتلمسش: ${Number(pending)}`;
}
