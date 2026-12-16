// اللوب: كل لفة بتاخد ملف واحد (أو BATCH_SIZE) وتشغّل عليه workUnit.
// الملف ده pure: بيتكلم مع store و messenger بس.

import { workUnit } from './work.js';
import { setupWebhook, nowSeconds } from './commands.js';

export async function runTick({ store, messenger, config }) {
  const t = nowSeconds();
  await healWebhook({ store, messenger }, t);

  let processed = 0;
  let lastState = 'idle';

  for (let i = 0; i < config.batchSize; i += 1) {
    const item = await store.claimNext(t - config.leaseSeconds);
    if (!item) break;

    // ⚠️ عدّاد اللفات لحماية اللوب من ملف بيلف في التصنيف، مش عقوبة لملف
    // مستني دوره في طابور الاستخراج. الملف اللي حالته النصية 'queued'/'coverage'
    // /'listed' شغال في طابور تاني خالص (takeJobs)، وكل لفة تصنيف بتزيد عدّاده
    // لحد ما يوصل ٥٠٠ ويتعلّم فاشل وهو سليم — ده اللي عمل ١٢٠ ملف "فاشل" في
    // القناة. الملفات دي بتتعدّى من غير ما تتعلّم فاشلة.
    const waitingText = ['queued', 'coverage', 'listed'].includes(String(item.text_status || ''));
    if (item.ticks > config.maxTicks && !waitingText) {
      await store.finishItem(item.id, {
        status: 'failed',
        error: `تجاوز حد اللفات (${config.maxTicks})`,
      });
      lastState = 'failed';
      continue;
    }

    let out;
    try {
      out = await workUnit(toWorkItem(item), { store, config, now: nowSeconds() });
    } catch (err) {
      const attempts = (item.attempts || 0) + 1;
      const message = String(err?.message || err).slice(0, 500);
      const failed = attempts >= config.maxAttempts;
      await store.finishItem(item.id, {
        status: failed ? 'failed' : 'pending',
        attempts,
        error: message,
      });
      await store.setSetting('last_error', `${item.uid}: ${message}`.slice(0, 300));
      lastState = failed ? 'failed' : 'retry';
      // بنوقف الباتش عند أول خطأ، عشان ما نضربش حد الاستعلامات في اللفة
      break;
    }

    if (out && out.done === false) {
      // الشغلة لسه مخلصتش: بنسجل مكانها ونكمل اللفة الجاية
      await store.finishItem(item.id, {
        status: 'pending',
        cursor: JSON.stringify(out.cursor ?? null),
      });
      lastState = 'progress';
      processed += 1;
      continue;
    }

    await store.finishItem(item.id, {
      status: 'done',
      result: JSON.stringify(out?.result ?? null),
      attempts: 0,
    });
    lastState = 'done';
    processed += 1;
  }

  await store.setSetting('last_tick_at', t);
  await store.setSetting('last_tick', processed ? lastState : 'idle');
  return { processed, state: processed ? lastState : 'idle' };
}

function toWorkItem(row) {
  let cursor = null;
  if (row.cursor) {
    try {
      cursor = JSON.parse(row.cursor);
    } catch {
      cursor = null;
    }
  }
  return { ...row, cursor };
}

// لو الويبهوك اتلغى أو باظ، اللوب بيرجّعه كل 6 ساعات
async function healWebhook({ store, messenger }, t) {
  const hookUrl = await store.getSetting('webhook_url');
  if (!hookUrl) return;
  const secret = await store.getSetting('webhook_secret');
  if (!secret) return;
  const lastHeal = Number(await store.getSetting('last_heal')) || 0;
  if (t - lastHeal < 6 * 3600) return;
  const r = await messenger.setWebhook(hookUrl, secret);
  if (r.ok) await store.setSetting('last_heal', t);
}

export { setupWebhook };
