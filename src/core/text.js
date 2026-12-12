// كل النصوص اللي البوت بيقولها + تنسيق الأرقام والتواريخ.
// لو عايز تغيّر أي كلام، كله هنا في مكان واحد.

import { CATEGORY_AR } from './classify.js';

export const UNAUTHORIZED = 'البوت ده خاص. مش مسموحلك تستخدمه.';

// بتطلع لما البوت لسه ما اتدفعش فيه كود التفعيل. مفيش أي لينك خالص،
// والنسخة القديمة كانت بتقول "افتح لينك التفعيل" وده كان غلط ومربك.
export const LOCKED =
  'الحساب ده مش على القايمة لسه.\n' +
  'لو انت صاحب الأرشف: ابعت الأمر /start بعده مسافة وبعده كود التفعيل اللي معاك، كله في رسالة واحدة.\n' +
  'شكل الرسالة بالظبط كده:\n' +
  '/start ab12-cd34\n' +
  '(بدل ab12-cd34 حط الكود الحقيقي، من غير أقواس ولا علامات).';

export const WELCOME = (name) =>
  `أهلاً ${name} 👋\n\n` +
  'أنا بوت الأرشف بتاعك. ابعتلي أي ملف أو اعمل فوروارد له، وأنا بفهرسه وبصنّفه على طول.\n' +
  'الملف نفسه بيفضل في تيليجرام، مش بيتنزّل ومش بيتخزن عندي، فالحجم مش مشكلة خالص.\n\n' +
  'اكتب /help تشوف كل الأوامر.';

export const HELP =
  'البحث:\n\n' +
  '/s كلمة — بحث في كل حاجة (زي ما تكتب كلمة لوحدها بالظبط)\n' +
  '/domain كلمة — دومين\n' +
  '/email كلمة — إيميل\n' +
  '/user كلمة — يوزرنيم\n' +
  '/phone كلمة — رقم تليفون\n' +
  '/ip كلمة — IP\n' +
  '/cookie كلمة — كوكيز\n' +
  '/pass كلمة — باسورد أو user:pass\n' +
  '/find كلمة — نفس /s (الاسم القديم)\n' +
  '/find cat:كتاب تصميم — بحث جوه تصنيف\n\n' +
  'الفهرس:\n\n' +
  '/cat كتاب — كل حاجة في تصنيف\n' +
  '/list — آخر 20 حاجة\n' +
  '/get الكود — أرجّعلك الملف نفسه\n' +
  '/rename الكود اسم جديد — تصلّح اسم بايظ\n' +
  '/review — الملفات اللي اسمها مش واضح\n' +
  '/stats — أرقام الفهرس وحالة اللوب\n' +
  '/del الكود — يشيل حاجة من الفهرس\n' +
  '/retry الكود — يعيد حاجة فشلت\n' +
  '/add — ردّ بيه على ملف قديم عشان يتفهرس\n' +
  '/setup — يظبط ويبهوك تيليجرام تاني\n\n' +
  'مش محتاج أمر عشان تضيف ملف: فوروارد بس، أو حطه في القناة.\n' +
  'البحث بيسامح الغلطات، ولو مفيش تطابق بيرجّع أقرب حاجة.\n' +
  'النتايج نص عادي لحد 20 نتيجة، وأكتر من كده بيجيلك ملف .txt فيه الكل.\n' +
  'الكود 8 حروف زي a1b2c3d4.';

export const HINT = 'ابعتلي ملف (فوروارد عادي)، أو اكتب /help.';

export const NOT_A_COMMAND = 'مش فاهم الأمر ده. اكتب /help.';

export const setup_ok = (url) => `تمام، الويبهوك اتظبط على:\n${url}\nجرّب تبعت /start.`;

export const setup_fail = (why) => `الويبهوك مظبطش. تيليجرام قال:\n${why}`;

export const added = (it) =>
  `تم ✅\n` +
  `الاسم: ${short(it.title, 70)}\n` +
  `النوع: ${it.mime_type || it.kind}\n` +
  `الحجم: ${fmtSize(it.size)}\n` +
  `الكود: ${it.uid}\n` +
  `الحالة: مستني دوره في اللوب (هيتصنّف في الدقيقة الجاية)`;

export const duplicate = (uid) => `الملف ده مسجل عندك أصلاً. الكود: ${uid}`;

export const notFound = (uid) => `مفيش حاجة بالكود ده: ${uid}`;

export const deleted = (uid) => `اتشال من الفهرس. الكود: ${uid}`;

export const retried = (uid) => `رجّعته للطابور من أول وجديد. الكود: ${uid}`;

export const renamed = (uid, title) => `الاسم اتغيّر وبقى:\n${title}\nالكود: ${uid}`;

// ملف أكبر من حد تيليجرام للتنزيل
export const tooBig = (name, mb) =>
  `الملف "${short(name, 50)}" حجمه ${mb} ميجا، وتيليجرام مش بتسمحلي أنزّل أكتر من 20 ميجا من البوت.\n` +
  'فهرسته بالاسم والكود بس، والبحث جواه مش هيشتغل. الملف نفسه محفوظ عندك في تيليجرام زي ما هو.';

export const needArg = (usage) => `محتاج كلمة مع الأمر.\nمثال: ${usage}`;

// رسالة فورية قبل نتيجة البحث — عشان ما يفضلش ساكت
export const searching = (q) => `بفتّش على "${short(q, 40)}"…`;

// نفس الحاجة بس من غير ما نعيد كتابة الكلمة (لما تكون باسورد)
export const searchingQuiet = () => 'بفتّش…';

// أي خطأ بيتقال للشخص اللي سأل، مش بيتساب في اللوج وبس
export const errorLine = (why) =>
  `حصلت مشكلة وأنا بنفّذ الطلب ده: ${short(String(why || 'سبب مش معروف'), 160)}\nجرّب تاني، ولو كررت نفس المشكلة ابعت /stats.`;

// كويري فاضي أو رموز بس
export const fileFailed = (why) =>
  `الملف مش راضي يتبعت (${String(why || 'من غير سبب').slice(0, 120)}) — النتايج تحت في الرسالة.`;

export const emptyQuery = () =>
  'محتاج كلمة أدوّر بيها.\nمثال: /s تقرير، أو ابعت الكلمة لوحدها من غير أي أمر.';

// نتيجة واحدة: الاسم والكود والحجم، وبعدهم المقطع اللي فيه الكلمة وموضعه.
// لو الملف لسه ما اتفكّش، بنقول كده صريح بدل ما ندّعي إن دي نتيجة محتوى.
export const found = (it) => {
  const head = `• ${short(it.clean_title || it.title, 70)}\n` +
    `   ${it.uid} · ${categoryAr(it.category)} · ${fmtSize(it.size)} · ${statusAr(it.status)}`;
  if (it.snippet) {
    const pos = Number(it.char_start) > 0 ? ` (عند الحرف ${Number(it.char_start).toLocaleString('en-US')})` : '';
    return `${head}\n   جوه الملف${pos}: ${short(it.snippet, 90)}`;
  }
  if (it.text_status === 'skipped') {
    const why = it.extract_error ? ` (${short(String(it.extract_error), 60)})` : '';
    return `${head}\n   المحتوى مش مقروء${why} — النتيجة دي من الاسم بس`;
  }
  if (it.text_status === 'listed') {
    return `${head}\n   الاسم وقايمة اللي جوّاه في الفهرس — المحتوى نفسه لسه ما اتقراش`;
  }
  if (it.text_status && it.text_status !== 'done') {
    return `${head}\n   المحتوى لسه بيتفكّ (طابور الاستخراج) — النتيجة دي من الاسم بس`;
  }
  return `${head}\n   الكلمة في الاسم، مش جوه المحتوى`;
};

const KIND_EMOJI = {
  url: '🔗', domain: '🌐', email: '✉️', phone: '📞',
  handle: '👤', money: '💰', number: '#️⃣', credential: '🔑',
  ip: '🌐', cookie: '🍪', password: '🔑',
};

export const enrolled = (id, n) =>
  `تمام، الحساب ده اتفعّل (\`${id}\`).\nبقى عندك ${n} حساب مسموح.`;

export const entityHeader = (n) => `لقيت ${n} حاجة مربوطة بالكلمة دي:`;

export const groupLabel = (g) => `${KIND_EMOJI[g.kind] || '•'} ${g.label} — ${g.hits.length} ملف`;

export const groupHit = (h) =>
  `   • ${short(h.title, 55)} · موضع ${h.char_start}\n     ${short(h.snippet, 110)}`;

export const RESULTS_HEADER = {
  exact: (n) => `لقيت ${n}:`,
  fuzzy: (n) => `مفيش تطابق بالظبط، بس دي أقرب حاجة (${n}):`,
  near: (n) => `مفيش تطابق بالظبط، بس دي أقرب حاجة (${n}):`,
  nearest: (n) => `مفيش حاجة مطابقة. أقرب ${n} للي كتبته:`,
  content: (n) => `لقيت الكلمة جوه ${n} ملف:`,
};

export const findNone = (q) =>
  `مفيش حاجة قريبة من "${short(q, 30)}" خالص.\nجرّب كلمة واحدة من الاسم، أو رقم، أو اكتب /list تشوف آخر اللي عندك.`;

export const listHeader = (n) => `آخر ${n}:`;

export const listEmpty = 'الفهرس فاضي لسه. ابعتلي ملف وأنا أبدأ.';

export const catHeader = (label, n) => `${label} — ${n}:`;

export const reviewHeader = (n) =>
  `${n} ملف اسمه مش واضح. صلّح الاسم بـ:\n/rename الكود الاسم الصح\n`;

// ⚠️ الرقم الأول لازم يكون تقدّم الفهرسة، مش حجم المكتبة. "الفهرس: 884 ملف"
// رقم ثابت (عدد الملفات في القناة) وكان بيبان كأن الشغل واقف عشر ساعات،
// و"خلص/مستني" تحتيه حالات التصنيف مش حالات القراية.
// عدّاد الملفات جانب عدّاد السطور: المستخدم بيراقب الاتنين، والاتنين لازم
// يبقوا في نفس الشاشة. السطور مكانها زي ما هي، ملفات الفهرسة جنبها.
export const stats = (s, now, rq = null, lines = null) => {
  const lineBit = lines && Number.isFinite(Number(lines.lines))
    ? ` · ${Number(lines.lines).toLocaleString('en-US')} سطر في ${Number(lines.files || 0).toLocaleString('en-US')} ملف`
    : '';
  return (rq
    ? `الفهرسة: ${rq.readFull.n} ملف مقروء · ${rq.listed.n} متسجل بالأسماء (محتواه لسه) · ${rq.pending.n} لسه ما اتلمسش\n` +
      `من ${s.total} ملف في القناة · ${fmtSize(s.bytes)}${lineBit}\n`
    : `الفهرس: ${s.total} ملف · ${fmtSize(s.bytes)}${lineBit}\n`) +
  `القراية: خلص ${s.done} · مستني ${s.pending} · شغال ${s.working} · فشل ${s.failed}\n` +
  (s.categories && s.categories.length
    ? `\n${s.categories.map((c) => `${categoryAr(c.category)}: ${c.n}`).join(' · ')}\n`
    : '') +
  (s.text
    ? `النصوص: جاهزة ${s.text.done || 0} · مستنية الاستخراج ${s.text.queued || 0} · مش قابلة ${s.text.skipped || 0}\n`
    : '') +
  `\nآخر لفة في اللوب: ${fmtAgo(s.lastTickAt, now)}\n` +
  (s.lastTick === 'idle' ? 'الطابور فاضي، اللوب مستني شغل.\n' : '') +
  (s.lastError ? `آخر خطأ: ${short(s.lastError, 120)}` : 'مفيش أخطاء.');
};

export const STATUS_AR = {
  pending: 'مستني دوره',
  working: 'شغال عليه دلوقتي',
  done: 'خلص',
  failed: 'فشل',
};

export function statusAr(status) {
  return STATUS_AR[status] || status;
}

export function categoryAr(category) {
  return CATEGORY_AR[category] || category || 'غير معروف';
}

export function fmtSize(bytes) {
  const n0 = Number(bytes) || 0;
  if (n0 <= 0) return '0';
  const units = ['بايت', 'كيلو', 'ميجا', 'جيجا', 'تيرا'];
  let n = n0;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  const rounded = n >= 100 ? Math.round(n) : Math.round(n * 10) / 10;
  return `${rounded} ${units[i]}`;
}

export function fmtAgo(ts, now) {
  const t = Number(ts) || 0;
  if (!t) return 'لسه ما اشتغلتش';
  const d = Math.max(0, now - t);
  if (d < 60) return 'دلوقتي';
  if (d < 3600) return `قبل ${Math.floor(d / 60)} دقيقة`;
  if (d < 86400) return `قبل ${Math.floor(d / 3600)} ساعة`;
  return `قبل ${Math.floor(d / 86400)} يوم`;
}

export function short(text, max = 60) {
  const s = String(text || '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
