// الكلمة اللي المستخدم كتبها هي اللي تطلع الأول، والكلمة القريبة منها ما
// تخفّفهاش. طارق: "لو بحثت عن طماطمايه تجيبلي طماطمايه، مش طماطم وموز وخيار
// ومحسن وحسن وحسين". وكل نتيجة لازم يكون معاها اسم ملفها والسطر.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { normalizeForSearch } from '../src/core/normalize.js';
import { smartSearch } from '../src/core/search.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-search-exact.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const now = Math.floor(Date.now() / 1000);

const add = async (title, chunks = [], ageDays = 5) => {
  await store.addItem({ file_id: `f-${title}`, file_unique_id: `u-${title}`, kind: 'document', title,
    clean_title: title, mime_type: 'application/pdf', ext: 'pdf', size: 1000,
    chat_id: -100777, message_id: 1, added_by: 1, added_at: now - Math.round(ageDays * 86400) });
  const row = store._db.raw.prepare('SELECT uid FROM items WHERE title = ?').get(title);
  const list = chunks.map((t, k) => ({ ord: k, char_start: k * 60, text: t, search_text: normalizeForSearch(t) }));
  await store.ingestText(row.uid, { text_status: 'done', text_chars: chunks.join(' ').length,
    lines: Math.max(1, list.length), extracted_at: now, text_excerpt: chunks.join(' ').slice(0, 1200),
    search_text: normalizeForSearch(title), chunks: list });
  return String(row.uid);
};

await add('كورس طماطمايه الزراعة المكثفة', ['طماطمايه في الصوب', 'طماطمايه ري بالتنقيط'], 20);
await add('طماطم وموز وخيار', ['طماطم طازة من السوق', 'موز وخيار'], 10);
await add('محسن وحسن وحسين', ['محسن حسن حسين أسماء'], 5);
await add('كورس البطاطس', ['بطاطس تقاوي'], 30);

const q = (text) => smartSearch(store, text, { limit: 10, filters: { chat_id: -100777 }, answerLimit: 5 });
const titles = (r) => (r.items || []).map((x) => x.clean_title || x.title);

let r = await q('طماطمايه');
check('طماطمايه: الملف بتاعها الأول', titles(r)[0] === 'كورس طماطمايه الزراعة المكثفة', JSON.stringify(titles(r)));
check('طماطمايه: ملف الطماطم العادي مش فوقها', !titles(r).slice(0, 1).includes('طماطم وموز وخيار'), JSON.stringify(titles(r)));
check('طماطمايه: الأسماء القريبة مش نتيجة', !titles(r).includes('محسن وحسن وحسين'), JSON.stringify(titles(r)));
check('طماطمايه: مفيش ملف مالوش علاقة', !titles(r).includes('كورس البطاطس'), JSON.stringify(titles(r)));

r = await q('طماطم');
check('طماطم: ملفها الأول', titles(r)[0] === 'طماطم وموز وخيار', JSON.stringify(titles(r)));
check('طماطم: مفيش حشو من بره الموضوع', !titles(r).includes('محسن وحسن وحسين') && !titles(r).includes('كورس البطاطس'), JSON.stringify(titles(r)));

r = await q('طماطمايه');
const withLine = (r.items || []).filter((x) => (x.snippet || x.line) && (x.clean_title || x.title));
check('كل نتيجة معاها اسم وسطر', withLine.length === (r.items || []).length && withLine.length > 0, JSON.stringify((r.items || []).map((x) => ({ t: x.clean_title, s: !!x.snippet }))));

r = await q('زبرجدقمر');
check('كلمة مش موجودة: مفيش نتيجة خالص', (r.items || []).length === 0, JSON.stringify(titles(r)));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
