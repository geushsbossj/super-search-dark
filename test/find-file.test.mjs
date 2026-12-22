// /find لما النتايج كتير: لازم تطلع في ملف نصي واحد فيه الكل.
import { createApp } from '../src/app.js';
import { createMemoryStore } from './memory-store.mjs';
import { resultsFile } from '../src/core/commands.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const store = createMemoryStore();
const sent = [];
const messenger = {
  async sendText(chatId, text) { sent.push({ kind: 'text', chatId, text }); return { ok: true }; },
  async sendDocument(chatId, doc) { sent.push({ kind: 'doc', chatId, ...doc }); return { ok: true }; },
  async sendItem() { return { ok: true }; },
  async setWebhook() { return { ok: true }; },
};
const config = { setupCode: 'c0de', ownerId: '', allowedIds: [], allowedChannels: [], batchSize: 5, maxTicks: 50, leaseSeconds: 60, maxAttempts: 3, extractMaxChars: 1200 };
const app = createApp({ store, messenger, config, origin: 'http://x' });

const OWNER = 4242;
let id = 1;
const msg = (text, from = OWNER) => ({
  update_id: id++, message: { message_id: id, from: { id: from, first_name: 'Tariq' }, chat: { id: from, type: 'private' }, date: 1, text },
});

await app.handleUpdate(msg('/start c0de'));
check('activation works', sent.some((s) => s.text && s.text.includes('/find')));

for (let i = 0; i < 30; i += 1) {
  await store.addItem({
    kind: 'document', file_id: `f${i}`, file_unique_id: `u${i}`,
    title: `networking notes ${i}.pdf`, mime_type: 'application/pdf', size: 1000 + i,
    tags: '', chat_id: OWNER, message_id: 100 + i, added_by: OWNER,
  });
}
const all = await store.listRecent(50);
check('30 items stored', all.length === 30, String(all.length));

sent.length = 0;
await app.handleUpdate(msg('/find networking'));
const doc = sent.find((s) => s.kind === 'doc');
check('many results -> one file', Boolean(doc), JSON.stringify(sent.map((s) => s.kind)));
// الشكل اللي اتّفق عليه: رقم في رسالة، وكل التفاصيل في ملف واحد. مفيش قايمة
// في الشات، ومفيش كابشن — فالتست كان بيدوّر على «الكود:» في كل سطر وعلى
// كابشن، وده كان بيخليه أحمر وهو مش عارف السبب.
const countText = sent.find((s) => s.kind === 'text' && /نتيجة/.test(s.text || ''));
check('العدد في رسالة واحدة', Boolean(countText) && countText.text.trim() === '30 نتيجة', countText && countText.text);
if (doc) {
  const body = Buffer.from(doc.buffer).toString('utf8');
  const named = (body.match(/^\s*\d+\.\s+networking notes \d+\.pdf(?: · لسه بيتفكّ)?$/gm) || []).length;
  if (named !== 30) console.log('DEBUG head:', JSON.stringify(body.split('\n').slice(0, 6)));
  check('file holds all 30', named === 30, String(named));
  check('الملف بيقول نفس رقم الرسالة', /^30 نتيجة/.test(body), body.slice(0, 20));
  check('file names the query', body.includes('networking'), body.slice(0, 60));
  check('filename is .txt', String(doc.filename).endsWith('.txt'), doc.filename);
}
check('no short text list sent instead', !sent.some((s) => s.kind === 'text' && /لقيت/.test(s.text || '')), '');

// نتيجة واحدة برضه: الرقم في رسالة والتفاصيل في ملف. القاعدة واحدة مهما كان
// العدد — «قايمة قصيرة في الشات» مش موجودة خلاص.
sent.length = 0;
await app.handleUpdate(msg('/find notes 7'));
const oneText = sent.find((s) => s.kind === 'text' && /نتيجة/.test(s.text || ''));
const oneDocs = sent.filter((s) => s.kind === 'doc');
check('نتيجة واحدة: رقم في رسالة وملف واحد', Boolean(oneText) && oneText.text.trim() === '1 نتيجة' && oneDocs.length === 1, JSON.stringify(sent.map((s) => ({ k: s.kind, t: s.text }))));
if (oneDocs.length === 1) {
  const b = Buffer.from(oneDocs[0].buffer).toString('utf8');
  check('ملف النتيجة الواحدة فيه الاسم', /networking notes 7\.pdf/.test(b) && /^1 نتيجة/.test(b), b.slice(0, 40));
}

const fake = { items: [{ uid: 'a1', title: 'x', category: 'book', size: 2048, snippet: 'snip' }], groups: [{ kind: 'email', label: 'a@b.com', hits: [{ uid: 'a1', title: 'x', char_start: 5, snippet: 'ctx' }] }] };
const txt = resultsFile('q', fake);
check('resultsFile writes items and groups', txt.includes('a1') && txt.includes('a@b.com'), txt.slice(0, 100));

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
