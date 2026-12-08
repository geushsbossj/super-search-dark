// ═══════════════════════════════════════════════════════════════════════
//  الباسورد بيتلمّ من اللي عندنا أصلاً: الكابشن، اسم الملف، وبعدين
//  قايمة صغيرة من الباسوردات الشايعة. مفيش أي تخمين عشوائي.
//  كل مرشّح معاه مصدره، عشان نعرف نقول مين اللي فتح الملف.
// ═══════════════════════════════════════════════════════════════════════

// الباسوردات الشايعة — قصيرة عن قصد: كل محاولة بتكلّف وقت على 7z
export const DEFAULT_PASSWORDS = [
  '1234', '12345', '123456', '123456789', '1111', '0000',
  'password', 'pass', 'admin', 'qwerty', 'abc123', 'telegram',
];

const EN_MARKERS = /(?:password|passwd|pass|pwd|pw)\s*[:=\-]?\s*([^\s,;)\]}"'|]{2,64})/gi;
const AR_MARKERS = /(?:كلمة\s*السر|كلمه\s*السر|الباسورد|باسورد|الرقم\s*السري|رمز\s*السر)\s*[:=\-]?\s*([^\s,;)\]}"'|]{2,64})/g;
const BRACKETED = /[([{]([^\s(){}[\]]{2,40})[)\]}]/g;
const TRAILING = /[\s\-_]+([^\s\-_]{3,40})$/;

const stripExt = (name) => String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '');
const clean = (v) => String(v || '').replace(/^[\s._\-]+|[\s._\-]+$/g, '');

function fromText(text, source, out) {
  const s = String(text || '');
  if (!s) return;
  for (const re of [EN_MARKERS, AR_MARKERS]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      const v = clean(m[1]);
      if (v) out.push({ value: v, source });
    }
  }
  BRACKETED.lastIndex = 0;
  let b;
  while ((b = BRACKETED.exec(s))) {
    const v = clean(b[1]);
    if (v) out.push({ value: v, source });
  }
}

/**
 * @param {{caption?:string, title?:string, extra?:string[]}} o
 * @returns {{value:string, source:'caption'|'filename'|'default'|'list'}[]}
 */
export function guessPasswords({ caption = '', title = '', extra = [] } = {}) {
  const out = [];
  fromText(caption, 'caption', out);

  const base = stripExt(title);
  fromText(base, 'filename', out);
  const t = base.match(TRAILING);
  if (t) {
    const v = clean(t[1]);
    if (v) out.push({ value: v, source: 'filename' });
  }

  for (const v of DEFAULT_PASSWORDS) out.push({ value: v, source: 'default' });
  for (const v of extra || []) if (v) out.push({ value: clean(v), source: 'list' });

  // من غير تكرار، وبسقف عشان ما نعلّقش على أرشيف واحد
  const seen = new Set();
  const uniq = [];
  for (const c of out) {
    if (!c.value) continue;
    const k = c.value.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push(c);
    if (uniq.length >= 40) break;
  }
  return uniq;
}

/** كل الصيغ اللي بنجرّبها للمرشّح: زي ما هو، وبعدين صغير وكبير */
export function variants(value) {
  const v = String(value || '');
  const out = [v];
  const lo = v.toLowerCase();
  const up = v.toUpperCase();
  if (lo !== v) out.push(lo);
  if (up !== v) out.push(up);
  return out;
}

/** بيدوّر على المرشّح اللي فتح الملف ويرجّع مصدره */
export function sourceOf(used, candidates) {
  if (!used) return null;
  const hit = candidates.find((c) => c.value === used);
  return hit ? hit.source : null;
}
