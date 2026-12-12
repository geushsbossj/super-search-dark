// زرار الفهرسة: الضغطة لازم تلاقي كل ملف في القناة لسه ما اتقراش، وتقول
// العدد الحقيقي. قبل كده كان بيسأل "فيه نص مقصوص لسه ما اترفعش للكوربس؟" —
// يعني ملفات اتقرت خلاص — فأي ملف جديد كان خارج العدّ والرد "مفيش جديد".
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { indexNew } from '../src/core/commands.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-index-button.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const CHAT = -100999;
const OTHER = -100111;
const now = Math.floor(Date.now() / 1000);
const add = async (title, ext, size, chat = CHAT) => {
  await store.addItem({ file_id: `f${Math.random()}`, file_unique_id: `u${Math.random()}`, kind: 'document',
    title, clean_title: title, mime_type: 'application/octet-stream', size, chat_id: chat, message_id: 1, added_by: 1, added_at: now });
  const row = (await store.recent(50, {})).find((r) => r.title === title);
  store._db.raw.exec(`UPDATE items SET ext = '${ext}' WHERE uid = '${row.uid}'`);
  return row.uid;
};

const fresh = await add('ملف جديد.zip', 'zip', 5_000_000);      // ما دخلش طابور الاستخراج
const waiting = await add('مستني.zip', 'zip', 6_000_000);
const listedOne = await add('متسجل بالأسماء.zip', 'zip', 7_000_000);
const doneOne = await add('مقروء.zip', 'zip', 8_000_000);
const otherChat = await add('قناة تانية.zip', 'zip', 9_000_000, OTHER);
await store.queueExtraction([waiting]);
await store.ingestText(listedOne, { status: 'listed', text_chars: 900, extracted_at: now });
await store.ingestText(doneOne, { status: 'done', text_chars: 5000, lines: 100, extracted_at: now });
await store.queueExtraction([otherChat]);
await store.setSetting('scope_chat', String(CHAT));

const unread = await store.unreadForIndex(500, CHAT);
const uids = unread.map((r) => r.uid);
check('الزرار بيشوف الجديد اللي ما دخلش الطابور', uids.includes(fresh), JSON.stringify(uids));
check('بيشوف اللي مستني في الطابور', uids.includes(waiting));
check('بيشوف المتسجل بالأسماء بس', uids.includes(listedOne));
check('ما بيعدّش المقروء', !uids.includes(doneOne));
check('ما بيعدّش قناة تانية', !uids.includes(otherChat));
check('العدد الحقيقي = 3', unread.length === 3, String(unread.length));

// الضغطة: بتدفعهم للطابور من غير ما ترجّع المتسجل بالأسماء للتنزيل من الأول
const n = await store.nudgeForIndex([fresh, waiting, listedOne, doneOne]);
check('الضغطة لمست ٣ ملفات بس', n === 3, String(n));
check('الجديد بقى queued', (await store.getItem(fresh)).text_status === 'queued');
check('المتسجل فضل listed (مش هيتنزّل من الأول)', (await store.getItem(listedOne)).text_status === 'listed');
check('المقروء ما اتلمسش', (await store.getItem(doneOne)).text_status === 'done');

// الرد نفسه
const sent = [];
const messenger = { async sendText(chatId, text) { sent.push(text); return { ok: true }; } };
const res = await indexNew({ store, messenger }, CHAT);
check('الرد فيه العدد الحقيقي', /3 ملف/.test(sent[0] || ''), sent[0]);
check('الرد ما بيقولش مفيش جديد', !/مفيش جديد/.test(sent[0] || ''), sent[0]);
check('indexNew رجّع العدد', res.queued === 3, JSON.stringify(res));

// ولما كل حاجة اتقرت: الرد يقول كده بصراحة
await store.ingestText(fresh, { status: 'done', text_chars: 100, lines: 10, extracted_at: now });
await store.ingestText(waiting, { status: 'done', text_chars: 100, lines: 10, extracted_at: now });
await store.ingestText(listedOne, { status: 'done', text_chars: 100, lines: 10, extracted_at: now });
sent.length = 0;
const res2 = await indexNew({ store, messenger }, CHAT);
check('لما الكل مقروء: مفيش ملف جديد', res2.queued === 0 && /مفيش ملف جديد/.test(sent[0] || ''), sent[0]);

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
