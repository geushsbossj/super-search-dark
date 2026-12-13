import { readFileSync, rmSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { smartSearch } from '../src/core/search.js';
import { applyExtractedText } from '../src/core/extract.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-node-test.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const sent = [];
const messenger = {
  async sendText(chatId, text) { sent.push({ kind: 'text', text }); return { ok: true }; },
  // الرد بقى: العدد في الرسالة والتفاصيل في ملف. فبنفكّ الملف ونحفظ نصه
  // عشان الاختبارات تقرا اللي المستخدم بيقراه فعلاً.
  async sendDocument(chatId, doc) { sent.push({ kind: 'doc', ...doc, text: new TextDecoder().decode(doc.buffer) }); return { ok: true }; },
  async sendItem() { return { ok: true }; },
  async setWebhook() { return { ok: true }; },
};
const config = { setupCode: 'c0de', ownerId: '', allowedIds: [], allowedChannels: [], batchSize: 5, maxTicks: 50, leaseSeconds: 60, maxAttempts: 3, extractMaxChars: 1200 };
const app = createApp({ store, messenger, config, origin: 'http://x' });

const OWNER = 777;
let id = 1;
const msg = (text, from = OWNER) => ({ update_id: id++, message: { message_id: id, from: { id: from, first_name: 'T' }, chat: { id: from, type: 'private' }, date: 1, text } });

await app.handleUpdate(msg('/start c0de'));
check('activation records owner', String(await store.getSetting('owner_id')) === String(OWNER));

await app.handleUpdate(msg('/start c0de', 888));
const owners = await store.getOwners();
check('second account enrols with same code', owners.includes('777') && owners.includes('888'), JSON.stringify(owners));

sent.length = 0;
await app.handleUpdate(msg('/list', 999));
check('stranger gets silence', sent.length === 0, JSON.stringify(sent));

await app.handleUpdate({ update_id: id++, message: { message_id: id, from: { id: OWNER, first_name: 'T' }, chat: { id: OWNER, type: 'private' }, date: 1,
  document: { file_id: 'FILE1', file_unique_id: 'U1', file_name: 'networks 2024.pdf', mime_type: 'application/pdf', file_size: 5000 } } });
const items = await store.listRecent(10);
check('file stored in sqlite', items.length === 1, JSON.stringify(items.map((i) => i.uid)));
const uid = items[0].uid;

const applied = applyExtractedText(items[0], 'chapter one about routers and TCP, contact ahmed@example.com or 01012345678, server 192.168.1.9 and cookie session=abc123; theme=dark. leaked dump: mona|Hunter2x and ali;Qwerty77', 1200);
await store.ingestText(uid, { ...applied, extracted_at: 1 });
const after = await store.getItem(uid);
check('text stored', after.text_status === 'done' && after.text_chars > 20, JSON.stringify({ s: after.text_status, c: after.text_chars }));

const r1 = await smartSearch(store, 'routers', { limit: 10 });
check('name search returns a hit (local path)', r1.items.length >= 1, JSON.stringify(r1.kind));
const r2 = await smartSearch(store, 'ahmed@example.com', { limit: 10 });
check('email search returns a hit', r2.groups.length + r2.items.length >= 1, JSON.stringify({ g: r2.groups.length, i: r2.items.length, k: r2.kind }));
const r3 = await smartSearch(store, '192.168.1.9', { limit: 10, kinds: ['ip'] });
check('IP search (typed) returns a hit', r3.groups.length + r3.items.length >= 1, JSON.stringify(r3.kind));
const r4 = await smartSearch(store, 'routrs', { limit: 10 });
check('typo search still returns something', r4.items.length >= 1, JSON.stringify(r4.kind));
const r5 = await smartSearch(store, 'session=abc123', { limit: 10, kinds: ['cookie'] });
check('cookie search returns a hit', r5.groups.length + r5.items.length >= 1, JSON.stringify(r5.kind));

const r6 = await smartSearch(store, 'Hunter2x', { limit: 10, kinds: ['password'] });
check('password exact search returns a hit', r6.groups.length + r6.items.length >= 1, JSON.stringify(r6.kind));
const r7 = await smartSearch(store, 'Hunter2', { limit: 10, kinds: ['password'] });
check('password prefix search returns a hit', r7.groups.length + r7.items.length >= 1, JSON.stringify(r7.kind));
const r8 = await smartSearch(store, 'mona|Hunter2x', { limit: 10, kinds: ['password'] });
check('user:pass pair search returns a hit', r8.groups.length + r8.items.length >= 1, JSON.stringify(r8.kind));
sent.length = 0;
await app.handleUpdate(msg('/pass Hunter2x'));
check('/pass replies with the password kind', sent.length > 0 && !/مفيش/.test(sent.map((x) => x.text).join(' ')), JSON.stringify(sent.map((x) => x.text?.slice(0, 40))));
check('كل بحث بيبدأ برد فوري', sent.length >= 2 && /بفتّش/.test(String(sent[0].text)), JSON.stringify(sent[0]?.text?.slice(0, 40)));
// العقد: السطر كامل زي ما هو في الملف، والباسورد جزء منه — مفيش تعمية في نتيجة البحث
const passText = sent.map((x) => String(x.text || '')).join('\n');
check('/pass بيجيب السطر كامل بالباسورد زي ما هو في الملف', passText.includes('mona|Hunter2x'), JSON.stringify(passText.slice(0, 120)));

const st = await store.stats();
check('stats work', st.total === 1, JSON.stringify(st));

sent.length = 0;
await app.handleUpdate(msg('/s routers'));
check('/s replies with the file name', sent.some((s) => String(s.text || '').includes('networks 2024')), JSON.stringify(sent.map((s) => s.kind)));
sent.length = 0;
await app.handleUpdate(msg('/ip 192.168.1.9'));
check('/ip replies', sent.length > 0 && !/مفيش/.test(sent.map((x) => x.text).join(' ')), JSON.stringify(sent.map((x) => x.text?.slice(0, 40))));
sent.length = 0;
await app.handleUpdate(msg('routers'));
check('free text searches too', sent.length > 0, JSON.stringify(sent.map((s) => s.kind)));
sent.length = 0;
await app.handleUpdate(msg('/help'));
check('/help lists the typed commands', ['/s', '/domain', '/user', '/email', '/phone', '/ip', '/cookie', '/pass'].every((c) => sent[0].text.includes(c)), sent[0]?.text?.slice(0, 80));

// ── ملف أكبر من حد تيليجرام: البوت بيقوله صريح ──
sent.length = 0;
await app.handleUpdate({ update_id: id++, message: { message_id: id, from: { id: OWNER, first_name: 'T' }, chat: { id: OWNER, type: 'private' }, date: 1,
  document: { file_id: 'FILEBIG', file_unique_id: 'UBIG', file_name: 'huge corpus.rar', mime_type: 'application/x-rar-compressed', file_size: 25 * 1024 * 1024 } } });
const bigText = sent.map((x) => String(x.text || '')).join('\n');
check('الملف الكبير بيتبعت معاه تحذير الحجم', /20 ميجا/.test(bigText), bigText.slice(0, 200));
check('التحذير بيقول إن البحث جواه مش شغال', /مش هيشتغل/.test(bigText), bigText.slice(0, 200));

// ── المقتطف: لازم يبان الكلام اللي جوه الملف وموضعه ──
sent.length = 0;
await app.handleUpdate(msg('/s routers'));
const snippetText = sent.map((x) => String(x.text || x.caption || '')).filter((t) => !t.startsWith('بفتّش')).join('\n');
check('النتيجة فيها اسم الملف وسياق الكلمة', /networks 2024/.test(snippetText) && /routers|TCP/.test(snippetText), snippetText.slice(0, 200));
check('السطر كامل من غير موضع ولا قص', !/عند الحرف|…/.test(snippetText), snippetText.slice(0, 200));
check('المقتطف فيه كلام الملف نفسه', /routers|TCP/.test(snippetText), snippetText.slice(0, 200));
await app.handleUpdate({ update_id: id++, message: { message_id: id, from: { id: OWNER, first_name: 'T' }, chat: { id: OWNER, type: 'private' }, date: 1,
  document: { file_id: 'FILE2', file_unique_id: 'U2', file_name: 'routers plan 2025.pdf', mime_type: 'application/pdf', file_size: 9000 } } });
sent.length = 0;
await app.handleUpdate(msg('/s routers'));
const queuedText = sent.map((x) => String(x.text || x.caption || '')).join('\n');
check('الملف اللي ما اتفكّش بيقول إنه لسه بيتفكّ', /لسه بيتفكّ/.test(queuedText), queuedText.slice(0, 300));

// ── العدّ الحقيقي: القايمة المقصوصة ما تقولش إنها كاملة ──
const { searchAndReply } = await import('../src/core/commands.js');
const exactCount = await store.countMatches({ tokens: ['routers'] });
check('countMatches بترجّع عدد صحيح', exactCount >= 1, String(exactCount));
const zeroCount = await store.countMatches({ tokens: ['zzzznotfound'] });
check('countMatches صفر لما مفيش مطابقة', zeroCount === 0, String(zeroCount));
// الرد بقى قايمة مرتبة (أحسن شوية)، مش إعلان عن عدد مطابقات الفهرس:
// الرقم القديم (countMatches) كان بيوصل ٥٠٠ والرد مش بيعرضهم، فالمستخدم
// كان بيقرا رقم مابيشوفهش. الرد دلوقتي بيعرض اللي عدّى حكم الصلة بس.
const capped = { ...store, countMatches: async () => 500 };
sent.length = 0;
await searchAndReply({ store: capped, messenger, chatId: OWNER }, 'routers', null);
const cappedText = sent.map((x) => String(x.text || x.caption || '')).join('\n');
check('الرد عدد حقيقي مش سقف الفهرس', /\d+ نتيجة/.test(cappedText) && !/500/.test(cappedText), cappedText.slice(0, 120));
check('القايمة المقصوصة ما بتقولش "كلها في الملف"', !/كلها في الملف/.test(cappedText), cappedText.slice(0, 120));
sent.length = 0;
await searchAndReply({ store, messenger, chatId: OWNER }, 'routers', null);
const fullText = sent.map((x) => String(x.text || '')).join('\n');
check('لما العدد صغير ما فيش تحذير قص', !/أول |الباقي في الملف/.test(fullText), fullText.slice(0, 120));

// ── أصحاب من الإعدادات: أول رسالة بتشتغل من غير /start ──
const DB2 = '/tmp/reven-node-test2.db';
rmSync(DB2, { force: true });
const store2 = createSqliteStore(DB2);
ensureSchema(store2._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const sent2 = [];
const messenger2 = {
  async sendText(chatId, text) { sent2.push({ kind: 'text', text }); return { ok: true }; },
  async sendDocument(chatId, doc) { sent2.push({ kind: 'doc', ...doc, text: new TextDecoder().decode(doc.buffer) }); return { ok: true }; },
  async sendItem() { return { ok: true }; },
  async setWebhook() { return { ok: true }; },
};
const config2 = { ...config, ownerId: '', allowedIds: ['6395959697'], setupCode: 'reven-8k2p4x9q' };
const app2 = createApp({ store: store2, messenger: messenger2, config: config2, origin: 'http://x' });
const HIS = 6395959697;
let id2 = 9000;
const msg2 = (text, from = HIS) => ({ update_id: id2++, message: { message_id: id2, from: { id: from, first_name: 'T' }, chat: { id: from, type: 'private' }, date: 1, text } });

await app2.handleUpdate(msg2('/help'));
check('صاحب من الإعدادات بيرد عليه من غير /start', sent2.length > 0 && !/مش على القايمة/.test(String(sent2[0].text)), JSON.stringify(sent2[0]?.text?.slice(0, 60)));
check('رد /help فيه الأوامر', /\/pass/.test(String(sent2[0]?.text)), JSON.stringify(sent2[0]?.text?.slice(0, 60)));
sent2.length = 0;
await app2.handleUpdate(msg2('/s 3alamecom.com'));
check('بحث فاضي بيرد برد فوري + مفيش نتايج', sent2.length >= 2 && /بفتّش/.test(String(sent2[0].text)) && /مفيش/.test(String(sent2[1].text)), JSON.stringify(sent2.map((x) => x.text?.slice(0, 30))));
sent2.length = 0;
await app2.handleUpdate(msg2('/s'));
check('أمر من غير كلمة بيرد بشرح', sent2.length === 1 && /محتاج كلمة/.test(String(sent2[0].text)), JSON.stringify(sent2[0]?.text?.slice(0, 50)));
sent2.length = 0;
await app2.handleUpdate(msg2('/help', 555000111));
check('غريب لسه مرفوض في صمت', sent2.length === 0, JSON.stringify(sent2.map((x) => x.text?.slice(0, 30))));
const owners2 = await store2.getOwners();
check('صاحب الإعدادات اتسجل', owners2.map(String).includes(String(HIS)), JSON.stringify(owners2));
rmSync(DB2, { force: true });

// ⚠️ الرقم اللي بيتقال للمالك ما بينزلش: إعادة قراءة أرشيف بترجّع شريحة
// تانية وبتطلع سطور أقل، والرقم كان بينزل معاها من غير ما حاجة تضيع.
const beforeLines = Number((await store.getItem(uid)).lines || 0);
await store.ingestText(uid, { lines: Math.max(1, Math.floor(beforeLines / 3)), extracted_at: 2 });
const afterSmaller = Number((await store.getItem(uid)).lines || 0);
check('قراءة أصغر ما بتنزّلش رقم الملف', afterSmaller === beforeLines, `${afterSmaller} vs ${beforeLines}`);
await store.ingestText(uid, { lines: beforeLines * 2, extracted_at: 3 });
const afterBigger = Number((await store.getItem(uid)).lines || 0);
check('قراءة أكبر بترفع الرقم', afterBigger === beforeLines * 2, `${afterBigger} vs ${beforeLines * 2}`);

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
