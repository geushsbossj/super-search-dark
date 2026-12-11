// بصمة الكلمات لكل قطعة من الفهرس.
//
// المشكلة: الفهرس بقى ٩٦ جيجا، وكل تشغيل بينزّله كله عشان يقدر يبحث. مش
// محتاجينه كله: محتاجين بس القطع اللي فيها كلمات البحث. البصمة بتقول لنا
// "القطعة دي ممكن يكون فيها الكلمة" من غير ما ننزّلها.
//
// الشكل: فلتر بلوم بسيط (٣ هاشات على نفس البتات). مش بيغلط في النفي: لو
// قال "مش موجودة" فهي مش موجودة، ولو قال "ممكن" فممكن تكون غلطة بنسبة
// صغيرة — ودي بتكلّفنا تنزيل قطعة زيادة، مش نتيجة غلط.
//
// الحجم: ٣٢ كيلوبايت للقطعة ≈ ٦٠ ألف كلمة مختلفة بنسبة غلط ٥٪. ١٦٠٠ قطعة
// = ٤٨ ميجا، تتقرا في ثانية، بدل ٩٦ جيجا.

// ٢٨٨ كيلوبايت للقطعة = حوالي ٧٠٠ ميجا للفهرس كله. البصمة بقت شبكة خشنة
// للكلمات النادرة بس (فهرس الكلمات هو اللي بيرد على الشائع)، فنسبة غلط
// أعلى هنا معناها كام قطعة زيادة تتنزّل، مش نتيجة غلط.
export const FP_BYTES = Number(process.env.CORPUS_FP_BYTES || 288 * 1024);

// البصمة اللي كل بتها اتظبطت بقت تقول "موجودة" لأي كلمة — يعني ملوش لازمة.
// القطعة الواحدة فيها حوالي مليون كلمة مختلفة، و٣٢ كيلوبايت = ٢٦٢ ألف بت،
// فبتتملي من أول قطعة. بنرفض نخزّن بصمة زي دي بدل ما نخزّن حاجة مضللة.
export function saturated(filter, threshold = 0.9) {
  let bits = 0;
  for (const b of filter) bits += POPCOUNT[b];
  return bits / (filter.length * 8) >= threshold;
}
const HASHES = 3;

// هاش ٣٢ بت بتلات بذور مختلفة — كفاية للفلتر، ومش محتاج كريبتو.
function hash32(str, seed) {
  let h = 0x811c9dc5 ^ seed;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return h >>> 0;
}

const POPCOUNT = new Uint8Array(256);
for (let i = 0; i < 256; i += 1) POPCOUNT[i] = (i & 1) + POPCOUNT[i >> 1];

export function createFilter(bytes = FP_BYTES) {
  return new Uint8Array(bytes);
}

/** بيحسب مواضع البتات لكلمة — نفس المواضع في البناء والبحث. */
export function positionsFor(token, bytes = FP_BYTES) {
  const bits = bytes * 8;
  const out = [];
  for (let i = 0; i < HASHES; i += 1) out.push(hash32(String(token), i * 0x9e3779b1) % bits);
  return out;
}

export function addToken(filter, token) {
  for (const p of positionsFor(token, filter.length)) filter[p >> 3] |= 1 << (p & 7);
  return filter;
}

// الكلمات اللي تستاهل تدخل البصمة: كلام حقيقي أو أرقام قصيرة. الهاشات
// والمعرّفات والتوكنات الطويلة مش بتتكتب في بحث، وهي اللي كانت بتملّي
// البصمة: في قطعة واحدة ٧٦٥ ألف توكن مختلف، منهم ٧٩ ألف كلمة حقيقية بس.
const WORD_RE = /^\p{L}{3,40}$/u;
const NUM_RE = /^\p{N}{1,6}$/u;
const MIXED_RE = /^(?=.*\p{L})(?=.*\p{N})[\p{L}\p{N}]{2,12}$/u;

const HEXLIKE_RE = /^[0-9a-f]{16,}$/i;

export function indexable(token) {
  const t = String(token || '');
  if (!t) return false;
  if (HEXLIKE_RE.test(t)) return false;
  if (WORD_RE.test(t)) return true;
  if (NUM_RE.test(t)) return true;
  return MIXED_RE.test(t);
}

/** بتضيف كلمات سطر من غير تقسيم لمصفوفة كبيرة. */
export function addText(filter, text) {
  const s = String(text || '');
  let start = -1;
  for (let i = 0; i <= s.length; i += 1) {
    const c = i < s.length ? s.charCodeAt(i) : 32;
    const sep = c <= 32 || c === 0x60c || c === 0x61b || c === 0x61f || (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126);
    if (sep) {
      if (start >= 0) {
        const tok = s.slice(start, i);
        if (indexable(tok)) addToken(filter, tok);
        start = -1;
      }
    } else if (start < 0) start = i;
  }
  return filter;
}

/** ممكن تكون الكلمة جوه القطعة؟ (نفي مؤكد، إثبات مش مؤكد) */
export function mayContain(filter, token) {
  for (const p of positionsFor(token, filter.length)) {
    if ((filter[p >> 3] & (1 << (p & 7))) === 0) return false;
  }
  return true;
}

/** القطعة ممكن تحتوي كل كلمات البحث؟ (البحث AND زي ما البوت بيعمل) */
export function mayContainAll(filter, tokens = []) {
  if (!tokens.length) return true;
  return tokens.every((t) => mayContain(filter, t));
}

export function toBase64(filter) {
  return Buffer.from(filter).toString('base64');
}

export function fromBase64(b64, bytes = FP_BYTES) {
  const raw = Buffer.from(String(b64 || ''), 'base64');
  if (!raw.length) return createFilter(bytes);
  if (raw.length === bytes) return new Uint8Array(raw);
  // مقاس مختلف (إعداد اتغيّر): بنعمل واحدة جديدة بدل ما نقرا بايتات غلط.
  return createFilter(bytes);
}
