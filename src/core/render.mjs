// ═══════════════════════════════════════════════════════════════════════
//  شكل الرد: سطر عنوان واحد، وبعده لكل ملف اسمه لوحده، وتحته كل مكان
//  ظهرت فيه الكلمة: النص حوالين الكلمة وموضعها. مفيش حشو.
//  نفس الشكل بالظبط بيتكتب في ملف .txt.
// ═══════════════════════════════════════════════════════════════════════

export const TG_LIMIT = 3900; // أقل من حد تيليجرام (4096) عشان الأمان

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const nameOf = (it) => clean(it.title || it.clean_title) || clean(it.uid);

/** الأجزاء اللي بتتكرر: ملف → سطور المواضع اللي جواه */
export function groupByFile(items = []) {
  const order = [];
  const map = new Map();
  for (const it of items) {
    const key = it.uid || nameOf(it);
    if (!map.has(key)) { map.set(key, { name: nameOf(it), item: it, hits: [] }); order.push(key); }
    const g = map.get(key);
    if (it.snippet) g.hits.push({ snippet: clean(it.snippet), pos: Number(it.char_start) || 0 });
  }
  return order.map((k) => map.get(k));
}

/** حالة الملف لو مفيش مقتطف: تاج قصير بدل سطر كامل */
export function fileTag(item) {
  if (!item) return '';
  if (item.text_status === 'skipped') return ' · مش مقروء';
  if (item.text_status && item.text_status !== 'done') return ' · لسه بيتفكّ';
  return ' · في الاسم';
}

export function renderHeader(total, files) {
  const f = Number(files) || 0;
  return f > 1 ? `لقيت ${total} مطابقة في ${f} ملف` : `لقيت ${total} مطابقة`;
}

export function renderFooter(pending) {
  const n = Number(pending) || 0;
  if (!n) return '';
  return n === 1 ? '(ملف واحد لسه بيتفكّ — دوّر تاني بعد شوية)' : `(${n} ملفات لسه بيتفكّوا — دوّر تاني بعد شوية)`;
}

/** كل الرد كأجزاء، وبعدين بيتقسم على رسائل */
export function buildBlocks(res = {}, total = 0) {
  const items = res.items || [];
  const groups = groupByFile(items);
  const blocks = [renderHeader(total || items.length, groups.length)];
  let pending = 0;
  for (const g of groups) {
    if (!g.hits.length) {
      const tag = fileTag(g.item);
      if (tag.includes('لسه بيتفكّ')) pending += 1;
      blocks.push(`${g.name}${tag}`);
      continue;
    }
    const lines = [g.name];
    const seen = new Set();
    for (const h of g.hits) {
      const key = `${h.snippet}|${h.pos}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const pos = h.pos > 0 ? ` · عند الحرف ${h.pos.toLocaleString('en-US')}` : '';
      lines.push(`${h.snippet}${pos}`);
    }
    blocks.push(lines.join('\n'));
  }
  const footer = renderFooter(pending);
  return { blocks, footer, files: groups.length, pending };
}

/** نفس النص، لكن مقسوم على رسائل تحت حد تيليجرام */
export function toMessages(res, total, limit = TG_LIMIT) {
  const { blocks, footer } = buildBlocks(res, total);
  const out = [];
  let cur = blocks[0];
  for (const b of blocks.slice(1)) {
    if ((cur + '\n\n' + b).length > limit) { out.push(cur); cur = b; continue; }
    cur += '\n\n' + b;
  }
  if (footer) {
    if ((cur + '\n\n' + footer).length > limit) { out.push(cur); cur = footer; }
    else cur += '\n\n' + footer;
  }
  out.push(cur);
  return out;
}

/** نفس الشكل في ملف واحد */
export function toFileText(res, total) {
  const { blocks, footer } = buildBlocks(res, total);
  const parts = [blocks[0]];
  for (const b of blocks.slice(1)) parts.push('', b);
  if (footer) parts.push('', footer);
  return parts.join('\n');
}

/** الكيانات (دومين/إيميل/تليفون) بتتحول لنفس الشكل: ملف + موضع + سياق */
export function flattenGroups(groups = []) {
  const out = [];
  for (const g of groups) {
    for (const h of g.hits || []) {
      out.push({ uid: h.uid, title: h.title, clean_title: h.title, snippet: h.snippet, char_start: h.char_start, text_status: h.text_status || 'done' });
    }
  }
  return out;
}
