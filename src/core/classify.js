// تصنيف الملف من غير ما ننزّله: بنشتغل على الاسم والكابشن والنوع والحجم.
// الدالة دي pure (مفيش شبكة ولا داتابيز) عشان تكون سريعة وقابلة للاختبار.

import { normalizeAr, searchTokens, stripTashkeel } from './normalize.js';

export const CATEGORY_AR = {
  book: 'كتاب',
  pdf: 'PDF',
  course: 'كورس',
  video: 'فيديو',
  audio: 'صوت',
  archive: 'أرشيف',
  image: 'صورة',
  document: 'مستند',
  other: 'غير معروف',
};

const ARCHIVE_EXT = ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso'];
const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'ogg', 'opus', 'flac', 'aac', 'wma'];
const VIDEO_EXT = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'm4v', 'mpg', 'mpeg', 'ts'];
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'svg'];
const DOC_EXT = ['doc', 'docx', 'txt', 'rtf', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'csv', 'epub', 'mobi'];

// كلمات بتقول إن ده كورس/محاضرة/درس
const COURSE_WORDS = [
  'كورس', 'كورسات', 'دوره', 'دورات', 'محاضره', 'محاضرات', 'درس', 'دروس', 'ورشه',
  'تدريب', 'مستوى', 'وحده', 'فصل', 'شرح', 'تطبيق', 'امتحان', 'مراجعه',
  'course', 'courses', 'lesson', 'lecture', 'unit', 'chapter', 'workshop', 'training',
  'tutorial', 'class', 'module', 'level', 'part', 'episode', 'bootcamp', 'masterclass',
];

// كلمات بتقول إن ده كتاب
const BOOK_WORDS = [
  'كتاب', 'كتب', 'روايه', 'مذكره', 'ملزمه', 'مرجع', 'موسوعه', 'قصه', 'قصص',
  'book', 'ebook', 'novel', 'notes', 'handbook', 'manual', 'guide',
];

// مواضيع: التاج اللي بيتحط على الملف لو أي كلمة من كلماته ظهرت
const TOPICS = {
  برمجة: ['برمجه', 'برمجة', 'برمجيات', 'كود', 'برنامج', 'بايثون', 'جافا', 'جافاسكريبت', 'رياكت', 'بايسك',
    'programming', 'code', 'coding', 'python', 'javascript', 'java', 'react', 'php', 'sql', 'c++', 'c#',
    'developer', 'web', 'html', 'css', 'node', 'laravel', 'flutter', 'dart', 'kotlin', 'swift'],
  تصميم: ['تصميم', 'جرافيك', 'فوتوشوب', 'اليستريتور', 'كانفا', 'فيجما', 'ديزاين',
    'design', 'designer', 'photoshop', 'illustrator', 'canva', 'figma', 'ui', 'ux', 'graphic', 'branding'],
  مونتاج: ['مونتاج', 'تحرير', 'بريمير', 'افترافكت', 'دافنشي', 'مونتير',
    'montage', 'editing', 'editor', 'premiere', 'aftereffects', 'davinci', 'capcut', 'vfx'],
  تسويق: ['تسويق', 'سيو', 'اعلانات', 'دعايه', 'ماركتنج', 'ترويج',
    'marketing', 'seo', 'ads', 'advertising', 'facebook', 'instagram', 'tiktok', 'dropshipping', 'brand'],
  محاسبة: ['محاسبه', 'محاسبة', 'اكسيل', 'ميزانيه', 'ضرايب', 'قيود',
    'accounting', 'excel', 'bookkeeping', 'finance', 'financial', 'audit'],
  شبكات: ['شبكات', 'شبكه', 'سيسكو', 'راوتر', 'بروتوكول',
    'network', 'networking', 'cisco', 'ccna', 'router', 'server', 'linux', 'devops', 'docker', 'cloud'],
  'ذكاء اصطناعي': ['ذكاء', 'اصطناعي', 'تعلم', 'اله', 'شات', 'جي بي تي',
    'ai', 'artificial', 'intelligence', 'machinelearning', 'deeplearning', 'gpt', 'llm', 'neural', 'prompt'],
  لغة: ['انجليزي', 'انجليزية', 'لغه', 'لغة', 'قواعد', 'نطق', 'محادثه', 'توفل', 'ايلتس',
    'english', 'language', 'grammar', 'vocabulary', 'ielts', 'toefl', 'speaking', 'french', 'german'],
  رياضيات: ['رياضيات', 'جبر', 'تفاضل', 'تكامل', 'احصاء', 'هندسه', 'حساب',
    'math', 'mathematics', 'algebra', 'calculus', 'statistics', 'geometry', 'probability'],
  فيزياء: ['فيزياء', 'ميكانيكا', 'كهربيه', 'كم', 'نسبيه', 'physics', 'quantum', 'mechanics', 'electronics'],
  كيمياء: ['كيمياء', 'عضويه', 'chemistry', 'organic'],
  طب: ['طب', 'تشريح', 'فسيولوجي', 'تمريض', 'صيدله', 'اسنان', 'medical', 'medicine', 'anatomy', 'nursing', 'pharma'],
  هندسة: ['هندسه', 'هندسة', 'مدني', 'معماري', 'ميكانيكا', 'مساحه', 'engineering', 'civil', 'architecture', 'autocad', 'solidworks'],
  طبخ: ['طبخ', 'وصفات', 'حلويات', 'مطبخ', 'cooking', 'recipes', 'baking', 'kitchen', 'chef'],
  رياضة: ['رياضه', 'رياضة', 'جيم', 'تمارين', 'كمال', 'لياقه', 'تخسيس', 'fitness', 'gym', 'workout', 'bodybuilding', 'yoga'],
  دين: ['دين', 'اسلامي', 'قران', 'تفسير', 'فقه', 'حديث', 'سيره', 'خطبه', 'quran', 'islamic', 'hadith', 'fiqh'],
  تاريخ: ['تاريخ', 'حضاره', 'history', 'civilization', 'ancient'],
  فلسفة: ['فلسفه', 'فلسفة', 'منطق', 'philosophy', 'logic', 'ethics'],
  'تطوير ذات': ['تطوير', 'ذات', 'عادات', 'انتاجيه', 'تحفيز', 'self', 'habits', 'productivity', 'motivation', 'mindset'],
  أعمال: ['بيزنس', 'اداره', 'رياده', 'مشروع', 'ستارتب', 'business', 'management', 'startup', 'entrepreneur', 'freelance'],
  موسيقى: ['موسيقى', 'بيانو', 'جيتار', 'عود', 'music', 'piano', 'guitar', 'production'],
  تصوير: ['تصوير', 'كاميرا', 'فوتوغرافي', 'photography', 'camera', 'lightroom'],
  فوتوغرافيا: [],
};

// أسماء ملفات ملهاش أي معنى (صور واتساب، تسجيلات شاشة…)
const JUNK_TITLE = /^(img|image|vid|video|photo|document|file|whatsapp|telegram|scan|screenshot|تنزيل|تحميل|بدون)[\s_0-9-]*$/i;

// أسماء عامة ملهاش أي معنى — بتتحول /review عشان يسميها بنفسه
const GENERIC_TITLES = new Set([
  'بدون اسم', 'ملف', 'فيديو', 'صوره', 'صورة', 'تسجيل', 'مقطع', 'صوت', 'مستند',
  'video', 'photo', 'image', 'file', 'document', 'audio', 'voice', 'untitled', 'new',
]);

// تحضير خريطة المواضيع بالشكل المطبع مرة واحدة
const TOPIC_INDEX = (() => {
  const map = new Map();
  for (const [tag, words] of Object.entries(TOPICS)) {
    for (const w of words) {
      for (const tok of searchTokens(w)) map.set(tok, tag);
    }
  }
  return map;
})();

const QUALITY = /\b(1080p|720p|480p|360p|2160p|4k|8k|x264|x265|h264|h265|hevc|aac|ac3|webrip|web-dl|webdl|bluray|brrip|hdtv|dvdrip|hdrip|10bit|8bit|60fps|30fps|hdr|remux|hevc|opus)\b/gi;

/**
 * @param {{title?:string, caption?:string, mime_type?:string, kind?:string, size?:number}} input
 * @returns {{clean_title:string, ext:string, category:string, tags:string[], search_text:string,
 *            confidence:number, needs_review:number, reasons:string[]}}
 */
export function classify(input) {
  const rawTitle = String(input.title || '');
  const caption = stripTashkeel(String(input.caption || '')).trim();
  const mime = String(input.mime_type || '').toLowerCase();
  const kind = String(input.kind || 'document');
  const size = Number(input.size || 0);
  const reasons = [];

  const ext = getExt(rawTitle);
  const cleanTitle = cleanName(rawTitle, caption);

  // ── النوع ──
  // ملاحظة: السنة والجزء بنجيبهم من الاسم الخام، لأن التنضيف بيشيل الأقواس
  // اللي فيها السنة زي [2024].
  const norm = normalizeAr(`${cleanTitle} ${caption}`);
  const rawNorm = normalizeAr(`${rawTitle} ${caption}`);
  const tokens = new Set(searchTokens(`${cleanTitle} ${caption}`));
  const hasAny = (list) => list.some((w) => searchTokens(w).every((t) => tokens.has(t)));

  let category = 'other';
  if (ARCHIVE_EXT.includes(ext) || mime.includes('zip') || mime.includes('rar') || mime.includes('tar')) {
    category = 'archive';
  } else if ((ext === 'pdf' || mime === 'application/pdf') && hasAny(BOOK_WORDS)) {
    category = 'book';
  } else if (hasAny(BOOK_WORDS) && ['epub', 'mobi', 'pdf', 'docx', 'doc'].includes(ext)) {
    category = 'book';
  } else if (hasAny(COURSE_WORDS)) {
    category = 'course';
  } else if (mime.startsWith('audio/') || AUDIO_EXT.includes(ext) || kind === 'audio' || kind === 'voice') {
    category = 'audio';
  } else if (mime.startsWith('video/') || VIDEO_EXT.includes(ext) || kind === 'video' || kind === 'animation') {
    category = 'video';
  } else if (mime.startsWith('image/') || IMAGE_EXT.includes(ext) || kind === 'photo') {
    category = 'image';
  } else if (ext === 'pdf' || mime === 'application/pdf') {
    category = 'pdf';
  } else if (DOC_EXT.includes(ext) || mime.startsWith('text/') || mime.includes('word') || mime.includes('sheet') || mime.includes('presentation')) {
    category = 'document';
  }

  // ── التاجات ──
  const tags = [];
  const addTag = (t) => {
    if (t && !tags.includes(t) && tags.length < 14) tags.push(t);
  };

  for (const tok of tokens) {
    const topic = TOPIC_INDEX.get(tok);
    if (topic) addTag(topic);
  }

  // السنة
  const year = /\b(19[5-9]\d|20[0-4]\d)\b/.exec(rawNorm);
  if (year) addTag(year[1]);

  // الجزء / الحلقة / الدرس / المستوى
  const part = /\b(?:part|episode|ep|lesson|unit|chapter|level)\s*0*(\d{1,3})\b/.exec(rawNorm);
  if (part) addTag(`part${part[1]}`);
  const arPart = /(?:الجزء|جزء|الحلقه|حلقه|المحاضره|محاضره|الدرس|درس|المستوى|مستوى|الوحده|وحده)\s*0*(\d{1,3})/.exec(rawNorm);
  if (arPart) addTag(`part${arPart[1]}`);

  // هاشتاجات الكابشن زي ما هي
  for (const m of caption.matchAll(/#([\p{L}\p{N}_]{2,})/gu)) addTag(normalizeAr(m[1]).replace(/\s+/g, '_'));

  addTag(category);
  if (ext) addTag(ext);

  // ── درجة الثقة ──
  let confidence = 35;
  if (category !== 'other') confidence += 25;
  if (ext) confidence += 10;
  if (caption) confidence += 10;
  const junk =
    JUNK_TITLE.test(cleanTitle) ||
    GENERIC_TITLES.has(normalizeAr(cleanTitle)) ||
    cleanTitle.replace(/\s/g, '').length < 4;
  if (junk) confidence -= 30;
  const wordCount = cleanTitle.split(/\s+/).filter((w) => w.length > 1).length;
  if (wordCount >= 3) confidence += 10;
  confidence = Math.max(0, Math.min(100, confidence));

  const needs_review = junk || category === 'other' || confidence < 55 ? 1 : 0;
  if (junk) reasons.push('الاسم مش واضح');
  if (category === 'other') reasons.push('النوع مش معروف');
  if (!caption) reasons.push('مفيش كابشن');

  const search_text = searchTokens(
    [cleanTitle, caption, tags.join(' '), category, ext, mime].join(' '),
  ).join(' ');

  return { clean_title: cleanTitle, ext, category, tags, search_text, confidence, needs_review, reasons };
}

function getExt(name) {
  const m = /\.([A-Za-z0-9]{1,5})\s*$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

// تنضيف اسم الملف: بيشيل الامتداد والأقواس واللينكات والجودة والرموز
export function cleanName(raw, caption = '') {
  let s = String(raw || '');
  s = s.replace(/\.[A-Za-z0-9]{1,5}\s*$/, ' ');
  s = s.replace(/\((\d{4})\)/g, ' $1 ');
  s = s.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ').replace(/\{[^}]*\}/g, ' ');
  s = s.replace(/https?:\/\/\S+/gi, ' ').replace(/www\.\S+/gi, ' ').replace(/t\.me\/\S+/gi, ' ');
  s = s.replace(/@[\w_]+/g, ' ');
  s = s.replace(QUALITY, ' ');
  s = s.replace(/[._]+/g, ' ');
  s = s.replace(/[|]+/g, ' ');
  s = stripTashkeel(s);
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[-–—:،,\s]+/, '').replace(/[-–—:،,\s]+$/, '');

  if (s.replace(/\s/g, '').length < 2) {
    const cap = String(caption || '').split('\n')[0].trim();
    s = cap || '';
  }
  if (s.replace(/\s/g, '').length < 2) s = 'بدون اسم';

  return s.slice(0, 120);
}
