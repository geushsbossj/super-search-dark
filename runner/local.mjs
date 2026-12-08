#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════
//  runner محلي — نفس البوت، على جهازك، من غير أي استضافة ومن غير فلوس.
//
//  بيشتغل على: ويندوز / لينكس / ماك / أندرويد بـ Termux.
//  محتاج Node 22.5 أو أحدث بس (node:sqlite جواه). مفيش أي مكتبة.
//
//  الأوضاع:
//    node runner/local.mjs              ← سحب الرسائل + اللوب + الاستخراج
//    node runner/local.mjs --once       ← لفة واحدة بس ويقف (مناسب لـ cron)
//    node runner/local.mjs --serve      ← سيرفر HTTP محلي على 127.0.0.1
//    node runner/local.mjs --no-extract ← من غير استخراج نص
//
//  الداتابيز: ملف SQLite واحد (data/reven.db) بنفس schema.sql بتاع D1.
// ═══════════════════════════════════════════════════════════════════════

import http from 'node:http';
import { createRuntime } from './runtime.mjs';

const args = process.argv.slice(2);
const ONCE = args.includes('--once');
const SERVE = args.includes('--serve');
const NO_EXTRACT = args.includes('--no-extract');
const PORT = Number((args.find((a) => a.startsWith('--port=')) || '').split('=')[1] || 8787);

let rt;
try {
  rt = createRuntime();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const { app, env, log, extractionPass, pollLoop, DB_PATH, requestStop, installCommands } = rt;

function serveHttp() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const request = new Request(`http://127.0.0.1:${PORT}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
    });
    const response = await app.handleFetch(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(PORT, '127.0.0.1', () => {
    log(`سيرفر محلي شغال على http://127.0.0.1:${PORT}`);
  });
  return server;
}

async function main() {
  log(`البوت شغال محلياً · الداتابيز: ${DB_PATH}`);
  const menu = await installCommands();
  log(`منيو الأوامر: ${menu.menu ? 'اتظبطت' : 'فشلت'} · الزرار: ${menu.button ? 'اتظبط' : 'فشل'}`);

  if (ONCE) {
    const tick = await app.handleTick();
    log(`اللوب: ${tick.processed} ملف (${tick.state})`);
    if (!NO_EXTRACT) {
      const n = await extractionPass(Number(env.EXTRACT_LIMIT || 5));
      log(`الاستخراج: ${n} ملف`);
    }
    return;
  }

  if (SERVE) {
    serveHttp();
    setInterval(() => app.handleTick(), 60_000);
    if (!NO_EXTRACT) setInterval(() => extractionPass(Number(env.EXTRACT_LIMIT || 3)), 90_000);
    return;
  }

  // الوضع الافتراضي: سحب + لوب + استخراج
  setInterval(() => app.handleTick(), 60_000);
  if (!NO_EXTRACT) setInterval(() => extractionPass(Number(env.EXTRACT_LIMIT || 3)), 90_000);
  app.handleTick().catch(() => {});
  await pollLoop();
}

process.on('SIGTERM', requestStop);
process.on('SIGINT', requestStop);

main().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
