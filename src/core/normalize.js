// تطبيع النص العربي: ده اللي بيخلي البحث يلاقي الكلمة مهما كتبتها.
// "الكتاب" = "كتاب" = "كِتَاب" = "كتاب" ، و"٢٠٢٤" = "2024".

const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const TATWEEL = /\u0640/g;

// بيشيل التشكيل والتطويل بس (للعرض)
export function stripTashkeel(text) {
  return String(text || '').replace(TASHKEEL, '').replace(TATWEEL, '');
}

// تطبيع كامل: تشكيل + همزات + تاء مربوطة + ياء + أرقام عربية
export function normalizeAr(text) {
  return stripTashkeel(text)
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627') // أ إ آ ٱ → ا
    .replace(/\u0649/g, '\u064A') // ى → ي
    .replace(/\u0629/g, '\u0647') // ة → ه
    .replace(/\u0624/g, '\u0648') // ؤ → و
    .replace(/\u0626/g, '\u064A') // ئ → ي
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

// "ال" في أول الكلمة بتتشال من الطرفين (الملف والبحث)، عشان "الكتاب" تلاقي "كتاب"
function stripAl(token) {
  if (token.length > 4 && token.startsWith('\u0627\u0644')) return token.slice(2);
  return token;
}

// كلمات البحث: مطبعّة، من غير "ال"، ومكرّرة مرة واحدة
export function searchTokens(text) {
  const out = [];
  for (const raw of normalizeAr(text).split(' ')) {
    if (!raw) continue;
    const t = stripAl(raw);
    if (t.length < 1) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

export function normalizeForSearch(text) {
  return searchTokens(text).join(' ');
}

// كويري FTS آمن: كل كلمة + * (بحث بالبداية) وكلهم AND
export function ftsQuery(text) {
  const tokens = searchTokens(text).slice(0, 8);
  if (!tokens.length) return '';
  return tokens.map((t) => `${t}*`).join(' AND ');
}
