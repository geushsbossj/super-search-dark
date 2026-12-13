// الخمس حاجات اللي طلبها صاحب الفهرس للبحث، كل واحدة باسمها كاختبار بيفشل
// لو رجعت زي ما كانت. القاعدة: الاختبار بيوصف اللي المستخدم بيشوفه، مش
// اللي الكود بيعمله من جوه.
import { rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCorpus } from '../runner/corpus.mjs';
import { searchAndReply } from '../src/core/commands.js';
import { findNone } from '../src/core/text.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const work = join(tmpdir(), `reven-contract-${process.pid}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// ── ١) الكلمة بالظبط الأول، ومش مخففة بكلمة تانية ──
{
  const dir = join(work, 'c1');
  mkdirSync(dir, { recursive: true });
  const c = createCorpus({ dir, upload: async (n) => ({ asset: n, bytes: 1 }), manifest: [], log: () => {} });
  await c.add('uid-tomato-paste', 'كورس طماطمايه الزراعة المكثفة\nدرس أول\nدرس تاني');
  await c.add('uid-tomato', 'طماطم وموز وخيار\nسطر تاني');
  await c.add('uid-names', 'محسن وحسن وحسين\nسطر تاني');
  await c.add('uid-potato', 'كورس البطاطس\nسطر تاني');
  const top = c.search(['طماطمايه'], { limit: 5 })[0];
  check('الكلمة بالظبط الأول ومش مخففة', top && top.uid === 'uid-tomato-paste', JSON.stringify(top && top.uid));
  const second = c.search(['طماطم'], { limit: 5 });
  check('طماطم مش بترجّع طماطمايه كأول نتيجة', second[0] && second[0].uid === 'uid-tomato', JSON.stringify(second[0] && second[0].uid));
  check('الفهرس كله بيتدور: كل القطع اتفتحت', c._segments.length >= 1, String(c._segments.length));
}

// ── مساعدات: كوربس بيرصد الترتيب، وستور/ماسنجر مزيّفين ──
const fakeCorpus = (hits = []) => {
  const calls = [];
  return {
    calls,
    async ensurePiecesFor(tokens) { calls.push(['ensure', tokens.join(' ')]); return { opened: 2, candidates: 2 }; },
    search(tokens) { calls.push(['search', tokens.join(' ')]); return hits; },
  };
};
const fakeStore = (corpus) => ({
  corpus,
  async getSetting() { return null; },
  async log() { return true; },
});
const fakeMessenger = () => {
  const texts = []; const docs = []; let seq = [];
  return {
    texts, docs, seq,
    async sendText(_c, t) { texts.push(t); seq.push(['text', t]); return { ok: true }; },
    async sendDocument(_c, d) { docs.push(d); seq.push(['doc', d.filename]); return { ok: true }; },
  };
};
const fakeSearch = (items) => async () => ({
  items, groups: [], fileItems: items, tokens: ['طماطمايه'], weights: null,
});

// ── ٢) البحث بيفتح القطع قبل ما يدوّر، مش بعد ──
{
  const corpus = fakeCorpus([{ uid: 'u1', title: 'كورس طماطمايه', lineno: 1, line: 'كورس طماطمايه الزراعة المكثفة', score: 9 }]);
  const messenger = fakeMessenger();
  await searchAndReply({ store: fakeStore(corpus), messenger, chatId: 1, search: fakeSearch([{ uid: 'u1', title: 'كورس طماطمايه' }]) }, 'طماطمايه');
  check('الفهرس كله بيتدور قبل الرد', corpus.calls.length === 2 && corpus.calls[0][0] === 'ensure' && corpus.calls[1][0] === 'search', JSON.stringify(corpus.calls));
}

// ── ٣) كل نتيجة معاها اسم الملف والسطر ──
{
  const corpus = fakeCorpus([{ uid: 'u1', title: 'كورس طماطمايه', lineno: 7, line: 'كورس طماطمايه الزراعة المكثفة', score: 9 }]);
  const messenger = fakeMessenger();
  await searchAndReply({ store: fakeStore(corpus), messenger, chatId: 1, search: fakeSearch([{ uid: 'u1', title: 'كورس طماطمايه' }]) }, 'طماطمايه');
  const body = messenger.docs[0] ? new TextDecoder().decode(messenger.docs[0].buffer) : '';
  check('الملف فيه اسم الملف', body.includes('كورس طماطمايه'), body.slice(0, 120));
  check('الملف فيه السطر المطابق', body.includes('الزراعة المكثفة'), body.slice(0, 200));
  check('الملف فيه رقم السطر', body.includes('7'), body.slice(0, 200));
}

// ── ٤) مفيش حشو: صفر نتيجة = مفيش نتيجة، ومفيش ملف ──
{
  const corpus = fakeCorpus([]);
  const messenger = fakeMessenger();
  const res = await searchAndReply({ store: fakeStore(corpus), messenger, chatId: 1, search: fakeSearch([]) }, 'زبرجدقمر');
  // الرسالة الأولى هي "بفتّش…" (إثبات إن البوت سمع)، والرد هو اللي بعده
  const noneTexts = messenger.texts.filter((t) => t.includes('مفيش نتيجة'));
  check('صفر نتيجة بيرد مفيش نتيجة', noneTexts.length === 1, JSON.stringify(messenger.texts));
  check('صفر نتيجة مفيش ملف', messenger.docs.length === 0 && res.total === 0, JSON.stringify(res));
  check('نص مفيش نتيجة نفسه فيه الكلمة', findNone('زبرجدقمر').includes('مفيش نتيجة'), findNone('زبرجدقمر'));
}

// ── ٥) الرد = العدد + ملف واحد بس، مفيش أي رسالة تانية ──
{
  const corpus = fakeCorpus([{ uid: 'u1', title: 'كورس طماطمايه', lineno: 1, line: 'كورس طماطمايه', score: 9 }]);
  const messenger = fakeMessenger();
  const items = Array.from({ length: 7 }, (_, i) => ({ uid: `u${i}`, title: `ملف ${i}` }));
  const res = await searchAndReply({ store: fakeStore(corpus), messenger, chatId: 1, search: fakeSearch(items) }, 'طماطمايه');
  // رسالة واحدة فيها العدد + البحث الجاري = رسالتين، بس واحدة منهم هي الرد
  const resultTexts = messenger.texts.filter((t) => /\d+ نتيجة$/.test(t));
  check('الرد رسالة واحدة فيها العدد بس', resultTexts.length === 1 && resultTexts[0] === '7 نتيجة', JSON.stringify(messenger.texts));
  check('ملف واحد بس', messenger.docs.length === 1, String(messenger.docs.length));
  check('الملف من غير كابشن', messenger.docs[0] && !messenger.docs[0].caption, JSON.stringify(messenger.docs[0] && messenger.docs[0].caption));
  check('مفيش سطر "وفيه كذا نتيجة كمان"', !messenger.texts.some((t) => t.includes('كمان')), JSON.stringify(messenger.texts));
  check('الملف امتداده txt', messenger.docs[0] && messenger.docs[0].filename.endsWith('.txt'), messenger.docs[0] && messenger.docs[0].filename);
  check('الرد بيرجّع العدد', res.total === 7 && res.file === true, JSON.stringify(res));
}

rmSync(work, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
