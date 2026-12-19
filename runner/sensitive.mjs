// فلتر الخصوصية لمسار الحساب (MTProto): إيه اللي يتفهرس وإيه اللي يتخطى.
//
// القاعدة اللي المالك حددها: ملفاته الشخصية ما تتفتحش ولا تتفهرس ولا تظهر في
// البحث، وأي حاجة مش متأكدين منها بتتخطى. الفلتر بيشتغل على الميتاداتا الأول
// (اسم، كابشن، نوع، مصدر)، وبعدين على أول بلوك من النص قبل التخزين.
//
// كل قرار بيرجّع تصنيف (مش اسم ملف). التقرير للمالك أعداد بس: «٩ ملفات
// اتخطّت: ٣ هوية/عقود، ٤ صور، ٢ بنك/طبي» — من غير أي اسم.
import { normalizeForSearch } from '../src/core/normalize.js';

/** أنواع المصادر المسموحة: القناة والجروبات اللي البوت بيفهرسها أصلاً. */
export const COURSE_CHAT_KINDS = new Set(['channel', 'course_group', 'supergroup_course']);

// كلمات بتقول «ده ملف شخصي» بالعربي والإنجليزي. المطابقة على النص المطبَّع.
const DOC_KEYWORDS = [
  // هوية
  'بطاقه', 'بطاقة', 'رقم قومي', 'جواز', 'باسبور', 'passport', 'رخصه', 'رخصة', 'license', 'licence',
  'فيزا', 'visa', 'اقامه', 'إقامة', 'شهاده ميلاد', 'شهادة ميلاد', 'birth certificate',
  // فلوس
  'كشف حساب', 'bank statement', 'iban', 'فاتوره', 'فاتورة', 'invoice', 'ايصال', 'إيصال', 'receipt',
  'مرتب', 'payslip', 'راتب', 'ضريبه', 'ضريبة', 'tax', 'محفظه', 'wallet', 'تحويل', 'transfer',
  // طبي
  'تحاليل', 'تحليل', 'روشته', 'روشتة', 'prescription', 'تقرير طبي', 'medical', 'اشعه', 'أشعة', 'x-ray',
  'مستشفى', 'hospital', 'تامين', 'تأمين', 'insurance', 'مريض', 'patient',
  // قانوني/رسمي
  'عقد', 'contract', 'lease', 'ايجار', 'إيجار', 'محضر', 'قضيه', 'قضية', 'court', 'توكيل', 'power of attorney',
  'سيره ذاتيه', 'سيرة ذاتية', 'cv', 'resume', 'شهاده تخرج', 'شهادة تخرج', 'certificate', 'درجات', 'transcript',
  // شخصي عام
  'شخصي', 'خاص', 'private', 'personal', 'عائلي', 'family', 'صوره شخصيه', 'صورة شخصية', 'selfie',
];

// أنواع ممنوعة افتراضيًا: صور وفيديو. الاستثناء الوحيد: غلاف درس في قناة كورس.
const MEDIA_MIME = /^(image|video)\//i;
const COURSE_COVER_HINT = /(غلاف|cover|thumbnail|بوستر|poster|درس|lesson)/i;

// أنماط معرّفات شخصية في النص: رقم قومي ١٤ رقم، موبايل مصري، IBAN، كارت.
const ID_PATTERNS = [
  { kind: 'national_id', re: /(?<!\d)\d{14}(?!\d)/ },
  { kind: 'phone', re: /(?<!\d)(?:\+?20|0)?1[0125]\d{8}(?!\d)/ },
  { kind: 'iban', re: /\bEG\d{2}[A-Z0-9]{20,}\b/i },
  { kind: 'card', re: /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/ },
];

const norm = (s) => normalizeForSearch(String(s || '')).replace(/\s+/g, ' ').trim();

/**
 * تصنيف ملف من الميتاداتا قبل أي تنزيل.
 * @returns {{allow:boolean,category:string,why:string}}
 */
export function classifyFile({ name = '', caption = '', mime = '', chatKind = '', isCourseCover = false } = {}) {
  const hay = `${norm(name)} ${norm(caption)}`;

  // ١) المصدر أولاً: أي حاجة مش من قناة/جروب كورس تتخطى من غير فحص.
  if (!COURSE_CHAT_KINDS.has(String(chatKind))) {
    return { allow: false, category: 'unknown_source', why: 'مش من مصدر كورس' };
  }

  // ٢) الصور والفيديو: ممنوعة افتراضيًا، إلا غلاف درس في قناة كورس.
  if (MEDIA_MIME.test(String(mime))) {
    if (chatKind === 'channel' && isCourseCover && COURSE_COVER_HINT.test(`${name} ${caption}`)) {
      return { allow: true, category: 'course_cover', why: 'غلاف درس في القناة' };
    }
    return { allow: false, category: MEDIA_MIME.test(mime) && /^image/i.test(mime) ? 'photo' : 'video', why: 'صور/فيديو ممنوعة افتراضيًا' };
  }

  // ٣) كلمات المستندات الشخصية في الاسم أو الكابشن.
  for (const k of DOC_KEYWORDS) {
    if (hay.includes(norm(k))) return { allow: false, category: categoryOf(k), why: `كلمة: ${k}` };
  }

  // ٤) معرّفات في الاسم/الكابشن (رقم قومي، موبايل…)
  const idHit = sniffIdentifiers(`${name} ${caption}`);
  if (idHit) return { allow: false, category: 'identifier', why: idHit };

  return { allow: true, category: 'course_material', why: '' };
}

function categoryOf(keyword) {
  const k = norm(keyword);
  if (/بطاق|جواز|باسبور|passport|رخص|license|licence|فيزا|visa|اقام|إقام|ميلاد|birth/.test(k)) return 'identity';
  if (/حساب|statement|iban|فاتور|invoice|ايصال|إيصال|receipt|مرتب|payslip|راتب|ضريب|tax|محفظ|wallet|تحويل|transfer/.test(k)) return 'financial';
  if (/تحاليل|تحليل|روشت|prescription|طبي|medical|اشع|أشع|x-ray|مستشف|hospital|تامين|تأمين|insurance|مريض|patient/.test(k)) return 'medical';
  if (/عقد|contract|lease|ايجار|إيجار|محضر|قضي|قضية|court|توكيل|power of attorney/.test(k)) return 'legal';
  return 'personal';
}

/** بيدوّر على معرّفات شخصية في نص. بيرجّع نوع المعرّف أو null. */
export function sniffIdentifiers(text) {
  const s = String(text || '');
  if (!s) return null;
  for (const p of ID_PATTERNS) if (p.re.test(s)) return p.kind;
  return null;
}

/**
 * فحص أول بلوك من النص قبل التخزين. النص الكبير بيتقص لأول ٦٤ كيلو.
 * @returns {{allow:boolean,category:string,why:string}}
 */
export function sniffText(text) {
  const head = String(text || '').slice(0, 64 * 1024);
  const hit = sniffIdentifiers(head);
  if (hit) return { allow: false, category: 'identifier', why: hit };
  return { allow: true, category: 'text', why: '' };
}

/** تجميع أعداد للتقرير — من غير أي اسم ملف ولا اسم شات. */
export function createReport() {
  const counts = new Map();
  const bump = (c) => counts.set(c, (counts.get(c) || 0) + 1);
  return {
    skip(category) { bump(category); },
    pass() { /* المسموح مش محتاج عدّاد في التقرير */ },
    text() {
      const total = [...counts.values()].reduce((a, b) => a + b, 0);
      if (!total) return 'الفلتر ما لقاش أي حاجة تتخطى.';
      const labels = {
        identity: 'هوية/وثائق', financial: 'بنكي/فواتير', medical: 'طبي', legal: 'عقود/قانوني',
        personal: 'شخصي', photo: 'صور', video: 'فيديو', identifier: 'أرقام شخصية', unknown_source: 'مصدر مش كورس',
      };
      const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n} ${labels[c] || c}`);
      return `${total} ملف اتخطّى: ${parts.join(' · ')}`;
    },
    counts: () => Object.fromEntries(counts),
  };
}
