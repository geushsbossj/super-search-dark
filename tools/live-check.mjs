// فحص حقيقي على تيليجرام: بيسحب التحديثات لمدة محدودة، بيفهرس أي ملف،
// وبعدين بيطبع اللي اتخزن + نتيجة بحث حقيقية. مش بيتطبع أي توكن.
import { createRuntime } from '../runner/runtime.mjs';
import { smartSearch } from '../src/core/search.js';

const SECONDS = Number(process.argv[2] || 90);
const rt = createRuntime();
const { store, log, pollLoop, requestStop } = rt;

const stats0 = await store.stats();
log(`قبل: ${stats0.total} ملف في الفهرس`);

await pollLoop({ until: Date.now() + SECONDS * 1000 });

const stats1 = await store.stats();
log(`بعد: ${stats1.total} ملف (+${stats1.total - stats0.total})`);

const latest = await store.listRecent(5);
for (const it of latest) {
  log(`ITEM ${it.uid} | ${it.kind} | ${it.title} | status=${it.status} | text=${it.text_status} | ${it.size} بايت`);
}

if (latest.length) {
  const probe = String(latest[0].clean_title || latest[0].title || '').split(/\s+/).slice(0, 2).join(' ');
  const res = await smartSearch(store, probe, { limit: 5 });
  log(`بحث عن "${probe}" → ${res.items.length} نتيجة (${res.kind})`);
  for (const r of res.items.slice(0, 3)) log(`  • ${r.uid} · ${r.title}`);
}

const jobs = await store.takeJobs(3);
log(`ملفات محتاجة استخراج نص: ${jobs.length}`);
requestStop();
process.exit(0);
