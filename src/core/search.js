// محرّك البحث الذكي: تطبيع + بحث بالبداية + تحمّل غلطة أو غلطتين + ترتيب
// بالأقرب، ولما مفيش نتيجة بيرجّع أقرب المرشحين بدل "مفيش نتايج".
//
// الملف ده pure: مفيش D1 ولا تيليجرام ولا أي حاجة خاصة بكلاودفلير.
// بيتكلم مع التخزين من خلال store.searchCandidates / store.recent
// (شوف ports.js) فبيتنقل معاك لأي مكان تاني زي ما هو.

import { searchTokens, normalizeForSearch } from './normalize.js';
import { CATEGORY_AR } from './classify.js';
import { contextAround, maskValue, maskContext } from './entities.js';

// مفاتيح الفلترة اللي المستخدم بيكتبها
const FILTER_KEYS = {
  cat: 'category', category: 'category', type: 'category', 'نوع': 'category', 'تصنيف': 'category',
  ext: 'ext', 'امتداد': 'ext', 'صيغة': 'ext', 'صيغه': 'ext',
  kind: 'kind', 'شكل': 'kind',
  tag: 'tag', 'وسم': 'tag', 'تاج': 'tag',
};

// اسم التصنيف بالعربي → الكود الإنجليزي
const CATEGORY_LOOKUP = (() => {
  const map = new Map();
  for (const [code, ar] of Object.entries(CATEGORY_AR)) {
    map.set(code, code);
    map.set(normalizeForSearch(ar), code);
  }
  return map;
})();

// حروف بيتلخبط فيها الناس مع بعضها
const CONFUSABLE = {
  '\u0627': ['\u0647', '\u0648', '\u064A'], // ا
  '\u0633': ['\u0635', '\u062B'], // س
  '\u062A': ['\u0637'], // ت
  '\u0632': ['\u0630', '\u0638'], // ز
  '\u062D': ['\u062E', '\u0647'], // ح
  '\u0642': ['\u0643'], // ق
  '\u0628': ['\u0646'], // ب
  '\u0645': ['\u0646'], // م
  '\u0646': ['\u0645', '\u0628'], // ن
  '\u0647': ['\u0627'], // ه
  '\u0643': ['\u0642'], // ك
  '\u062F': ['\u0636'], // د
  '\u0631': ['\u0644'], // ر
  '\u0644': ['\u0631'], // ل
  '\u0635': ['\u0633'], // ص
  '\u0637': ['\u062A'], // ط
  '\u0634': ['\u0633'], // ش
  '\u0639': ['\u0621'], // ع
  '\u0648': ['\u0627'], // و
  '\u064A': ['\u0627'], // ي
};

const INSERT_ALPHABET = ['\u0627', '\u0648', '\u064A', '\u0647', '\u0646', '\u062A', '\u0645', '\u0631', '\u0644', '\u0633', 'a', 'e', 'i', 'o'];

/**
 * تفكيك كويري المستخدم: كلمات البحث + الفلاتر (cat: / ext: / kind: / tag:)
 * @returns {{text: string, filters: object}}
 */
export function parseQuery(raw) {
  const filters = {};
  const words = [];

  for (const part of String(raw || '').trim().split(/\s+/)) {
    if (!part) continue;
    const m = /^([^\s:]{1,12}):(.{1,40})$/.exec(part);
    if (m) {
      const key = FILTER_KEYS[m[1].toLowerCase()] || FILTER_KEYS[m[1]];
      if (key) {
        const value = m[2].trim().toLowerCase().replace(/^\./, '');
        if (key === 'category') {
          filters.category = CATEGORY_LOOKUP.get(normalizeForSearch(value)) || value;
        } else if (key === 'tag') {
          filters.tag = normalizeForSearch(value).replace(/\s+/g, '_');
        } else {
          filters[key] = value;
        }
        continue;
      }
    }
    words.push(part);
  }

  return { text: words.join(' '), filters };
}

// مسافة التعديل مع حد أقصى (بترجع max+1 لو عدّت الحد، عشان توقف بدري)
export function editDistance(a, b, max = 2) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > max) return max + 1;

  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return prev[b.length];
}

// أفضل درجة لكلمة بحث واحدة وسط كلمات الصف:
// 100 = زي ما هي، 70 = بتبدأ بيها، 45 = جواها، 35 = غلطة كتابة واحدة
function tokenScore(docTokens, q) {
  // ⚠️ غلطة واحدة بس. كان فيه مستوى تاني (غلطتين) للكلمات الطويلة، وغلطتين
  // (حرف بيتشال وحرف بيتحط) = استبدال حر لحرف، يعني نفس مشكلة «جزمة/حزمة»:
  // مستند ملهوش علاقة بيتعرض كأنه نتيجة. الدقة أهم من تحمّل غلطتين.
  const maxDist = 1;
  let best = 0;
  const scoreOne = (d) => {
    if (d === q) return 100;
    const fd = foldChars(d);
    if (fd !== d && fd === q) return 100;
    if (d.startsWith(q)) return 70;
    if (fd.startsWith(q)) return 70;
    if (q.length >= 3 && (d.includes(q) || fd.includes(q))) return 45;
    if (q.length >= 5) {
      // ⚠️ ٥ حروف على الأقل: الكلمة القصيرة (٤ حروف) في العربي قريبة من
      // كلمات تانية كثيرة بحرف واحد («جزة»/«جزمة»)، فتحمّل الغلطة فيها بيرجّع
      // كلمة تانية خالص. الطويلة (بايثن/بايثون) الغلطة فيها غلطة فعلًا.
      // ⚠️ typoEdits مش editDistance: المسافة العادية بتقبل أي حرف مكان أي
      // حرف، فـ«جزمة» بقت تطابق «حزمة» وترجّع ملفات ملهاش علاقة بالبحث.
      const dist = typoEdits(q, d, maxDist);
      if (dist <= maxDist) return 35;
    }
    return 0;
  };
  for (const d of docTokens) {
    const sc = scoreOne(d);
    if (sc > best) best = sc;
    if (best === 100) return 100;
    // كلمة الملف ممكن تكون بـ"ال" في الأول و"ال" دي بتتشال من كلمة البحث،
    // فبنقارنها من غيرها كمان: من غير كده "استسمار" ما كانتش تلاقي
    // "الاستثمار" غير عن طريق مرحلة أول حرفين اللي كانت بتملّي الرد بضجيج.
    if (d.length > 4 && d.startsWith('\u0627\u0644')) {
      const s2 = scoreOne(d.slice(2));
      if (s2 > best) best = s2;
      if (best === 100) return 100;
    }
  }
  return best;
}

// طيّ الحروف اللي بتتكتب بأكتر من شكل: النص المخزّن ممكن يكون فيه "ة" أو
// "ى" أو همزة، وكلمة البحث بتوصل مطبَّعة. المقارنة الحرفية كانت بتفشل
// فالكلمة نفسها تتحسب غلطة.
const FOLD = { '\u0623': '\u0627', '\u0625': '\u0627', '\u0622': '\u0627', '\u0671': '\u0627', '\u0649': '\u064A', '\u0629': '\u0647', '\u0624': '\u0648', '\u0626': '\u064A' };
function foldChars(t) {
  return String(t).replace(/[\u0623\u0625\u0622\u0671\u0649\u0629\u0624\u0626]/g, (c) => FOLD[c] || c).replace(/\u0640/g, '');
}

// الحروف اللي بتتلخبط مع بعضها في اتجاهين (س/ص، ت/ط، ...). التبديل بين
// حرفين من دول غلطة كتابة معروفة، وأي تبديل تاني بينتج كلمة تانية خالص.
const CONF_SET = new Map(Object.entries(CONFUSABLE).map(([k, v]) => [k, new Set(v)]));
function confusablePair(a, b) {
  if (a === b) return true;
  const f = CONF_SET.get(a);
  if (f && f.has(b)) return true;
  const r = CONF_SET.get(b);
  return Boolean(r && r.has(a));
}

/**
 * تعديلات «غلطة كتابة» بس: حرف ناقص، حرف زيادة، حرفين مقلوبين، أو حرف من
 * الحروف اللي بتتلخبط مع بعضها. التبديل الحر مش مسموح.
 *
 * ⚠️ ده الفرق بين «غلطة» و«كلمة تانية»: مسافة التعديل العادية بتعتبر «جزمة»
 * و«حزمة» كلمة واحدة بغلطة، فالبحث عن جزمة كان بيرجّع أي ملف فيه حزمة.
 * الكلمتين مختلفتين ومفيش علاقة بينهم، فلازم ما يتطابقوش.
 *
 * @returns {number} أقل عدد تعديلات من النوع ده، أو max+1 لو عدّت السقف
 */
export function typoEdits(a, b, max = 2) {
  const A = String(a || '');
  const B = String(b || '');
  if (A === B) return 0;
  const cap = Math.max(1, Number(max) || 1);
  if (!A.length) return B.length <= cap ? B.length : cap + 1;
  if (!B.length) return A.length <= cap ? A.length : cap + 1;
  if (Math.abs(A.length - B.length) > cap) return cap + 1;
  const INF = cap + 1;
  const n = A.length;
  const m = B.length;
  let prev2 = null;
  let prev = new Array(m + 1);
  for (let j = 0; j <= m; j += 1) prev[j] = Math.min(j, INF);
  for (let i = 1; i <= n; i += 1) {
    const cur = new Array(m + 1).fill(INF);
    cur[0] = Math.min(i, INF);
    for (let j = 1; j <= m; j += 1) {
      let best = INF;
      if (A[i - 1] === B[j - 1]) best = prev[j - 1];
      else if (confusablePair(A[i - 1], B[j - 1])) best = prev[j - 1] + 1;
      if (prev[j] + 1 < best) best = prev[j] + 1; // حرف زيادة في الملف
      if (cur[j - 1] + 1 < best) best = cur[j - 1] + 1; // حرف ناقص من الملف
      if (i > 1 && j > 1 && A[i - 1] === B[j - 2] && A[i - 2] === B[j - 1] && prev2) {
        const t = prev2[j - 2] + 1;
        if (t < best) best = t;
      }
      cur[j] = best > INF ? INF : best;
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[m];
}

function docTokensOf(row) {
  // التقسيم على أي حاجة مش حرف أو رقم: النص الخام جاي من ملف فيه "session=abc123;"
  // كلمة واحدة، وكلمة البحث بتوصل "session" و"abc123" منفصلين.
  return String(row.search_text || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * درجة تطابق صف واحد مع كلمات البحث.
 * المطابقة في الاسم بتاخد زيادة، عشان الملف اللي اسمه فيه الكلمة
 * يطلع قبل اللي الكلمة جوه محتواه بس.
 */
export function scoreRow(row, tokens) {
  const docTokens = docTokensOf(row);
  if (!tokens.length) return 1;

  const titleTokens = normalizeForSearch(row.clean_title || row.title || '')
    .split(' ')
    .filter(Boolean);

  let score = 0;
  let matched = 0;

  for (const q of tokens) {
    const best = tokenScore(docTokens, q);
    if (best > 0) {
      matched += 1;
      score += best;
      if (tokenScore(titleTokens, q) > 0) score += 15;
    }
  }

  if (!score) return 0;
  if (matched === tokens.length) score *= 1.5;
  score += Math.min(20, (Number(row.confidence) || 0) / 5);
  return Math.round(score * 10) / 10;
}

/**
 * اسم المرحلة اللي جابت النتيجة:
 * exact (زي ما هي) → normalized (بعد التطبيع/بالبداية) → fuzzy (غلطة) → near (قريبة)
 */
export function matchLabel(row, tokens) {
  if (!tokens.length) return 'exact';
  const docTokens = docTokensOf(row);
  const levels = tokens.map((q) => tokenScore(docTokens, q));
  if (levels.every((s) => s >= 100)) return 'exact';
  if (levels.every((s) => s >= 70)) return 'normalized';
  if (levels.every((s) => s > 0)) return 'fuzzy';
  return 'near';
}

/**
 * ترتيب v2: النتيجة اللي المالك بيدوّر عليها هي اللي اسمها زي اللي كتبه،
 * مش أي ملف فيه كلمة من الكلمات. فوق نتيجة v1 بنضيف:
 *   - العبارة كاملة زي ما كتبها (في الاسم = وزن كبير، في المحتوى = أصغر)
 *   - تغطية الاسم: نسبة كلمات الكويري اللي في اسم الملف
 *   - الاسم نفسه = الكويري بالظبط
 *   - الحداثة: الملفات الأحدث ترتفع شوية (بعد 30 يوم مفيش فرق)
 * الأوزان دي بتتظبط بالقياس (reltest) مش بالذوق.
 */
export function scoreRowV2(row, tokens, phrase = '') {
  // نص المقطع بيعامل زي نص الصف: النتيجة اللي جاية من جوه ملف لازم تتقاس
  // بنفس المسطرة (تغطية الاسم + العبارة كاملة + الحداثة).
  const chunk = String(row.chunk_text || '');
  const base = chunk && !row.search_text
    ? scoreRow({ ...row, search_text: chunk }, tokens)
    : scoreRow(row, tokens);
  if (!base) return 0;
  const title = normalizeForSearch(row.clean_title || row.title || '');
  const titleTokens = title.split(' ').filter(Boolean);
  const body = normalizeForSearch(chunk || row.search_text || '');
  let bonus = 0;

  const ph = String(phrase || '').trim();
  if (ph) {
    if (title.includes(ph)) bonus += 160;
    else if (body.includes(ph)) bonus += 50;
  }
  if (tokens.length) {
    const inTitle = tokens.filter((q) => tokenScore(titleTokens, q) > 0).length;
    bonus += (inTitle / tokens.length) * 70;
    if (inTitle === tokens.length) bonus += 40;
    if (title === tokens.join(' ')) bonus += 200;
  }
  const ageDays = (Date.now() / 1000 - (Number(row.added_at) || 0)) / 86400;
  // الحداثة: نسخة جديدة من نفس الملف لازم تسبق نسخة قديمة (٥٠ نقطة كاملة
  // للجديد، وبتنزل لصفر عند ٣٠ يوم).
  if (ageDays >= 0 && ageDays < 30) bonus += ((30 - ageDays) / 30) * 50;

  return Math.round((base + bonus) * 10) / 10;
}

// ── v3: الكلمة النادرة هي اللي بتحدّد النتيجة ──
// المشكلة الأصلية: كل كلمة كانت بتاخد نفس الوزن (١٠٠ للتطابق التام)، فكلمة
// زي "كورس" أو "دبلومة" موجودة في نص القناة كانت بتساوي كلمة زي "سيلز" أو
// اسم مدرب. النتيجة: أي ملف فيه الكلمة العامة كان بيرجع كأنه نتيجة.
// الحل: وزن الكلمة من عدد الملفات اللي فيها (df) جوه مرشحين البحث، والحكم
// على الصف بالتغطية الموزونة: الكلمة النادرة إلزامية، والعامة بتضيف وزن صغير.

// كلمات بتتكرر في أسماء ملفات القناة كلها، فمش بتميّز ملف عن ملف.
// مش بتتشال من البحث (ممكن يكون هو عايزها)، بس وزنها محدود.
const STRUCTURAL_WORDS = [
  'كورس', 'كورسات', 'دورة', 'دورات', 'دبلومة', 'دبلومات', 'شرح', 'ملف', 'ملفات',
  'تحميل', 'كامل', 'كاملة', 'فيديو', 'فيديوهات', 'محاضرة', 'محاضرات', 'سلسلة',
  'دروس', 'درس', 'برنامج', 'برامج', 'pdf', 'mp4', 'zip', 'rar', 'part', 'vol',
  'course', 'courses', 'training', 'program',
];
const STRUCTURAL = new Set(STRUCTURAL_WORDS.map((w) => normalizeForSearch(w)).filter(Boolean));

// تطابق قوي: الكلمة نفسها أو بدايتها. مش أي حاجة جوه كلمة تانية.
function strongMatch(docTokens, q) {
  for (const d of docTokens) {
    if (d === q || foldChars(d) === q) return true;
    if (q.length >= 3 && (d.startsWith(q) || foldChars(d).startsWith(q))) return true;
    if (d.length > 4 && d.startsWith('\u0627\u0644')) {
      const bare = d.slice(2);
      if (bare === q) return true;
      if (q.length >= 3 && bare.startsWith(q)) return true;
    }
  }
  return false;
}

/**
 * أوزان كلمات الكويري من ندرتها في مرشحين البحث.
 * df = كام مرشح فيه الكلمة، فالكلمة اللي في كلهم وزنها يقرب من صفر.
 * @returns {{df: Map, weights: Map, sum: number, distinctive: string[], pool: number}}
 */
export function queryWeights(rows, tokens) {
  const list = rows || [];
  const pool = Math.max(1, list.length);
  const df = new Map(tokens.map((t) => [t, 0]));
  const docSets = list.map((r) => new Set(docTokensOf(r)));
  for (const set of docSets) {
    const arr = [...set];
    for (const t of tokens) if (strongMatch(arr, t)) df.set(t, df.get(t) + 1);
  }
  const denom = Math.log(1 + pool);
  const weights = new Map();
  for (const t of tokens) {
    const d = df.get(t) || 0;
    let w = denom > 0 ? Math.log(1 + pool / (d + 0.5)) / denom : 1;
    if (STRUCTURAL.has(t)) w = Math.min(w, 0.12);
    weights.set(t, Math.round(w * 100) / 100);
  }
  const sum = tokens.reduce((a, t) => a + (weights.get(t) || 0), 0);
  const distinctive = tokens.filter((t) => (weights.get(t) || 0) >= 0.55);
  return { df, weights, sum, distinctive, pool };
}

function rowTokens(row) {
  const chunk = String(row.chunk_text || '');
  const content = docTokensOf(!row.search_text && chunk ? { ...row, search_text: chunk } : row);
  // ⚠️ الاسم جزء من الملف: لو الملف اسمه فيه الكلمات ومحتواه لسه ما اتقراش،
  // كان بيتشال من النتايج ويرجع "مفيش حاجة" — ده اللي كان بيضيّع نص الاستعلامات.
  const title = String(row.clean_title || row.title || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return content.length ? content.concat(title) : title;
}

/**
 * الصف ده نتيجة ولا لأ؟ الكلمة النادرة لازم تتطابق (تطابق قوي)، والتغطية
 * الموزونة لازم تعدّي الحد. fuzzy بتسمح بمطابقة الغلطة، وبتتستخدم في مراحل
 * تحمّل الغلطات بس — مش في البحث العادي.
 */
export function qualifies(row, tokens, weights, opts = {}) {
  const docTokens = rowTokens(row);
  if (!docTokens.length || !tokens.length) return false;
  const need = opts.fuzzy ? 35 : 70;
  let got = 0;
  let sum = 0;
  let allStrong = true;
  for (const q of tokens) {
    const w = weights.get(q) ?? 1;
    sum += w;
    const lvl = tokenScore(docTokens, q);
    if (lvl > 0) got += w * (lvl / 100);
    if (lvl < need) allStrong = false;
  }
  if (!sum) return false;
  const cov = got / sum;
  const distinctive = tokens.filter((t) => (weights.get(t) ?? 1) >= 0.55);
  // مفيش كلمة مميزة (كلها عامة): لازم الكلمات كلها تتطابق، مش واحدة منهم
  if (!distinctive.length) return allStrong;
  const distinctiveStrong = distinctive.every((q) => tokenScore(docTokens, q) >= need);
  // في مرحلة الغلطات بنسمح بمطابقة الغلطة (٣٥) بس نفس القاعدة: الكلمة
  // المميزة إلزامية، والكلمة العامة مش شرط.
  if (opts.fuzzy) return distinctiveStrong;
  return distinctiveStrong && cov >= 0.7;
}

/**
 * درجة v3: تغطية موزونة (٠..١٠٠) + وزن الاسم + العبارة كاملة، والحداثة
 * بتفصل في التعادل بس. الحداثة كانت بتاخد ٥٠ نقطة، فملف جديد ملهوش علاقة
 * كان بيغلب مطابقة اسم قديمة.
 */
// قوة دليل «الاستعلام كله موجود في الاسم». الافتراضي ٢٠ زي ما كان، والقياس
// (٢٦ ديسمبر) بيشغّل ١٤٠ من مدخل موجود عشان نقارن على نفس الـ١٢ استعلام قبل
// ما نغيّر الافتراضي.
const PHRASE_TITLE_BONUS = Number(process.env.RANK_PHRASE_BONUS || 20) || 20;

export function scoreRowV3(row, tokens, weights, phrase = '', opts = {}) {
  const docTokens = rowTokens(row);
  if (!docTokens.length || !tokens.length) return 0;
  let got = 0;
  let sum = 0;
  for (const q of tokens) {
    const w = weights.get(q) ?? 1;
    sum += w;
    got += w * (tokenScore(docTokens, q) / 100);
  }
  if (!got || !sum) return 0;
  const cov = got / sum;
  const title = normalizeForSearch(row.clean_title || row.title || '');
  const titleTokens = title.split(' ').filter(Boolean);
  let tGot = 0;
  let tSum = 0;
  for (const q of tokens) {
    const w = weights.get(q) ?? 1;
    tSum += w;
    if (tokenScore(titleTokens, q) >= 70) tGot += w;
  }
  const titleCov = tSum ? tGot / tSum : 0;
  const ph = normalizeForSearch(phrase || '');
  let score = cov * 100;
  // مطابقة جوه المحتوى بس (الملف اسمه ما فيهوش الكلمات) دليل أضعف من مطابقة
  // في الاسم، وقوتها من عدد المقاطع اللي طابقت: مرة واحدة في ملف كبير مش
  // زي كتاب كامل عن نفس الموضوع.
  // ⚠️ الخصم ده للمحتوى لوحده. كان بيتطبّق كمان على الملف اللي مطابقته من
  // اسمه، فالملف اللي اسمه فيه الكلمات كان بينزل تحت ملفات تانية ويطلعش من
  // أول النتايج — وده اللي كان بيخلي نص الاستعلامات ترجع "مفيش حاجة".
  if (!row.search_text && !opts.fuzzy && !titleCov) {
    const hits = Math.max(1, Number(row.hits || 1));
    score *= Math.min(1, 0.45 + 0.15 * (hits - 1));
  }
  score += titleCov * 25;
  if (ph && title && title.includes(ph)) score += PHRASE_TITLE_BONUS;
  if (ph && title === ph) score += 40;
  const ageDays = (Date.now() / 1000 - (Number(row.added_at) || 0)) / 86400;
  if (ageDays >= 0 && ageDays < 14) score += ((14 - ageDays) / 14) * 6;
  score += Math.min(4, (Number(row.confidence) || 0) / 25);
  return Math.round(score * 10) / 10;
}

/**
 * سقف النتايج: بنشيل الضعيف مش بنعرضه. النتيجة لازم تعدّي حد أدنى مطلق
 * وتكون قريبة من أحسن نتيجة، واللي بعد كده بيتقص.
 */
export function cutTail(scored, opts = {}) {
  const minScore = opts.minScore ?? 45;
  const keepRatio = opts.keepRatio ?? 0.5;
  const limit = opts.limit ?? 5;
  const list = (scored || []).filter((x) => x.score >= minScore);
  if (!list.length) return [];
  const best = list[0].score;
  return list.filter((x) => x.score >= best * keepRatio).slice(0, limit);
}

export function rank(rows, tokens, opts = {}) {
  const v2 = opts.rankV2 !== false;
  const phrase = opts.phrase || '';
  const weights = opts.weights || null;
  return (rows || [])
    .filter((row) => (weights ? qualifies(row, tokens, weights, { fuzzy: Boolean(opts.fuzzy) }) : true))
    .map((row) => ({
      row,
      score: weights
        ? scoreRowV3(row, tokens, weights, phrase, { fuzzy: Boolean(opts.fuzzy) })
        : (v2 ? scoreRowV2(row, tokens, phrase) : scoreRow(row, tokens)),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.row.added_at || 0) - (a.row.added_at || 0));
}

// دمج مرشحين من أكتر من استعلام من غير تكرار (بالحفاظ على ترتيب FTS)
function mergeRows(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const row of list || []) {
      const k = String(row.uid);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(row);
    }
  }
  return out;
}

// عدد المطابقات لكل ملف — وزن دليل المحتوى
function countByUid(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const k = String(r.uid);
    map.set(k, (map.get(k) || 0) + 1);
  }
  return map;
}

function mergeScored(a, b) {
  const byUid = new Map();
  for (const x of [...a, ...b]) {
    const prev = byUid.get(x.row.uid);
    if (!prev || x.score > prev.score) byUid.set(x.row.uid, x);
  }
  return [...byUid.values()].sort(
    (x, y) => y.score - x.score || (y.row.added_at || 0) - (x.row.added_at || 0),
  );
}

/**
 * بدائل الكلمة: حرف زيادة، حرف ناقص، وحرف متلخبط فيه.
 * دي اللي بتخلي "بايثن" تلاقي "بايثون" و"البرمجه" تلاقي "برمجة".
 */
const VOWELS = ['\u0627', '\u0648', '\u064A', '\u0647']; // ا و ي ه

export function expandVariants(tokens, perToken = 64, totalCap = 140) {
  const out = new Set();
  for (const t of tokens) {
    const local = new Set([t]);
    const add = (v) => { if (local.size < perToken) local.add(v); };
    if (t.length >= 3) {
      // بالترتيب من الأهم للأقل: البدائل اللي بتصلّح غلطة المستخدم الفعلية
      // الأول (حرف ناقص، حرف متلخبط، حرفين مقلوبين)، وبعدها حروف المد
      // والحروف الزيادة اللي بتبقى غلطات نظرية أكتر منها حقيقية.
      // قبل كده المد والزيادة كانوا بياخدوا السقف كله، فبدائل الحرف
      // المتلخبط (زي "استسمار" → "استثمار") ما كانتش بتتولد أصلاً.
      for (let i = 0; i < t.length; i += 1) add(t.slice(0, i) + t.slice(i + 1)); // حرف ناقص
      for (let i = 0; i < t.length; i += 1) {
        for (const c of CONFUSABLE[t[i]] || []) add(t.slice(0, i) + c + t.slice(i + 1)); // حرف متلخبط
      }
      for (let i = 0; i < t.length - 1; i += 1) {
        add(t.slice(0, i) + t[i + 1] + t[i] + t.slice(i + 2)); // حرفين مقلوبين
      }
      for (let i = 0; i <= t.length; i += 1) {
        for (const c of VOWELS) add(t.slice(0, i) + c + t.slice(i)); // حرف مد
      }
      for (let i = 0; i <= t.length; i += 1) {
        for (const c of INSERT_ALPHABET) add(t.slice(0, i) + c + t.slice(i)); // حرف زيادة
      }
    }
    for (const v of local) {
      if (out.size >= totalCap) break;
      out.add(v);
    }
  }
  return [...out];
}

// ── بناء النتيجة: مجموعات كيانات + قايمتين ──
function chunkToItem(c, tokens, weights = null) {
  const raw = String(c.chunk_text || '');
  // ⚠️ الموقع اللي بيتعرض لازم يكون عند الكلمة المميزة، مش أول كلمة في الكويري.
  // «كورس» بتظهر في أول سطر في كل ملف تقريبًا، فالسطر اللي كان بيتعرض كان
  // سطر ملهوش علاقة بالبحث — الملف صح والسطر غلط، وده اللي المستخدم شافه.
  // بنختار أثقل كلمة وزنًا (الأندر) الموجودة فعلًا في النص.
  let focus = tokens[0] || '';
  let bestW = -1;
  for (const t of tokens) {
    if (!t || !raw.toLowerCase().includes(t)) continue;
    const w = weights ? (weights.get(t) ?? 1) : t.length;
    if (w > bestW) { bestW = w; focus = t; }
  }
  let pos = -1;
  if (focus) pos = raw.toLowerCase().indexOf(focus);
  if (pos < 0) {
    const norm = normalizeForSearch(raw);
    for (const t of tokens) {
      const i = norm.indexOf(t);
      if (i >= 0) {
        pos = Math.round((i * raw.length) / Math.max(1, norm.length));
        focus = t;
        break;
      }
    }
  }
  const start = pos >= 0 ? pos : 0;
  return {
    uid: c.uid,
    // ⚠️ نص المقطع لازم يفضل مع النتيجة: من غيره النتيجة الجاية من المحتوى
    // كان وزنها صفر في v2 (مفيش search_text يتقاس عليه)، فكانت بتقع آخر
    // الليستة والترتيب بيرجع زي القديم بالظبط.
    chunk_text: raw.slice(0, 8000),
    title: c.title,
    clean_title: c.clean_title,
    category: c.category,
    ext: c.ext,
    size: c.size,
    status: c.status,
    text_status: c.text_status,
    added_at: c.added_at,
    snippet: contextAround(raw, start, focus.length || 0),
    line: fullLineAt(raw, start),
    char_start: Number(c.char_start || 0) + start,
    // كام مقطع في نفس الملف طابق: مطابقة واحدة جوه ملف من ألف صفحة دليل ضعيف،
    // وعشرين مقطع دليل قوي.
    hits: Number(c.hits || 1),
  };
}


// السطر الكامل اللي فيه الكلمة، زي ما هو في الملف — من غير أي قص
function fullLineAt(text, start) {
  const s = String(text || '');
  if (!s) return '';
  const i = Math.max(0, Math.min(Number(start) || 0, s.length - 1));
  const from = s.lastIndexOf('\n', i - 1) + 1;
  let to = s.indexOf('\n', i);
  if (to === -1) to = s.length;
  return s.slice(from, to).trim();
}

function groupEntities(rows) {
  const map = new Map();
  for (const e of rows) {
    const key = `${e.kind}:${e.norm}`;
    if (!map.has(key)) {
      map.set(key, {
        kind: e.kind,
        label: maskValue(e.kind, e.value),
        hits: [],
      });
    }
    const g = map.get(key);
    if (g.hits.length < 4 && !g.hits.some((h) => h.uid === e.uid)) {
      g.hits.push({
        uid: e.uid,
        title: e.clean_title || e.title,
        category: e.category,
        snippet: maskContext(e.kind, e.context, e.value),
        char_start: e.char_start,
      });
    }
  }
  return [...map.values()];
}

function build(scored, entityRows, chunkRows, tokens, filters, opts = {}) {
  const items = scored.map((x) => x.row);
  let fileItems = items.slice(0, opts.fileLimit || 200);
  for (const c of chunkRows) {
    const item = chunkToItem(c, tokens, opts.weights || null);
    const existing = items.find((x) => x.uid === item.uid);
    if (existing) {
      // الملف اللي جه من الاسم بس: بنكمّله بالمقطع وموضعه من المحتوى
      if (!existing.snippet && item.snippet) {
        existing.snippet = item.snippet;
        existing.char_start = item.char_start;
      }
      if (!existing.line && item.line) existing.line = item.line;
      if (existing.text_status === undefined) existing.text_status = item.text_status;
    } else {
      items.push(item);
    }
  }
  const groups = groupEntities(entityRows);
  // السطر الكامل لكل مطابقة كيان: بنجيبه من الملف نفسه مش من السياق المختصر
  const lineByUid = new Map(items.filter((i) => i.line).map((i) => [i.uid, i.line]));
  for (const g of groups) {
    for (const h of g.hits) {
      const line = lineByUid.get(h.uid);
      if (line) h.line = line;
    }
  }
  // ⚠️ الترتيب النهائي على كل النتايج مع بعض: النتيجة اللي جاية من جوه الملف
  // (مقطع) كانت بتتحط ورا اللي جاية من الاسم، وملف اسمه زي الكويري كان
  // بيتدفن في الآخر لمجرد إنه اتلقى من المحتوى. v2 بيحسب لكل نتيجة نفس
  // الوزن (اسم + عبارة + حداثة) ويرتّب الكل بيه.
  if (opts.rankV2 !== false) {
    const phrase = opts.phrase || '';
    const weights = opts.weights || null;
    // الدرجة بتتحسب مرة واحدة لكل نتيجة قبل الترتيب: حسابها جوه المقارنة
    // كان بيعيد تقسيم نص الملف لكل مقارنة (مئات المرات للنتيجة الواحدة).
    const sc = new Map();
    for (const it of items) {
      let s;
      if (weights) {
        // نفس حكم المرشحين على النتيجة النهائية: الضعيف مابيتعرضش أصلًا.
        const ok = qualifies(it, tokens, weights, { fuzzy: Boolean(opts.fuzzy) });
        s = ok ? scoreRowV3(it, tokens, weights, phrase, { fuzzy: Boolean(opts.fuzzy) }) : 0;
      } else {
        s = scoreRowV2(it, tokens, phrase);
      }
      // نفس الملف ممكن يوصل مرتين (من الاسم ومن المحتوى): بناخد أحسن درجة،
      // مش أول واحدة — كانت الأولى بتغلب فمطابقة الاسم كانت بتضيع.
      const prev = sc.get(it.uid);
      if (prev === undefined || s > prev) sc.set(it.uid, s);
    }
    items.sort((a, b) => (sc.get(b.uid) || 0) - (sc.get(a.uid) || 0)
      || (Number(b.added_at) || 0) - (Number(a.added_at) || 0));
    // الملف المرفق لازم يمشي على نفس حكم الصلة اللي الرد بيمشي عليه:
    // قبل كده كان بيتقص هنا (قبل cutTail)، فكل صف عدّى rank() ودرجته أقل
    // من الحد كان بيتحط في الملف — يعني الرد يقول «٣ نتايج» والملف فيه ٤٠
    // صف أغلبهم ملهوش علاقة بالكويري. دلوقتي السقف بيتحسب مرة واحدة،
    // والملف والرد بياخدوا من نفس القائمة المفلترة.
    if (weights) {
      const gated = cutTail(items.map((it) => ({ row: it, score: sc.get(it.uid) || 0 })), {
        limit: opts.fileLimit || 200,
        // مرحلة الغلطات: الدرجة نفسها أقل بطبيعتها (٣٥ بدل ١٠٠)، فالحد الأدنى
        // بيتنزّل معاها بدل ما يتشال.
        minScore: opts.fuzzy ? 30 : 45,
        keepRatio: opts.fuzzy ? 0.5 : 0.65,
      });
      const keep = new Set(gated.map((x) => x.row.uid));
      items.splice(0, items.length, ...items.filter((it) => keep.has(it.uid)));
    }
    // الترتيب الكامل بعد الفلترة: ده اللي بيتكتب في الملف المرفق.
    fileItems = items.slice(0, opts.fileLimit || 200);
    // والرد نفسه بياخد أحسن شوية بس.
    items.splice(opts.answerLimit || 6);
  }
  let kind = 'none';
  if (groups.length) kind = 'entity';
  else if (items.length) kind = chunkRows.length && !scored.length ? 'content' : matchLabel(items[0], tokens);
  return { items, groups, kind, tokens, filters, fileItems };
}

/**
 * البحث الكامل. الطبقات بالترتيب:
 *   1) الاسم والتاجات (تطابق تام → تطبيع → بادئة)
 *   2) الكيانات: لينك، إيميل، رقم، يوزرنيم، مبلغ، بيانات دخول
 *   3) محتوى الملفات (مقاطع النص) مع مكان الكلمة
 *   4) تحمّل الغلطات (حرف زيادة/ناقص/متلخبط) — بشرط تطابق كل الكلمات
 * ومفيش مرحلة "أقرب حاجة": لو مفيش تطابق حقيقي بنقول مفيش نتايج
 *
 * @param {object} store  adapter التخزين (شوف ports.js)
 * @param {string} rawQuery
 * @param {{limit?: number}} [opts]
 */
export async function smartSearch(store, rawQuery, opts = {}) {
  const limit = opts.limit || 10;
  const { text, filters: parsedFilters } = parseQuery(rawQuery);
  // نطاق البحث (قناة واحدة) جاي من برّه، وفلاتر المستخدم فوقه
  const filters = { ...(opts.filters || {}), ...parsedFilters };
  const chatScope = filters.chat_id || null;
  const tokens = searchTokens(text);
  // ⚠️ كويري من غير أي حرف أو رقم (رموز/إيموجي): كان بيروح للداتابيز من غير
  // كلمات، والداتابيز بترجّع أحدث الملفات، والرد كان بيقول "نتايج" لملفات
  // ملهاش علاقة بالسؤال. مفيش كلمة = مفيش نتايج.
  if (!tokens.length && !Object.keys(filters).length) {
    return { items: [], groups: [], kind: 'none', tokens, filters, weights: null };
  }
  // العبارة كاملة: عشان "ahmed@example.com" تتطابق مع كيان مخزّن كامل
  const phrase = normalizeForSearch(text).slice(0, 40);
  const kinds = opts.kinds || null;
  const hasFilters = Object.keys(filters).length > 0;

  const finish = (scored, ents, chunks, extra = {}) => {
    const res = build(scored, ents, chunks, tokens, filters, { ...opts, ...extra, weights });
    res.items = res.items.slice(0, limit);
    // أوزان الكلمات بتطلع مع النتيجة عشان البحث النصي الكامل يستخدم نفس
    // التمييز بين الكلمة النادرة والعامة بدل ما يشترط كل الكلمات.
    res.weights = weights;
    return res;
  };

  // سقف المرشحين بيكبر مع الـ limit المطلوب: /find ممكن يطلب ألف نتيجة،
  // وكان السقف ثابت على 40 فالملف كان بيطلع ناقص.
  const candLimit = Math.min(Math.max(40, limit * 2), 400);

  // 1) الاسم والتاجات + 2) الكيانات + 3) المحتوى
  //
  // مرشحين البحث بيجيلوا على حاجتين: «كل الكلمات» (أدق) و«أي كلمة» (أوسع)،
  // والاتنين مرتبين بـ FTS نفسه. الاتنين بيدخلوا حساب وزن الكلمات، عشان
  // الكلمة اللي في كل الملفات (كورس، دبلومة، شرح) وزنها يقرب من صفر وما
  // تبقاش هي اللي بتحكم على الملف إنه نتيجة.
  const strictRaw = await store.searchCandidates({ tokens, mode: 'all', filters, limit: candLimit });
  const broadRaw = await store.searchCandidates({ tokens, mode: 'any', filters, limit: candLimit });
  const poolRows = mergeRows(strictRaw, broadRaw);
  const weights = opts.relevance === false || !tokens.length ? null : queryWeights(poolRows, tokens).weights;
  const rankOpts = { rankV2: opts.rankV2 !== false, phrase, weights };
  const scored0 = rank(poolRows, tokens, rankOpts);
  let ents = [];
  let chunks = [];
  if (tokens.length) {
    ents = await store.searchEntities({ tokens, phrase, kinds, mode: 'all', limit: candLimit, chat_id: chatScope });
    chunks = await store.searchChunks({ tokens, mode: 'all', limit: candLimit, chat_id: chatScope });
    const hitsByUid = countByUid(chunks);
    chunks = chunks.map((c) => ({ ...c, hits: hitsByUid.get(String(c.uid)) || 1 }));
  }
  if (scored0.length >= 3 || ents.length || chunks.length) {
    return finish(scored0, ents, chunks);
  }

  // 4) تحمّل الغلطات — بشرط إن كل كلمات الكويري تتطابق (بغلطة أو غلطتين).
  // البحث هنا mode:'any' بيرجّع أي صف فيه ولو كلمة واحدة من البدائل، فالملفات
  // اللي فيها كلمة واحدة بس كانت بتطلع كأنها نتايج وهي مش عن الكويري خالص.
  // فبنفلتر: كل كلمة لازم يكون لها تطابق في الصف، وإلا الصف مش نتيجة.
  if (tokens.length) {
    const variants = expandVariants(tokens);
    const [moreRaw, ents2, chunks2Raw] = await Promise.all([
      store.searchCandidates({ tokens: variants, mode: 'any', filters, limit: 60 }),
      store.searchEntities({ tokens: variants, phrase, kinds, mode: 'any', limit: 40, chat_id: chatScope }),
      store.searchChunks({ tokens: variants, mode: 'any', limit: 30, chat_id: chatScope }),
    ]);
    const more = moreRaw.filter((r) => coversAllTokens(r.search_text, tokens));
    const hits2 = countByUid(chunks2Raw);
    const chunks2 = chunks2Raw.filter((c) => coversAllTokens(c.chunk_text, tokens))
      .map((c) => ({ ...c, hits: hits2.get(String(c.uid)) || 1 }));
    const scored = mergeScored(scored0, rank(more, tokens, { ...rankOpts, fuzzy: true }));
    if (scored.length || ents2.length || chunks2.length) {
      return finish(scored, ents2, chunks2, { fuzzy: true });
    }
  }

  // 5) قريبة في الحروف: بنجيب مرشحين بالبادئة (أول ٣ حروف) وبنفلترهم في الكود
  // بنفس شرط "كل الكلمات موجودة". البادئة لوحدها مش نتيجة — كانت زمان هي
  // اللي بتملّي الرد بأي ملف فيه "ال" — لكن بعد الفلتر ده بتدّي تحمّل غلطات
  // حقيقي: "routrs" بقت تلاقي "routers"، و"كتاب" تلاقي "كتابة".
  if (tokens.length) {
    const prefixes = tokens.map((t) => (t.length > 3 ? t.slice(0, 3) : t));
    const [moreRaw, ents3, chunks3Raw] = await Promise.all([
      store.searchCandidates({ tokens: prefixes, mode: 'any', filters, limit: 60 }),
      store.searchEntities({ tokens: prefixes, phrase, kinds, mode: 'any', limit: 40, chat_id: chatScope }),
      store.searchChunks({ tokens: prefixes, mode: 'any', limit: 30, chat_id: chatScope }),
    ]);
    const more = moreRaw.filter((r) => coversAllTokens(r.search_text, tokens));
    const hits3 = countByUid(chunks3Raw);
    const chunks3 = chunks3Raw.filter((c) => coversAllTokens(c.chunk_text, tokens))
      .map((c) => ({ ...c, hits: hits3.get(String(c.uid)) || 1 }));
    const scored = mergeScored(scored0, rank(more, tokens, { ...rankOpts, fuzzy: true }));
    if (scored.length || ents3.length || chunks3.length) {
      return finish(scored, ents3, chunks3, { fuzzy: true });
    }
  }

  // مفيش تطابق حقيقي: بنرجّع فاضي، والرد بيقول "مفيش نتايج".
  // قبل كده كان فيه مرحلتين بيملّوا الرد بأي حاجة من غير أي تحقق:
  //   - أول حرفين من كل كلمة (أي ملف فيه "ال" كان بيطلع)
  //   - أقرب المرشحين (آخر ٣ ملفات اتضافوا، مهما كان الكويري)
  // والاتنين هما سبب إن الرد كان بيطلع ملفات ملهاش علاقة بالسؤال.
  if (hasFilters && scored0.length) return finish(scored0, [], []);
  return { items: [], groups: [], kind: 'none', tokens, filters, weights };
}

// كل كلمة في الكويري ليها تطابق في النص ده؟ (تطابق تام أو بادئة أو غلطة)
function coversAllTokens(text, tokens) {
  const docTokens = String(text || '').split(' ').filter(Boolean);
  if (!docTokens.length) return false;
  return tokens.every((q) => tokenScore(docTokens, q) > 0);
}
