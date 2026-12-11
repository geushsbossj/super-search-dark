// صلة نتايج البحث: النتيجة اللي ليها علاقة باللي اتكتب، مش أي ملف فيه كلمة.
//
// اللي بيتقاس هنا:
//   - الكلمة النادرة هي اللي بتحكم على النتيجة، والكلمة العامة (كورس، دبلومة)
//     لوحدها مش بتخلي الملف نتيجة.
//   - ذكر الكلمة مرة واحدة جوّه ملف كبير دليل ضعيف: مش بيطلع فوق مطابقة الاسم.
//   - مفيش مطابقة حقيقية = مفيش نتايج (مش أي حاجة).
//   - الحداثة بتفصل في التعادل، مش بتغلب مطابقة اسم قديمة.
//   - الرد قايمة مرتبة محدودة، مش كل اللي طابق.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { normalizeForSearch } from '../src/core/normalize.js';
import { smartSearch } from '../src/core/search.js';

let pass = 0, fail = 0;
const bad = [];
const check = (n, ok, x = '') => {
  if (ok) { pass += 1; console.log(`  PASS  ${n}`); } else { fail += 1; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); }
};

const DB = '/tmp/reven-search-relevance.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const now = Math.floor(Date.now() / 1000);

// ملف = الاسم + مقاطع المحتوى (زي ما مسار الاستخراج بيعمل: search_text من
// الاسم، والمحتوى في المقاطع).
const add = async (title, chunks = [], ageDays = 5) => {
  await store.addItem({
    file_id: `f-${title}`, file_unique_id: `u-${title}`, kind: 'document', title,
    clean_title: title, mime_type: 'application/pdf', ext: 'pdf', size: 1000,
    chat_id: -100999, message_id: 1, added_by: 1, added_at: now - Math.round(ageDays * 86400),
  });
  const row = store._db.raw.prepare('SELECT uid FROM items WHERE title = ?').get(title);
  const list = chunks.map((t, k) => ({ ord: k, char_start: k * 60, text: t, search_text: normalizeForSearch(t) }));
  await store.ingestText(row.uid, {
    text_status: 'done', text_chars: chunks.join(' ').length, lines: Math.max(1, list.length),
    extracted_at: now, text_excerpt: chunks.join(' ').slice(0, 1200),
    search_text: normalizeForSearch(title), chunks: list,
  });
  return String(row.uid);
};

const uid = new Map();
uid.set('سيلز', await add('كورس السيلز الاحترافي - أحمد السرافي', ['سيلز فن البيع', 'سيلز الاعتراضات'], 40));
uid.set('تسويق', await add('دبلومة التسويق الرقمي 2026', ['تسويق رقمي إعلانات'], 30));
uid.set('بايثون', await add('بايثون من الصفر للاحتراف', ['بايثون متغيرات ودوال'], 20));
uid.set('انجليزي', await add('كورس الإنجليزية محادثة', ['انجليزي محادثة'], 10));
uid.set('اكسل', await add('كورس الاكسل من الصفر', ['اكسل معادلات'], 8));
uid.set('شبكات', await add('كورس الشبكات CCNA كامل', ['شبكات راوتر سويتش'], 6));
uid.set('مونتاج', await add('كورس المونتاج على بريمير برو', ['مونتاج بريمير'], 4));
// ملف محتواه فيه كلمة البحث مرة واحدة بس (دليل ضعيف)
uid.set('دليل', await add('دليل القناة الشامل', ['روابط الكورسات', 'قائمة الدروس', 'بايثون مذكور هنا مرة واحدة', 'تسويق وشبكات'], 2));
// ملف محتواه كله عن الموضوع بس اسمه مالوش علاقة (دليل قوي)
uid.set('كتاب', await add('كتاب التسويق الشامل', ['سيلز فن البيع', 'سيلز الاعتراضات', 'سيلز الإغلاق', 'سيلز المتابعة'], 3));
// ملف جديد جدًا ملهوش علاقة: الحداثة ما تعلّيش شأنه
uid.set('جديد', await add('كورس جديد 2026', ['تسويق'], 0));

const q = (text, opts = {}) => smartSearch(store, text, { limit: 10, filters: { chat_id: -100999 }, answerLimit: 5, ...opts });
const titles = (r) => (r.items || []).map((x) => x.clean_title || x.title);

// ── الكلمة النادرة بتحكم ──
let r = await q('سيلز');
check('الكلمة النادرة تجيب الملف بتاعها الأول', titles(r)[0] === 'كورس السيلز الاحترافي - أحمد السرافي', JSON.stringify(titles(r)));
check('وملف محتواه كله عن الموضوع يبان بعد مطابقة الاسم', titles(r).includes('كتاب التسويق الشامل'), JSON.stringify(titles(r)));
check('وملف فيه الكلمة مرة واحدة ما يطلعش', !titles(r).includes('دليل القناة الشامل'), JSON.stringify(titles(r)));

// ── الكلمة العامة لوحدها مش نتيجة ──
r = await q('كورس تسويق');
check('كورس + تسويق: نتايج عن التسويق', titles(r).length > 0 && /التسويق/.test(titles(r)[0]), JSON.stringify(titles(r)));
check('ومفيش ملف فيه "كورس" بس', !titles(r).includes('كورس الإنجليزية محادثة'), JSON.stringify(titles(r)));

// ── مطابقة عميقة واحدة مش دليل ──
r = await q('بايثون');
check('بايثون: الملف بتاعها الأول', titles(r)[0] === 'بايثون من الصفر للاحتراف', JSON.stringify(titles(r)));
check('والملف اللي فيه ذكر عابر ما يطلعش', !titles(r).includes('دليل القناة الشامل'), JSON.stringify(titles(r)));

// ── مفيش مطابقة = مفيش نتايج ──
r = await q('فيزياء نووية');
check('كويري ملهاش علاقة: مفيش نتايج', titles(r).length === 0, JSON.stringify(titles(r)));
r = await q('ساب');
check('جزء من كلمة مش مطابقة', titles(r).length === 0, JSON.stringify(titles(r)));

// ── الحداثة مش بتغلب مطابقة الاسم ──
r = await q('بايثون');
check('ملف جديد ملهوش علاقة ما يسبقش مطابقة اسم قديمة', titles(r)[0] === 'بايثون من الصفر للاحتراف', JSON.stringify(titles(r)));

// ── الرد محدود ──
r = await q('تسويق');
check('الرد محدود بخمسة على الأكتر', titles(r).length <= 5, String(titles(r).length));

// ── الاسم نفسه لسه بيغلب ──
r = await q('كورس المونتاج على بريمير برو');
check('اسم الملف نفسه الأول', titles(r)[0] === 'كورس المونتاج على بريمير برو', JSON.stringify(titles(r)));

// ── الغلطة الإملائية لسه شغالة ──
r = await q('بايثن');
check('غلطة حرف واحد لسه بتلاقي الملف', titles(r)[0] === 'بايثون من الصفر للاحتراف', JSON.stringify(titles(r)));

// ── الملف الكامل بيرجع أكتر من الرد ──
r = await q('تسويق', { answerLimit: 1, fileLimit: 50 });
check('الملف المرفق بياخد الترتيب الكامل', (r.fileItems || []).length >= (r.items || []).length, `${(r.fileItems || []).length} vs ${(r.items || []).length}`);

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
