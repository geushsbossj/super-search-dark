// ═══════════════════════════════════════════════════════════════════════
//  عقد الشكل: بلوك لكل مطابقة، ومفيش حاجة تانية.
//    سطر 1: اسم الملف لوحده
//    سطر 2: السطر الكامل اللي فيه الكلمة، زي ما هو في الملف، من غير أي قص
//    سطر فاضي
//  عنوان مرة واحدة فوق، وملاحظة الاستخراج مرة واحدة في الآخر لو صحّت.
//  نفس البلوكات بنفس الترتيب في ملف .txt.
// ═══════════════════════════════════════════════════════════════════════

export const TG_LIMIT = 3900;

const nameOf = (it) => String(it.title || it.clean_title || it.uid || '').trim();
const lineOf = (it) => String(it.line || it.snippet || '').trim();

/** بيدمج السطور المكررة واللي واحدة بادئة للتانية، ويرجّع بلوكات جاهزة */
export function buildBlocks(res = {}, total = 0) {
  const items = res.items || [];
  const lines = [];      // السطور الفريدة بالترتيب
  const fileOf = new Map(); // السطر → اسم الملف
  let pending = 0;
  const pendingFiles = new Set();

  for (const it of items) {
    const name = nameOf(it);
    const line = lineOf(it);
    if (!line) {
      if (it.text_status && it.text_status !== 'done' && !pendingFiles.has(name)) {
        pendingFiles.add(name);
        pending += 1;
      }
      continue;
    }
    // مكرر بالظبط، أو واحد بادئة للتاني؟
    const idx = lines.findIndex((l) => l === line || l.startsWith(line) || line.startsWith(l));
    if (idx !== -1) {
      if (line.length > lines[idx].length) { lines[idx] = line; fileOf.set(line, name); }
      continue;
    }
    lines.push(line);
    fileOf.set(line, name);
  }

  // بلوك لكل ملف، والسطور اللي جواه بترتيب ظهورها
  const order = [];
  const byFile = new Map();
  for (const line of lines) {
    const name = fileOf.get(line);
    if (!byFile.has(name)) { byFile.set(name, []); order.push(name); }
    byFile.get(name).push(line);
  }
  const blocks = order.map((name) => `${name}\n${byFile.get(name).join('\n')}`);
  // العدد اللي بيتكتب فوق = عدد المطابقات اللي بتتعرض فعلاً بعد الدمج، مش عدد خام
  return { header: `لقيت ${lines.length} مطابقة`, blocks, pending };
}

export function renderFooter(pending) {
  const n = Number(pending) || 0;
  if (!n) return '';
  return n === 1 ? '(ملف واحد لسه بيتفكّ — دوّر تاني بعد شوية)' : `(${n} ملفات لسه بيتفكّوا — دوّر تاني بعد شوية)`;
}

/** بيقسّم عند سطر فاضي بس. السطر الطويل بيتقسم على رسايل ورا بعضه، مفيش قص. */
export function toMessages(res, total, limit = TG_LIMIT) {
  const { header, blocks, pending } = buildBlocks(res, total);
  const out = [];
  let cur = header;
  const flush = () => { if (cur) { out.push(cur); cur = ''; } };
  for (const b of blocks) {
    if (b.length > limit) {
      flush();
      for (let i = 0; i < b.length; i += limit) out.push(b.slice(i, i + limit));
      continue;
    }
    if ((cur + '\n\n' + b).length > limit) { flush(); cur = b; continue; }
    cur += '\n\n' + b;
  }
  const footer = renderFooter(pending);
  if (footer) {
    if ((cur + '\n\n' + footer).length > limit) { flush(); cur = footer; }
    else cur += '\n\n' + footer;
  }
  flush();
  return out;
}

export function toFileText(res, total) {
  const { header, blocks, pending } = buildBlocks(res, total);
  const footer = renderFooter(pending);
  return [header, '', ...blocks.flatMap((b) => [b, '']), ...(footer ? [footer] : [])].join('\n').replace(/\n+$/, '\n');
}

/** الكيانات (دومين/إيميل/تليفون) بتتحول لنفس الشكل: ملف + سطر كامل */
export function flattenGroups(groups = []) {
  const out = [];
  for (const g of groups) {
    for (const h of g.hits || []) {
      out.push({
        uid: h.uid,
        title: h.title,
        clean_title: h.title,
        snippet: h.snippet,
        line: h.line || h.snippet,
        char_start: h.char_start,
        text_status: h.text_status || 'done',
      });
    }
  }
  return out;
}
