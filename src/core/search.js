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
// 100 = زي ما هي، 70 = بتبدأ بيها، 45 = جواها، 35 = غلطة، 18 = غلطتين
function tokenScore(docTokens, q) {
  const maxDist = q.length >= 6 ? 2 : 1;
  let best = 0;
  const scoreOne = (d) => {
    if (d === q) return 100;
    if (d.startsWith(q)) return 70;
    if (q.length >= 3 && d.includes(q)) return 45;
    if (q.length >= 3) {
      const dist = editDistance(q, d, maxDist);
      if (dist <= maxDist) return dist === 1 ? 35 : 18;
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

function docTokensOf(row) {
  return String(row.search_text || '').split(' ').filter(Boolean);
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

export function rank(rows, tokens, opts = {}) {
  const v2 = opts.rankV2 !== false;
  const phrase = opts.phrase || '';
  return (rows || [])
    .map((row) => ({ row, score: v2 ? scoreRowV2(row, tokens, phrase) : scoreRow(row, tokens) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.row.added_at || 0) - (a.row.added_at || 0));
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
function chunkToItem(c, tokens) {
  const raw = String(c.chunk_text || '');
  let pos = -1;
  for (const t of tokens) {
    pos = raw.toLowerCase().indexOf(t);
    if (pos >= 0) break;
  }
  if (pos < 0) {
    const norm = normalizeForSearch(raw);
    for (const t of tokens) {
      const i = norm.indexOf(t);
      if (i >= 0) {
        pos = Math.round((i * raw.length) / Math.max(1, norm.length));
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
    snippet: contextAround(raw, start, tokens[0]?.length || 0),
    line: fullLineAt(raw, start),
    char_start: Number(c.char_start || 0) + start,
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
  for (const c of chunkRows) {
    const item = chunkToItem(c, tokens);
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
    // الدرجة بتتحسب مرة واحدة لكل نتيجة قبل الترتيب: حسابها جوه المقارنة
    // كان بيعيد تقسيم نص الملف لكل مقارنة (مئات المرات للنتيجة الواحدة).
    const sc = new Map();
    for (const it of items) if (!sc.has(it.uid)) sc.set(it.uid, scoreRowV2(it, tokens, phrase));
    items.sort((a, b) => (sc.get(b.uid) || 0) - (sc.get(a.uid) || 0)
      || (Number(b.added_at) || 0) - (Number(a.added_at) || 0));
  }
  let kind = 'none';
  if (groups.length) kind = 'entity';
  else if (items.length) kind = chunkRows.length && !scored.length ? 'content' : matchLabel(items[0], tokens);
  return { items, groups, kind, tokens, filters };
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
  // العبارة كاملة: عشان "ahmed@example.com" تتطابق مع كيان مخزّن كامل
  const phrase = normalizeForSearch(text).slice(0, 40);
  const kinds = opts.kinds || null;
  const hasFilters = Object.keys(filters).length > 0;

  const finish = (scored, ents, chunks) => {
    const res = build(scored, ents, chunks, tokens, filters, opts);
    res.items = res.items.slice(0, limit);
    return res;
  };

  // سقف المرشحين بيكبر مع الـ limit المطلوب: /find ممكن يطلب ألف نتيجة،
  // وكان السقف ثابت على 40 فالملف كان بيطلع ناقص.
  const candLimit = Math.min(Math.max(40, limit * 2), 400);

  // 1) الاسم والتاجات + 2) الكيانات + 3) المحتوى
  const rankOpts = { rankV2: opts.rankV2 !== false, phrase };
  const scored0 = rank(
    await store.searchCandidates({ tokens, mode: 'all', filters, limit: candLimit }),
    tokens,
    rankOpts,
  );
  let ents = [];
  let chunks = [];
  if (tokens.length) {
    ents = await store.searchEntities({ tokens, phrase, kinds, mode: 'all', limit: candLimit, chat_id: chatScope });
    chunks = await store.searchChunks({ tokens, mode: 'all', limit: candLimit, chat_id: chatScope });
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
    const chunks2 = chunks2Raw.filter((c) => coversAllTokens(c.chunk_text, tokens));
    const scored = mergeScored(scored0, rank(more, tokens, rankOpts));
    if (scored.length || ents2.length || chunks2.length) {
      return finish(scored, ents2, chunks2);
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
    const chunks3 = chunks3Raw.filter((c) => coversAllTokens(c.chunk_text, tokens));
    const scored = mergeScored(scored0, rank(more, tokens, rankOpts));
    if (scored.length || ents3.length || chunks3.length) {
      return finish(scored, ents3, chunks3);
    }
  }

  // مفيش تطابق حقيقي: بنرجّع فاضي، والرد بيقول "مفيش نتايج".
  // قبل كده كان فيه مرحلتين بيملّوا الرد بأي حاجة من غير أي تحقق:
  //   - أول حرفين من كل كلمة (أي ملف فيه "ال" كان بيطلع)
  //   - أقرب المرشحين (آخر ٣ ملفات اتضافوا، مهما كان الكويري)
  // والاتنين هما سبب إن الرد كان بيطلع ملفات ملهاش علاقة بالسؤال.
  if (hasFilters && scored0.length) return finish(scored0, [], []);
  return { items: [], groups: [], kind: 'none', tokens, filters };
}

// كل كلمة في الكويري ليها تطابق في النص ده؟ (تطابق تام أو بادئة أو غلطة)
function coversAllTokens(text, tokens) {
  const docTokens = String(text || '').split(' ').filter(Boolean);
  if (!docTokens.length) return false;
  return tokens.every((q) => tokenScore(docTokens, q) > 0);
}
