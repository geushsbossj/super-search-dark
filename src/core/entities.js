// ═══════════════════════════════════════════════════════════════════════
//  الكيانات والمواضع: بندوّر جوه نص الملف على الحاجات اللي بتتربط بالناس
//  والأرقام: لينكات، إيميلات، أرقام تليفونات، يوزرنيمات، مبالغ،
//  وكلام شبه كلمة سر. وبنحفظ مكان كل واحدة (char_start) عشان نقدر
//  نفتح الكلام اللي حواليها وقت البحث.
//
//  الملف ده pure — شغال على نص وبس، فبيشتغل في الوركر وفي التيرمنال.
// ═══════════════════════════════════════════════════════════════════════

import { normalizeForSearch } from './normalize.js';

export const ENTITY_KINDS_AR = {
  url: 'لينك',
  domain: 'دومين',
  email: 'إيميل',
  phone: 'رقم',
  handle: 'يوزرنيم',
  money: 'مبلغ',
  number: 'رقم',
  credential: 'بيانات دخول',
  password: 'باسورد',
  ip: 'IP',
  cookie: 'كوكيز',
};

export const CHUNK_SIZE = 400;
// ⚠️ كان ٣ مقاطع = ١٢٠٠ حرف لكل ملف بس، فأي كلمة بعد الحرف ١٢٠٠ ما كانتش
// موجودة في فهرس الداتابيز خالص، والبحث ما كانش بيلاقيها. بقى ٢٠ مقطع = ٨٠٠٠
// حرف (السقف الكلي للنص المفهرس بيتحكم فيه من التخزين: CHUNK_TOTAL_CHARS).
export const MAX_CHUNKS = 3;
export const chunkMaxCount = () => Math.max(1, Math.min(60, Number(process.env.CHUNK_MAX_COUNT || 20) || 20));
export const MAX_ENTITIES = 12;

const PATTERNS = [
  { kind: 'email', re: /[\w.+-]+@[\w-]+\.[\w.-]{2,}/g },
  { kind: 'url', re: /https?:\/\/[^\s<>"'()\]]{3,}/g },
  {
    kind: 'domain',
    re: /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|me|co|dev|app|info|xyz|online|store|shop|tv|ly|eg|sa|ae|uk|de|tr|pro)\b/gi,
  },
  { kind: 'handle', re: /@[A-Za-z][A-Za-z0-9_]{2,31}/g },
  // IPv4 و IPv6: بنتحقق من الأوكتيتات، مش أي رقم بنقط
  {
    kind: 'ip',
    re: /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b|\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b/gi,
  },
  // كوكيز: أكتر من زوج name=value متسلسلين، أو زوج واحد باسم معروف
  {
    kind: 'cookie',
    re: /(?:^|[;\s])[A-Za-z0-9_.-]{1,40}=[^\s;]{1,300}(?:\s*;\s*[A-Za-z0-9_.-]{1,40}=[^\s;]{1,300})+|(?:^|[;\s])(?:session|sessionid|sess|sid|token|auth|access_token|refresh_token|jwt|csrf|csrftoken|x-xsrf-token)=[^\s;]{4,300}/gi,
  },
  { kind: 'phone', re: /(?:\+|00)?\d(?:[\s-]?\d){7,14}/g },
  {
    kind: 'credential',
    re: /(?:password|passwd|pass|pwd|باسورد|كلمه السر|كلمة السر|كلمة المرور)\s*[:=]\s*\S{2,64}/gi,
  },
  {
    kind: 'money',
    re: /\d[\d.,]*\s*(?:جنيه|ج\.م|ريال|درهم|دولار|يورو|EGP|USD|SAR|AED|EUR|\$|€|£)/gi,
  },
];

/**
 * تقسيم النص لمقاطع صغيرة. كل مقطع بيتفهرس لوحده، فالبحث بيرجّع
 * المكان اللي الكلمة فيه (char_start) مش الملف كله.
 */
export function splitChunks(text, size = CHUNK_SIZE, maxChunks = chunkMaxCount()) {
  const s = String(text || '');
  const out = [];
  for (let i = 0; i < s.length && out.length < maxChunks; i += size) {
    const piece = s.slice(i, i + size);
    if (!piece.trim()) continue;
    out.push({
      ord: out.length,
      char_start: i,
      text: piece,
      search_text: normalizeForSearch(piece),
    });
  }
  return out;
}

export function contextAround(text, start, length, radius = 60) {
  const s = String(text || '');
  const from = Math.max(0, start - radius);
  const to = Math.min(s.length, start + length + radius);
  const cut = s.slice(from, to).replace(/\s+/g, ' ').trim();
  return `${from > 0 ? '…' : ''}${cut}${to < s.length ? '…' : ''}`;
}

// ── باسوردات قوايم التسريب ──
// القوائم بتكتب user:pass أو user;pass أو user|pass أو user\tpass.
// بنلقط الزوج كله + الباسورد لوحده، فالبحث بيلاقي بأي جزء منهم،
// تام أو بالبداية (البحث في الكيانات بيدعم الاتنين).
const PASSWORD_SEPARATORS = ':;|\t';
const NOT_A_USER = new Set([
  'http', 'https', 'ftp', 'ftps', 'file', 'mailto', 'ssh', 'telnet',
  'password', 'passwd', 'pass', 'pwd', 'user', 'username', 'login',
  'باسورد', 'كلمه', 'كلمة',
]);

function looksLikeIpv6(text, at) {
  return text[at] === ':';
}

/**
 * بيطلع أزواج user:pass من نص. بيرجّع {pair, user, pass, index}.
 * الفلترة ضد الضجة: سكيمات اللينكات، IPv6، بورتات وأوقات رقمية قصيرة،
 * وكلمات زي password= اللي بيتولّاها كيان "بيانات دخول".
 */
export function extractPasswordPairs(text, max = 6) {
  const s = String(text || '');
  const out = [];
  const re = /([^\s:;|,]{2,80})([:;|\t])([^\s:;|,]{3,80})/g;
  for (const m of s.matchAll(re)) {
    if (out.length >= max) break;
    const user = m[1];
    const sep = m[2];
    const pass = m[3];
    const at = m.index ?? 0;
    if (NOT_A_USER.has(user.toLowerCase())) continue;
    if (pass.startsWith('//') || s.startsWith('//', at + m[0].length)) continue; // https://
    if (/^\d+$/.test(user) && /^[0-9a-f]{1,4}$/i.test(pass) && looksLikeIpv6(s, at + m[0].length)) continue;
    if (/^\d+$/.test(pass) && pass.length < 5) continue; // بورت أو وقت
    if (pass.length < 3) continue;
    out.push({ pair: `${user}${sep}${pass}`, user, pass, sep, index: at });
  }
  return out;
}

/**
 * استخراج الكيانات من نص. بيرجّع أول MAX_ENTITIES كيان،
 * وبيشيل التكرار (نفس القيمة مرة واحدة في الملف).
 */
export function extractEntities(text, max = MAX_ENTITIES) {
  const s = String(text || '');
  const found = [];
  const seen = new Set();

  for (const { kind, re } of PATTERNS) {
    re.lastIndex = 0;
    for (const m of s.matchAll(re)) {
      if (found.length >= max) break;
      const raw = m[0].trim();
      if (!raw) continue;

      // فلترة بسيطة ضد الضجة
      if (kind === 'phone') {
        const digits = raw.replace(/\D/g, '');
        if (digits.length < 8 || digits.length > 16) continue;
      }
      if (kind === 'domain' && raw.includes('@')) continue;

      const norm = normalizeForSearch(raw);
      if (!norm) continue;

      const key = `${kind}:${norm}`;
      if (seen.has(key)) continue;
      seen.add(key);

      found.push({
        kind,
        value: raw.slice(0, 120),
        norm,
        char_start: m.index ?? 0,
        context: contextAround(s, m.index ?? 0, raw.length),
      });
    }
  }

  // الباسوردات: الزوج كامل + الباسورد لوحده، عشان البحث يلاقي بأي جزء
  for (const p of extractPasswordPairs(s)) {
    if (found.length >= max) break;
    const entries = [
      { kind: 'password', value: p.pair, norm: normalizeForSearch(p.pair.replace(/[;|\t]/g, ':')) },
      { kind: 'password', value: p.pass, norm: normalizeForSearch(p.pass) },
    ];
    for (const e of entries) {
      if (found.length >= max) break;
      if (!e.norm) continue;
      const key = `${e.kind}:${e.norm}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        kind: e.kind,
        value: e.value.slice(0, 120),
        norm: e.norm,
        char_start: p.index,
        context: contextAround(s, p.index, p.pair.length),
      });
    }
  }

  return found.slice(0, max);
}

// الأرقام اللي مش جوه رقم تليفون أو مبلغ (أرقام طلبات، أكواد)
export function extractNumbers(text, max = 6) {
  const s = String(text || '');
  const out = [];
  const seen = new Set();
  for (const m of s.matchAll(/\b\d{4,}\b/g)) {
    const v = m[0];
    if (seen.has(v)) continue;
    seen.add(v);
    out.push({
      kind: 'number',
      value: v,
      norm: v,
      char_start: m.index ?? 0,
      context: contextAround(s, m.index ?? 0, v.length),
    });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * بنداري الباسورد جوه المقتطف كمان، مش في العنوان بس.
 * البحث بيرجّع الملف والمكان، والباسورد نفسه ما بيتطبعش في الشات.
 */
export function maskContext(kind, context, value) {
  const text = String(context || '');
  if (kind !== 'password') return text;
  const m = /^[^:;|\t]{1,80}[:;|\t](.+)$/.exec(String(value || ''));
  const secret = m ? m[1] : String(value || '');
  if (secret.length < 3) return text;
  return text.split(secret).join('•'.repeat(Math.min(8, secret.length)));
}

// بيداري قيمة كلمة السر قبل ما تظهر في الشات
export function maskValue(kind, value) {
  // الكوكيز سر: بنعرض الاسم بس والباقي متخفي
  if (kind === 'cookie') {
    return String(value)
      .split(';')
      .map((pair) => {
        const name = pair.split('=')[0].trim();
        return name ? `${name}=•••` : '';
      })
      .filter(Boolean)
      .join('; ');
  }
  if (kind === 'password') {
    const m = /^([^:;|\t]{1,80})[:;|\t](.+)$/.exec(String(value));
    if (!m) return `••••${'•'.repeat(Math.max(3, Math.min(6, String(value).length - 4)))}`;
    return `${m[1]}: ${'•'.repeat(Math.max(3, Math.min(8, m[2].length)))}`;
  }
  if (kind !== 'credential') return value;
  const m = /[:=]\s*(\S+)/.exec(value);
  const secret = m ? m[1] : value;
  const head = secret.slice(0, 2);
  return `${value.split(/[:=]/)[0].trim()}: ${head}${'•'.repeat(Math.max(3, Math.min(8, secret.length - 2)))}`;
}
