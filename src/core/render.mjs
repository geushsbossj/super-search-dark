// ═══════════════════════════════════════════════════════════════════════
//  عقد الشكل: بلوك لكل مطابقة، ومفيش حاجة تانية.
//    سطر 1: اسم الملف لوحده
//    سطر 2: السطر الكامل اللي فيه الكلمة، زي ما هو في الملف، من غير أي قص
//    سطر فاضي
//  عنوان مرة واحدة فوق، وملاحظة الاستخراج مرة واحدة في الآخر لو صحّت.
//  نفس البلوكات بنفس الترتيب في ملف .txt.
// ═══════════════════════════════════════════════════════════════════════

export const TG_LIMIT = 3900;

/**
 * سطر فيه كذا بيانات دخول ورا بعضه؟ بنقسّمه على بدايات الإدخالات.
 * بداية الإدخال: (http(s):// اختياري) + هوست زي label.label + مسار اختياري + ":" وراه.
 * وشرط إنها تيجي بعد مسافة أو أول السطر — عشان ميل.com جوه إيميل ميتقسمش.
 * كل إدخال بيتاخد زي ما هو بالحرف.
 */
export function splitEntries(line) {
  const s = String(line || '');
  if (!s) return [];
  const re = /(?:^|\s)((?:https?:\/\/)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s:]*)*:)/g;
  const starts = [];
  let m;
  while ((m = re.exec(s))) starts.push(m.index + m[0].indexOf(m[1]));
  if (starts.length < 2) return [s];
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i];
    const to = i + 1 < starts.length ? starts[i + 1] : s.length;
    out.push(s.slice(from, to).replace(/\s+$/, ''));
  }
  return out.filter(Boolean);
}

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
    // السطر اللي فيه كذا إدخال ورا بعضه بيتفتح إدخال في كل سطر
    for (const entry of splitEntries(line)) byFile.get(name).push(entry);
  }
  const blocks = order.map((name) => `${name}\n${byFile.get(name).join('\n')}`);
  // العنوان بيعِدّ البلوكات اللي بتتعرض فعلاً
  return { header: `لقيت ${blocks.length} مطابقة`, blocks, pending };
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
