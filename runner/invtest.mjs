// ═══════════════════════════════════════════════════════════════════════
//  قياس فهرس مقلوب (كلمة → ملف) على ملفات حقيقية من الكوربس.
//  الغرض: أرقام حقيقية مش على الورق — الحجم، زمن البناء، زمن الاستعلام،
//  وهل الكلمة العميقة بتتلاقى من غير تنزيل القطعة، وهل النص المفهرس كامل.
//  بيشتغل جوّه Actions بس (القطع على ريلز الريبو).
// ═══════════════════════════════════════════════════════════════════════
import { readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { keyFromEnv, decryptBuffer } from './state-crypto.mjs';

const REPO = process.env.GITHUB_REPOSITORY || 'geushsbossj/super-search-dark';
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
const TAG = process.env.CORPUS_TAG || 'corpus-1006081680032';
const MAX_FILES = Math.max(1, Number(process.env.INV_FILES || 20) || 20);
const MAX_CHARS = Math.max(1_000_000, Number(process.env.INV_CHARS || 40_000_000) || 40_000_000);
const FILE_MAX = Math.max(100_000, Number(process.env.INV_FILE_MAX || 20_000_000) || 20_000_000);
const MAX_PIECES = Math.max(1, Number(process.env.INV_PIECES || 4) || 4);
const WORDS = String(process.env.INV_WORDS || 'كورس|مونتاج').split('|').map((w) => w.trim()).filter(Boolean);

const t0 = Date.now();
const secs = (ms) => (ms / 1000).toFixed(1);
const n = (v) => Number(v || 0).toLocaleString('en');
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

async function api(path, accept = 'application/vnd.github+json') {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: accept, 'User-Agent': 'reven-inv' },
  });
  if (!res.ok) throw new Error(`${path} → ${res.status} ${(await res.text()).slice(0, 120)}`);
  return res;
}

const key = keyFromEnv();
if (!key) throw new Error('مفيش STATE_KEY');

// ── ١) الداتابيز: عشان نختار الملفات بأحجامها الحقيقية ونقارن الاكتمال ──
const dbChars = new Map();
try {
  const res = await fetch(`https://raw.githubusercontent.com/${REPO}/state/reven.db.enc`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!res.ok) throw new Error(`state ${res.status}`);
  const st = decryptBuffer(Buffer.from(await res.arrayBuffer()), key);
  writeFileSync('/tmp/state.db', st);
  const sdb = new DatabaseSync('/tmp/state.db', { readOnly: true });
  for (const r of sdb.prepare('SELECT uid, text_chars, title, text_status FROM items').iterate()) {
    dbChars.set(String(r.uid), { chars: Number(r.text_chars || 0), title: String(r.title || ''), text: String(r.text_status || '') });
  }
  // ⚠️ الفحص اللي بيحدد لو «النص مش موجود» في الداتابيز: كام ملف الداتابيز
  // فاكرة إنه مفيهوش نص (text_chars = 0) وهو في الكوربس عنده ملايين الحروف.
  // ده عطل تغطية، مش حد حرفي.
  const zero = sdb.prepare("SELECT count(*) AS n FROM items WHERE COALESCE(text_chars,0) = 0").get().n;
  const zeroDone = sdb.prepare("SELECT count(*) AS n FROM items WHERE COALESCE(text_chars,0) = 0 AND status = 'done'").get().n;
  const emptyEx = sdb.prepare("SELECT count(*) AS n FROM items WHERE length(coalesce(text_excerpt,'')) = 0").get().n;
  const emptySearch = sdb.prepare("SELECT count(*) AS n FROM items WHERE length(coalesce(search_text,'')) = 0").get().n;
  const sumChars = sdb.prepare('SELECT COALESCE(SUM(text_chars),0) AS n FROM items').get().n;
  globalThis.__sumChars = Number(sumChars);
  const stCnt = sdb.prepare('SELECT status, count(*) AS n FROM items GROUP BY status').all().map((r) => `${r.status}=${r.n}`).join(' ');
  log(`🗃️ الداتابيز: ${n(dbChars.size)} ملف · مجموع text_chars ${(Number(sumChars) / 1e6).toFixed(1)} مليون حرف · حالات ${stCnt}`);
  log(`🕳️ ملفات الداتابيز فاكرة إن نصها صفر: ${n(zero)} (منهم خلص استخراج ${n(zeroDone)}) · نص محفوظ فاضي: ${n(emptyEx)} · نص بحث فاضي: ${n(emptySearch)}`);
  // أسباب الفشل وعدّاد المحاولات: عشان الرقم يبقى مفهوم مش رقم.
  try {
    const pend = sdb.prepare("SELECT count(*) AS n FROM items WHERE status='pending'").get().n;
    const fail = sdb.prepare("SELECT count(*) AS n FROM items WHERE status='failed'").get().n;
    const tries = sdb.prepare('SELECT stranded_tries AS t, count(*) AS n FROM items GROUP BY t ORDER BY t').all().map((r) => `${r.t}×${r.n}`).join(' ');
    log(`🚦 حالات: pending ${n(pend)} · failed ${n(fail)} · محاولات النص الفاضي: ${tries}`);
    for (const r of sdb.prepare("SELECT last_error AS e, count(*) AS n FROM items WHERE status='failed' GROUP BY e ORDER BY n DESC LIMIT 6").all()) {
      log(`   ❌ ${n(r.n)} ملف: ${String(r.e || '').slice(0, 90)}`);
    }
    // كام بايت لسه محتاج تنزيل عشان يتقري: الرقم اللي بيحدد الزمن.
    try {
      for (const r of sdb.prepare("SELECT COALESCE(text_status,'') AS s, count(*) AS n, COALESCE(SUM(size),0) AS b FROM items WHERE COALESCE(text_status,'') IN ('listed','queued') GROUP BY s ORDER BY s").all()) {
        log(`   ⏳ باقي قراية: ${r.s} · ${n(r.n)} ملف · ${(Number(r.b) / 1e9).toFixed(1)} جيجا بايت`);
      }
      const tot = sdb.prepare("SELECT count(*) AS n, COALESCE(SUM(size),0) AS b FROM items WHERE COALESCE(text_status,'') IN ('listed','queued')").get();
      log(`   ⏳ الإجمالي: ${n(tot.n)} ملف · ${(Number(tot.b) / 1e9).toFixed(1)} جيجا`);
    } catch (err) { log(`⚠️ حساب الباقي فشل: ${String(err?.message || err).slice(0, 80)}`); }
    // أسباب فشل النص: الرقم لوحده مش كفاية.
    try {
      for (const r of sdb.prepare("SELECT COALESCE(extract_error,'') AS e, count(*) AS n, COALESCE(SUM(size),0) AS b FROM items WHERE text_status='failed' GROUP BY e ORDER BY n DESC LIMIT 6").all()) {
        log(`   ❌ نص فشل: ${n(r.n)} ملف (${(Number(r.b) / 1e9).toFixed(1)} جيجا): ${String(r.e || '-').slice(0, 80)}`);
      }
      // اللي هيتستبعد (قوايم مسروقة) — قراءة أسماء وأحجام بس، مفيش فتح محتوى.
      try {
        const pats = String(process.env.EXCLUDE_PATTERNS || 'vidar,lumma,stealc,redline,ulp,instagram,whatsapp,fsbtool,telegram_1_billion,telegram-iran').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
        const like = pats.map(() => "LOWER(COALESCE(title,'')) LIKE ?").join(' OR ');
        const args = pats.map((p) => `%${p}%`);
        const tot = sdb.prepare(`SELECT count(*) AS n, COALESCE(SUM(size),0) AS b FROM items WHERE (${like}) AND COALESCE(text_status,'') <> 'excluded'`).get(...args);
        const read = sdb.prepare(`SELECT count(*) AS n, COALESCE(SUM(size),0) AS b FROM items WHERE (${like}) AND COALESCE(text_status,'') = 'done'`).get(...args);
        log(`🚫 هيتستبعد: ${n(tot.n)} ملف · ${(Number(tot.b) / 1e9).toFixed(2)} جيجا · منهم متقرا خلاص ${n(read.n)} (${(Number(read.b) / 1e9).toFixed(2)} جيجا، هيتساب)`);
        // الطابور بعد الاستبعاد: ده الرقم اللي بيحدد الزمن الجديد.
        const after = sdb.prepare(`SELECT count(*) AS n, COALESCE(SUM(size),0) AS b FROM items WHERE COALESCE(text_status,'') IN ('listed','queued') AND NOT (${like})`).get(...args);
        log(`⏳ الطابور بعد الاستبعاد: ${n(after.n)} ملف · ${(Number(after.b) / 1e9).toFixed(2)} جيجا`);
        // كل عائلة لوحدها: كام ملف، وكام لسه ما اتقراش.
        for (const pat of pats) {
          const one = sdb.prepare("SELECT count(*) AS n, COALESCE(SUM(CASE WHEN COALESCE(text_status,'')='done' THEN 1 ELSE 0 END),0) AS d, COALESCE(SUM(size),0) AS b FROM items WHERE LOWER(COALESCE(title,'')) LIKE ?").get(`%${pat}%`);
          if (Number(one.n)) log(`      📁 ${pat}: ${n(one.n)} ملف · ${n(one.d)} متقرا · ${(Number(one.b) / 1e9).toFixed(2)} جيجا`);
        }
        log('      ——— كل ملف لسه ما اتقراش وهيتستبعد ———');
        for (const r of sdb.prepare(`SELECT title, size, ext, COALESCE(text_status,'') AS st FROM items WHERE (${like}) AND COALESCE(text_status,'') NOT IN ('excluded','done') ORDER BY COALESCE(size,0) DESC LIMIT 200`).all(...args)) {
          log(`      🚫 ${String(r.title || '').slice(0, 50)} · ${(Number(r.size) / 1073741824).toFixed(2)} جيجا · ${r.ext || '-'} · ${r.st}`);
        }
      } catch (err) { log(`⚠️ حساب المستبعدين فشل: ${String(err?.message || err).slice(0, 80)}`); }
      // قايمة الفاشلين بأسمائهم وأحجامهم — للتقرير للأب، مش للقراية.
      const bad = sdb.prepare("SELECT title, size, ext, COALESCE(extract_error,'') AS e FROM items WHERE text_status='failed' ORDER BY COALESCE(size,0) DESC LIMIT 60").all();
      log(`   📋 الفاشلون (${n(bad.length)} في القايمة):`);
      for (const r of bad) log(`      • ${String(r.title || '').slice(0, 45)} · ${(Number(r.size) / 1073741824).toFixed(2)} جيجا · ${r.ext || '-'} · ${String(r.e || '').slice(0, 50)}`);
      const w = sdb.prepare("SELECT count(*) AS n FROM items WHERE status='working'").get().n;
      const big = sdb.prepare("SELECT title, size, text_status FROM items WHERE COALESCE(text_status,'') IN ('listed','queued') ORDER BY size DESC LIMIT 3").all();
      log(`   🏗️ شغال دلوقتي: ${n(w)} ملف · أكبر ٣ مستنيين: ${big.map((x) => `${(Number(x.size) / 1e9).toFixed(1)}ج ${x.text_status}`).join(' · ')}`);
    } catch (err) { log(`⚠️ أسباب فشل النص فشلت: ${String(err?.message || err).slice(0, 80)}`); }
    // إيه حالة النص للملفات اللي نصها صفر: مفيش نص اتقرا؟ ولا استخراج فشل؟
    try {
      for (const r of sdb.prepare("SELECT COALESCE(text_status,'') AS s, COALESCE(status,'') AS st, count(*) AS n FROM items WHERE COALESCE(text_chars,0)=0 GROUP BY s, st ORDER BY n DESC").all()) {
        log(`   🔍 نص صفر: text_status=${r.s || '-'} · status=${r.st} · ${n(r.n)} ملف`);
      }
      for (const r of sdb.prepare("SELECT COALESCE(text_status,'') AS s, count(*) AS n FROM items GROUP BY s ORDER BY n DESC LIMIT 5").all()) {
        log(`   📊 كل الملفات: text_status=${r.s || '-'} · ${n(r.n)}`);
      }
    } catch (err) { log(`⚠️ تشخيص حالة النص فشل: ${String(err?.message || err).slice(0, 80)}`); }
    // ⚠️ الرقم اللي بيهم: ملف عنده نص في الكوربس والداتابيز فاكرة إنه صفر.
    // اللي نصه صفر ومفيش له نص في الكوربس مش عطل — ده ملف مفيهوش نص فعلاً.
    try {
      const raw = sdb.prepare("SELECT value FROM settings WHERE key = 'corpus_counts'").get();
      const counts = raw ? JSON.parse(String(raw.value)) : null;
      const uids = counts && counts.uidChars ? counts.uidChars : {};
      let gapZero = 0;
      let gapPartial = 0;
      let noText = 0;
      for (const [uid, c] of Object.entries(uids)) {
        const corp = Number(c) || 0;
        const row = sdb.prepare('SELECT COALESCE(text_chars,0) AS t FROM items WHERE uid = ?').get(uid);
        const db = row ? Number(row.t) : 0;
        if (corp <= 0) continue;
        if (db <= 0) gapZero += 1;
        else if (db < corp * 0.5) gapPartial += 1;
      }
      for (const [uid, info] of dbChars) if (!uids[uid] && info.chars === 0) noText += 1;
      log(`🕳️ مقارنة الكوربس (${n(Object.keys(uids).length)} ملف في الأرقام المحفوظة بس): ${n(gapZero)} عنده نص في الكوربس والداتابيز صفر · ${n(gapPartial)} أقل من نصه · ${n(noText)} مفيش له نص أصلاً`);
    } catch (err) { log(`⚠️ مقارنة الكوربس فشلت: ${String(err?.message || err).slice(0, 90)}`); }
  } catch (err) { log(`⚠️ تشخيص الحالات فشل: ${String(err?.message || err).slice(0, 90)}`); }
  sdb.close();
} catch (err) {
  log(`⚠️ الداتابيز ما اتحمّلتش: ${String(err?.message || err).slice(0, 120)}`);
}

// ── وضع قياس الدمج: بصمة + كلمات في مرور واحد بدل اتنين ──
// بنقيس على قطعة حقيقية: مرور البصمة لوحده، مرور الكلمات لوحده، والمرور
// المدمج. ولازم النواتج تتطابق بالحرف (بصمة وكلمات) وإلا الدمج مرفوض.
if (String(process.env.INV_MERGE || '') === '1') {
  const { createFilter, addText, toBase64, indexable } = await import('../src/core/fingerprint.mjs');
  const WI_MIN = Number(process.env.CORPUS_WI_MIN_COUNT || 2);
  const wordsOfPass = (db) => {
    const counts = new Map();
    for (const r of db.prepare('SELECT text FROM lines').iterate()) {
      for (const tok of String(r.text || '').split(/[^\p{L}\p{N}_]+/u)) {
        if (!tok || !indexable(tok)) continue;
        counts.set(tok, (counts.get(tok) || 0) + 1);
      }
    }
    const out = [];
    for (const [w, c] of counts) if (c >= WI_MIN) out.push(w);
    return out;
  };
  const fpOfPass = (db) => {
    const f = createFilter();
    for (const r of db.prepare('SELECT text FROM lines').iterate()) addText(f, r.text);
    return f;
  };
  const merged = (db) => {
    const f = createFilter();
    const counts = new Map();
    for (const r of db.prepare('SELECT text FROM lines').iterate()) {
      addText(f, r.text);
      for (const tok of String(r.text || '').split(/[^\p{L}\p{N}_]+/u)) {
        if (!tok || !indexable(tok)) continue;
        counts.set(tok, (counts.get(tok) || 0) + 1);
      }
    }
    const out = [];
    for (const [w, c] of counts) if (c >= WI_MIN) out.push(w);
    return { f, words: out };
  };
  const segs2 = [];
  for (let page = 1; page <= 3; page += 1) {
    const batch = await (await api(`/repos/${REPO}/releases?per_page=100&page=${page}`)).json();
    if (!Array.isArray(batch) || !batch.length) break;
    for (const r of batch) {
      if (!new RegExp(`^${TAG}(-\\d+)?$`).test(String(r.tag_name || ''))) continue;
      for (const a of r.assets || []) {
        const m = /^seg-(\d+)\.enc$/.exec(a.name);
        if (m) segs2.push({ n: Number(m[1]), id: a.id });
      }
    }
    if (segs2.length > 400) break;
  }
  segs2.sort((x, y) => x.n - y.n);
  const pick = segs2.slice(0, 1);
  for (const seg of pick) {
    const enc = Buffer.from(await (await api(`/repos/${REPO}/releases/assets/${seg.id}`, 'application/octet-stream')).arrayBuffer());
    let plain = enc;
    if (enc[0] === 0x1f && enc[1] === 0x8b) plain = gunzipSync(enc);
    const path = `/tmp/mg-${seg.n}.db`;
    writeFileSync(path, plain);
    const db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA cache_size=-200000;');
    const rows = db.prepare('SELECT count(*) AS n FROM lines').get().n;
    log(`🧪 قطعة ${seg.n}: ${n(rows)} سطر · ${(plain.length / 1048576).toFixed(1)} ميجا`);
    const t1 = Date.now(); const f1 = fpOfPass(db); const fpMs = Date.now() - t1;
    const t2 = Date.now(); const w1 = wordsOfPass(db); const wordsMs = Date.now() - t2;
    const t3 = Date.now(); const both = merged(db); const mergedMs = Date.now() - t3;
    const b1 = toBase64(f1);
    const b2 = toBase64(both.f);
    const sameFp = b1 === b2;
    const sameWords = w1.length === both.words.length && w1.every((w, i) => w === both.words[i]);
    log(`🧪 البصمة لوحدها ${secs(fpMs)} ث · الكلمات لوحدها ${secs(wordsMs)} ث · المدمج ${secs(mergedMs)} ث`);
    log(`🧪 التوفير: ${(((fpMs + wordsMs - mergedMs) / Math.max(1, fpMs + wordsMs)) * 100).toFixed(1)}% · البصمة مطابقة: ${sameFp ? 'أيوه' : 'لأ'} · الكلمات مطابقة: ${sameWords ? 'أيوه' : 'لأ'} (${n(w1.length)} كلمة)`);
    db.close();
    rmSync(path, { force: true });
  }
  log('خلص (وضع الدمج)');
  process.exit(0);
}

// وضع التشخيص: أرقام الداتابيز بس، من غير أي تنزيل قطع.
if (String(process.env.INV_DUMP || '') === '1') { log('خلص (وضع التشخيص)'); process.exit(0); }

// ── ٢) قطع الكوربس، من كل الريلز (جيت هب بيسقّف ١٠٠٠ أصل للريل) ──
const rels = [];
for (let page = 1; page <= 5; page += 1) {
  const batch = await (await api(`/repos/${REPO}/releases?per_page=100&page=${page}`)).json();
  if (!Array.isArray(batch) || !batch.length) break;
  rels.push(...batch);
  if (batch.length < 100) break;
}
const tagRe = new RegExp(`^${TAG}(-\\d+)?$`);
const seen = new Set();
const segs = [];
for (const r of rels) {
  if (!tagRe.test(String(r.tag_name || ''))) continue;
  for (const a of r.assets || []) {
    const m = /^seg-(\d+)\.enc$/.exec(a.name);
    if (!m || seen.has(a.name)) continue;
    seen.add(a.name);
    segs.push({ name: a.name, id: a.id, size: a.size, n: Number(m[1]) });
  }
}
segs.sort((x, y) => x.n - y.n);
log(`🧩 قطع متاحة: ${n(segs.length)} · هنجرّب لحد ${MAX_PIECES} قطعة`);

// ── ٣) الفهرس المقلوب ──
const INV = '/tmp/inv.db';
rmSync(INV, { force: true });
const inv = new DatabaseSync(INV);
inv.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-200000;');
inv.exec('CREATE TABLE terms(word TEXT NOT NULL, uid TEXT NOT NULL, n INTEGER NOT NULL);');
const ins = inv.prepare('INSERT INTO terms(word, uid, n) VALUES (?, ?, ?)');

const done = [];
let totalChars = 0;
let buildMs = 0;
let piecesUsed = 0;
const skipped = [];

for (const seg of segs) {
  if (done.length >= MAX_FILES || totalChars >= MAX_CHARS || piecesUsed >= MAX_PIECES) break;
  const dl = Date.now();
  const enc = Buffer.from(await (await api(`/repos/${REPO}/releases/assets/${seg.id}`, 'application/octet-stream')).arrayBuffer());
  let plain = enc;
  if (enc[0] === 0x1f && enc[1] === 0x8b) plain = gunzipSync(enc);
  if (plain.subarray(0, 15).toString('latin1') !== 'SQLite format 3') {
    log(`⚠️ قطعة ${seg.n}: المحتوى مش داتابيز (${enc.subarray(0, 8).toString('hex')}) — اتخطّت`);
    continue;
  }
  const path = `/tmp/piece-${seg.n}.db`;
  writeFileSync(path, plain);
  piecesUsed += 1;
  log(`⬇️ قطعة ${seg.n}: ${(enc.length / 1048576).toFixed(1)} ميجا مضغوط · ${(plain.length / 1048576).toFixed(1)} ميجا داتابيز · تنزيل+فك ${secs(Date.now() - dl)} ث`);
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec('PRAGMA cache_size=-200000;');
  const files = db.prepare('SELECT uid, title, lines FROM files ORDER BY uid').all();
  log(`   جواها ${n(files.length)} ملف`);
  for (const f of files) {
    if (done.length >= MAX_FILES || totalChars >= MAX_CHARS) break;
    const known = dbChars.get(String(f.uid));
    const wantChars = known ? known.chars : 0;
    if (wantChars > FILE_MAX) { skipped.push({ uid: f.uid, chars: wantChars }); continue; }
    const bt = Date.now();
    const counts = new Map();
    let chars = 0;
    let lines = 0;
    for (const r of db.prepare('SELECT text FROM lines WHERE uid = ?').iterate(f.uid)) {
      const txt = String(r.text || '');
      chars += txt.length;
      lines += 1;
      for (const tok of txt.split(/[^\p{L}\p{N}_]+/u)) if (tok) counts.set(tok, (counts.get(tok) || 0) + 1);
    }
    if (!chars) continue;
    inv.exec('BEGIN');
    for (const [w, c] of counts) ins.run(w, f.uid, c);
    inv.exec('COMMIT');
    const ms = Date.now() - bt;
    totalChars += chars;
    buildMs += ms;
    const st = { uid: String(f.uid), title: String(f.title || '').slice(0, 50), chars, lines, words: counts.size, ms };
    done.push(st);
    log(`📄 ${done.length}: ${n(chars)} حرف · ${n(lines)} سطر · ${n(counts.size)} كلمة مختلفة · ${secs(ms)} ث · «${st.title}»${known ? '' : ' (مش في الداتابيز)'}`);
    counts.clear();
  }
  db.close();
  rmSync(path, { force: true });
}

// ── ٤) الحجم والزمن ──
const rawBytes = statSync(INV).size;
const ix = Date.now();
inv.exec('CREATE INDEX idx_terms_word ON terms(word)');
const indexMs = Date.now() - ix;
const fullBytes = statSync(INV).size;
const rows = inv.prepare('SELECT count(*) AS x FROM terms').get().x;
const uniq = inv.prepare('SELECT count(DISTINCT word) AS x FROM terms').get().x;
const gz = gzipSync(readFileSync(INV), { level: 6 }).length;
log(`📦 الفهرس: ${done.length} ملف · ${n(totalChars)} حرف · ${n(rows)} صف (كلمة×ملف) · ${n(uniq)} كلمة مختلفة`);
log(`📦 الحجم: خام ${(fullBytes / 1048576).toFixed(1)} ميجا (قبل فهرس الكلمة ${(rawBytes / 1048576).toFixed(1)}) · مضغوط ${(gz / 1048576).toFixed(1)} ميجا · بناء فهرس الكلمة ${secs(indexMs)} ث`);
log(`📦 زمن البناء: ${secs(buildMs)} ث لقراءة وعدّ الملفات · ${secs(Date.now() - t0)} ث للتشغيل كله`);
const perM = totalChars ? fullBytes / (totalChars / 1e6) : 0;
log(`📐 بايت لكل مليون حرف: ${perM.toFixed(2)} · على ${(Number(globalThis.__sumChars || 0) / 1e9).toFixed(0)} مليار حرف (نص الداتابيز كله) → ${((perM * (Number(globalThis.__sumChars || 0) / 1e6)) / 1e9).toFixed(0)} جيجا خام · ${((perM * (Number(globalThis.__sumChars || 0) / 1e6)) / 1e9 * (gz / fullBytes)).toFixed(0)} جيجا مضغوط`);
if (skipped.length) log(`⏭️ اتخطّى ${n(skipped.length)} ملف أكبر من ${(FILE_MAX / 1e6).toFixed(0)} مليون حرف · أكبرهم ${((Math.max(...skipped.map((s) => s.chars))) / 1e9).toFixed(1)} مليار حرف`);

// ── ٥) الاستعلام ──
for (const w of WORDS) {
  const q = Date.now();
  const hit = inv.prepare('SELECT uid, n FROM terms WHERE word = ?').all(w);
  const ms = Date.now() - q;
  log(`🔎 «${w}»: ${hit.length} ملف · ${ms} مللي · ${hit.slice(0, 3).map((h) => `${String(h.uid).slice(0, 8)}=${h.n}`).join(' ') || 'مفيش'}`);
}

// ── ٦) اكتمال النص: القطعة مقابل الداتابيز ──
let same = 0;
let diff = 0;
const worst = [];
for (const f of done) {
  const known = dbChars.get(f.uid);
  if (!known) { diff += 1; worst.push(`${f.uid.slice(0, 8)} مش في الداتابيز`); continue; }
  const ratio = f.chars ? known.chars / f.chars : 0;
  if (ratio > 0.95) same += 1;
  else { diff += 1; worst.push(`${f.uid.slice(0, 8)} ${(ratio * 100).toFixed(0)}% (${n(known.chars)} من ${n(f.chars)})`); }
}
log(`✅ اكتمال: ${same} ملف نصه في الداتابيز مطابق للقطعة · ${diff} ناقص${worst.length ? ' → ' + worst.slice(0, 5).join(' · ') : ''}`);
inv.close();
log('خلص');
