// ═══════════════════════════════════════════════════════════════════════
//  مجموعات الأرشيف المجزّأ: .001 .002 .003 ...
//  الجزء لوحده ملوش معنى — لازم المجموعة كلها عشان نفتحها.
// ═══════════════════════════════════════════════════════════════════════

/** اسم المجموعة ورقم الجزء من اسم الملف، أو null لو مش جزء */
export function partOf(title) {
  const s = String(title || '').trim();
  const m = s.match(/^(.*?)\.(\d{3})$/);
  if (!m) return null;
  const index = Number(m[2]);
  if (!Number.isFinite(index) || index < 1) return null;
  return { base: m[1], index, ext: m[2] };
}

/** حالة مجموعة من الأجزاء (كل عنصر: {title, size, uid}) */
export function setStatus(items = []) {
  const parts = [];
  let base = '';
  for (const it of items) {
    const p = partOf(it.title);
    if (!p) continue;
    if (!base) base = p.base;
    if (p.base !== base) continue;
    parts.push({ ...p, ...it });
  }
  if (!parts.length) return null;
  parts.sort((a, b) => a.index - b.index);
  const last = parts[parts.length - 1].index;
  const have = new Set(parts.map((p) => p.index));
  const missing = [];
  for (let i = 1; i <= last; i++) if (!have.has(i)) missing.push(`.${String(i).padStart(3, '0')}`);
  const bytes = parts.reduce((n, p) => n + Number(p.size || 0), 0);
  return { base, parts, last, missing, complete: missing.length === 0, bytes };
}

/** رسالة السبب اللي بتتسجل في الداتابيز بدل السكوت */
export function setReason(st) {
  if (!st) return 'مش جزء أرشيف';
  if (!st.complete) return `مجموعة ناقصة: ناقص ${st.missing.join(' ')} (${st.parts.length} جزء موجود)`;
  return '';
}
