// إدارة المالكين من جوه البوت: زيادة بالآيدي الرقمي، وشيل في ثانية،
// والحساب الأصلي ما بيتشالش. ويوزرنيم ما بيتحولش لآيدي.
import { readFileSync, rmSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-owner-admin.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const sent = [];
const messenger = {
  async sendText(chatId, text) { sent.push({ to: chatId, text: String(text) }); return { ok: true }; },
  async sendDocument() { return { ok: true }; },
  async sendItem() { return { ok: true }; },
  async setWebhook() { return { ok: true }; },
};
const config = { setupCode: 'c0de', ownerId: '', allowedIds: [], allowedChannels: [], batchSize: 5, maxTicks: 50, leaseSeconds: 60, maxAttempts: 3, extractMaxChars: 1200 };
const app = createApp({ store, messenger, config, origin: 'http://x' });
const OWNER = 777, FRIEND = 5150001;
let id = 1;
const msg = (text, from = OWNER) => ({ update_id: id++, message: { message_id: id, from: { id: from, first_name: 'T' }, chat: { id: from, type: 'private' }, date: 1, text } });

await app.handleUpdate(msg('/start c0de'));
check('المالك اتفعّل', String(await store.getSetting('owner_id')) === String(OWNER));

// الصديق قبل الإضافة: صمت
sent.length = 0;
await app.handleUpdate(msg('/ping', FRIEND));
check('قبل الإضافة: صمت', sent.length === 0, JSON.stringify(sent));

sent.length = 0;
await app.handleUpdate(msg(`/owner add ${FRIEND}`));
check('اتضاف كمالك', (await store.getOwners()).includes(String(FRIEND)), JSON.stringify(await store.getOwners()));
check('الرد فيه العدد', /2/.test(sent.map((m) => m.text || '').join(' ')), sent.map((m) => m.text || '').join(' ').slice(0, 120));

sent.length = 0;
await app.handleUpdate(msg('/ping', FRIEND));
check('بعد الإضافة: بيرد عليه', sent.length === 1 && /شغال/.test(sent[0].text), JSON.stringify(sent));

// يوزرنيم مرفوض
sent.length = 0;
await app.handleUpdate(msg('/owner add @modymagdy234'));
check('اليوزرنيم ما اتحولش لآيدي', !(await store.getOwners()).includes('@modymagdy234'), JSON.stringify(await store.getOwners()));
check('الرد بيقول آيدي رقمي', /آيدي رقمي/.test(sent.map((m) => m.text || '').join(' ')));

// الشيل
sent.length = 0;
await app.handleUpdate(msg(`/owner del ${FRIEND}`));
check('اتشال', !(await store.getOwners()).includes(String(FRIEND)), JSON.stringify(await store.getOwners()));
sent.length = 0;
await app.handleUpdate(msg('/ping', FRIEND));
check('بعد الشيل: صمت تاني', sent.length === 0, JSON.stringify(sent));

// الحساب الأصلي محمي
sent.length = 0;
await app.handleUpdate(msg(`/owner del ${OWNER}`));
check('الأصلي ما اتشالش', (await store.getOwners()).includes(String(OWNER)), JSON.stringify(await store.getOwners()));
check('الرد بيشرح السبب', /الأصلي/.test(sent.map((m) => m.text || '').join(' ')));

// القايمة
sent.length = 0;
await app.handleUpdate(msg('/owner'));
check('القايمة فيها المالك', sent.map((m) => m.text || '').join(' ').includes(String(OWNER)));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
