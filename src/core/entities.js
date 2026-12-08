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
  ip: 'IP',
  cookie: 'كوكيز',
};

export const CHUNK_SIZE = 400;
export const MAX_CHUNKS = 3;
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
export function splitChunks(text, size = CHUNK_SIZE, maxChunks = MAX_CHUNKS) {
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
  if (kind !== 'credential') return value;
  const m = /[:=]\s*(\S+)/.exec(value);
  const secret = m ? m[1] : value;
  const head = secret.slice(0, 2);
  return `${value.split(/[:=]/)[0].trim()}: ${head}${'•'.repeat(Math.max(3, Math.min(8, secret.length - 2)))}`;
}
