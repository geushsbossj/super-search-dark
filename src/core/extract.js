// ═══════════════════════════════════════════════════════════════════════
//  استخراج النص: القرارات والحسابات — من غير أي I/O
//
//  الحقيقة اللي لازم تتقال بصراحة:
//  الاستخراج الثقيل (PDF، Word، فيديو) ما ينفعش يشتغل جوه Worker على
//  البلان المجاني: الحد 10 مللي ثانية CPU للفة، وفك PDF لوحده بياخد
//  عشرات إلى مئات المللي ثانية. وكمان Telegram Bot API ما بيسمحش
//  بتحميل ملف أكبر من 20 ميجا. فالتصميم:
//
//    • الوركر: بيسجّل إن الملف محتاج استخراج، وبيستقبل النص جاهز،
//      وبيبني عليه فهرس البحث. مفيش أي CPU تقيل.
//    • extractor (سكربت على جهازك): بيسحب الملفات اللي محتاجة استخراج،
//      بينزّلها من تيليجرام، بيستخرج النص، ويرجّعه للوركر.
//
//  الملف ده بيحدد: أي ملف ينفع يتستخرج، وأي ملف يتخطى وليه،
//  وإزاي النص المستخرج يتحول لنص بحث.
// ═══════════════════════════════════════════════════════════════════════

import { normalizeForSearch } from './normalize.js';
import { splitChunks, extractEntities, extractNumbers } from './entities.js';

// حد تيليجرام نفسه لتحميل أي ملف عن طريق البوت
export const MAX_DOWNLOAD_BYTES = Infinity; // مفيش سقف حجم: الملفات الكبيرة بتتنزّل على الديسك وتتفكّ من هناك

// الأنواع اللي الـ extractor بيعرف يطلع منها نص
export const EXTRACTABLE_EXT = [
  'pdf', 'txt', 'md', 'csv', 'srt', 'vtt', 'json', 'rtf',
  'doc', 'docx', 'odt', 'epub', 'pptx', 'xlsx', 'html', 'htm',
  'mp4', 'mkv', 'mov', 'webm', 'avi', // بترجمة مدمجة بس
  // الأرشيفات: كانت بتتحسب "نوع مش مدعوم" وده كان بيسيب معظم القناة بره البحث
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'tgz', 'tsv', 'log', 'xml', 'conf', 'ini', 'eml', 'sql',
];

export const DEFAULT_MAX_CHARS = 1200;

/**
 * الملف ده محتاج استخراج ولا لأ؟
 * @returns {{status: 'queued'|'skipped', reason?: string}}
 */
export function planExtraction(item, maxBytes = MAX_DOWNLOAD_BYTES) {
  const ext = String(item.ext || '').toLowerCase();
  const mime = String(item.mime_type || '').toLowerCase();
  const size = Number(item.size || 0);

  const isPart = /^\d{3}$/.test(ext); // أجزاء الأرشيف: .001 .011 .019 ...
  const looksTexty =
    isPart ||
    EXTRACTABLE_EXT.includes(ext) ||
    mime.startsWith('text/') ||
    mime.includes('pdf') ||
    mime.includes('word') ||
    mime.includes('epub') ||
    mime.includes('sheet') ||
    mime.includes('presentation');

  if (!looksTexty) {
    return { status: 'skipped', reason: `نوع مش مدعوم (${ext || mime || 'غير معروف'})` };
  }
  if (size > maxBytes) {
    const mb = Math.round(maxBytes / 1048576);
    return {
      status: 'skipped',
      reason: mb <= 20
        ? 'أكبر من 20 ميجا — تيليجرام ما بيسمحش بتحميله عن طريق البوت'
        : `أكبر من الحد المسموح (${mb} ميجا)`,
    };
  }
  if (size <= 0) {
    return { status: 'skipped', reason: 'الحجم مش معروف' };
  }
  return { status: 'queued' };
}


/**
 * عدد سطور النص الأصلي بالظبط — من غير أي تقدير.
 * بنعدّ \n في النص الخام قبل أي تنضيف، و\r\n بيتحسب سطر واحد.
 * ملف فاضي = 0 سطر، ونص من غير \n = سطر واحد.
 */
export function countLines(raw) {
  const s = String(raw || '');
  if (!s) return 0;
  let n = 1;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n += 1;
  return n;
}

/**
 * بيحوّل النص اللي رجع من الـ extractor لحقول الداتابيز.
 * النص بيتقصّر (السقف مهم لمساحة D1 المجانية) وبيتحول لنص بحث مطبع.
 */
export function applyExtractedText(item, rawText, maxChars = DEFAULT_MAX_CHARS, { namesOnly = false } = {}) {
  // سطور الملف بتتحفظ زي ما هي: بنوحّد \r\n وبنضغط المسافات بس، مش بنمسح الأسطر.
  // (المسح القديم كان بيحوّل الملف كله لسطر واحد، وضاع معاه عدّ السطور)
  const clean = String(rawText || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (clean.length < 20) {
    return { status: 'skipped', error: 'مفيش نص مفهوم جوه الملف', text_excerpt: '', text_chars: 0, lines: countLines(rawText) };
  }

  // ⚠️ مرحلة الأسماء (قايمة اللي جوّه الأرشيف) مش محتوى. كانت بتتخزّن كنص
  // وكمقاطع، فالكوربس اتبنى على قوايم أسماء: اتقاس ٢٠ ديسمبر إن العربي في
  // الفهرس كله ٠.١٪ (الوسيط ٠.٠٣٪) — أسماء لاتينية وأرقام بدل المحاضرات.
  // القايمة بتفضل في result (تشخيص)، والملف بيفضل معروف باسمه في السجل،
  // بس النص والفهرس ما بيشوفوهاش.
  if (namesOnly) {
    return {
      status: 'listed',
      text_excerpt: '',
      text_chars: clean.length,
      lines: countLines(rawText),
      search_text: normalizeForSearch([item.clean_title || item.title || '', item.ext || ''].join(' ')),
      chunks: [],
      entities: [],
      names_only: true,
    };
  }

  const excerpt = clean.slice(0, maxChars);

  // نص البحث بتاع الملف نفسه (الاسم + التاجات + التصنيف).
  // محتوى الملف بيتفهرس في جدول المقاطع، عشان نعرف مكان كل كلمة.
  const search_text = normalizeForSearch(
    [item.clean_title || item.title || '', item.tags || '', item.category || '', item.ext || ''].join(' '),
  );

  return {
    status: 'done',
    text_excerpt: excerpt,
    text_chars: clean.length,
    lines: countLines(rawText),
    search_text,
    chunks: splitChunks(excerpt),
    entities: [...extractEntities(excerpt), ...extractNumbers(excerpt)],
  };
}
