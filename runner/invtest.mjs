// ═══════════════════════════════════════════════════════════════════════
//  قياس فهرس مقلوب (كلمة → ملف) على أول ملفات حقيقية من الكوربس.
//  الغرض: أرقام حقيقية مش على الورق — الحجم، زمن البناء، زمن الاستعلام،
//  وهل الكلمة العميقة بتتلاقى من غير تنزيل القطعة.
//  بيشتغل جوّه Actions بس، لأن القطع مشفّرة بمفتاح مش موجود بره.
// ═══════════════════════════════════════════════════════════════════════
import { readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { keyFromEnv, decryptBuffer } from './state-crypto.mjs';

const REPO = process.env.GITHUB_REPOSITORY || 'geushsbossj/super-search-dark';
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
const TAG = process.env.CORPUS_TAG || 'corpus-1006081680032';
const MAX_FILES = Math.max(1, Number(process.env.INV_FILES || 20) || 20);
const MAX_CHARS = Math.max(1_000_000, Number(process.env.INV_CHARS || 40_000_000) || 40_000_000);
const MAX_PIECES = Math.max(1, Number(process.env.INV_PIECES || 4) || 4);
const WORDS = String(process.env.INV_WORDS || 'كورس|مونتاج').split('|').map((w) => w.trim()).filter(Boolean);

const t0 = Date.now();
const secs = (ms) => (ms / 1000).toFixed(1);
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

async function api(path, accept = 'application/vnd.github+json') {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: accept, 'User-Agent': 'reven-inv' },
  });
  if (!res.ok) throw new Error(`${path} → ${res.status} ${await res.text()}`);
  return res;
}

async function assetBuffer(assetId) {
  const res = await api(`/repos/${REPO}/releases/assets/${assetId}`, 'application/octet-stream');
  return Buffer.from(await res.arrayBuffer());
}

const key = keyFromEnv();
if (!key) throw new Error('مفيش STATE_KEY');

// ── ١) قطع الكوربس المتاحة، بالترتيب ──
const rel = await (await api(`/repos/${REPO}/releases/tags/${TAG}`)).json();
const segs = (rel.assets || [])
  .map((a) => ({ name: a.name, id: a.id, size: a.size, n: Number((/^seg-(\d+)\.enc$/.exec(a.name) || [])[1]) }))
  .filter((a) => Number.isFinite(a.n))
  .sort((x, y) => x.n - y.n);
log(`🧩 قطع متاحة: ${segs.length} · أول ${Math.min(MAX_PIECES, segs.length)} هتتنزّل`);

// ── ٢) فهرس مقلوب مؤقت: كلمة → (ملف، عدد) ──
const INV = '/tmp/inv.db';
rmSync(INV, { force: true });
const inv = new DatabaseSync(INV);
inv.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-200000;');
inv.exec(`CREATE TABLE terms(word TEXT NOT NULL, uid TEXT NOT NULL, n INTEGER NOT NULL);`);

const fileStats = [];
const perUid = new Map(); // uid → {chars, lines, words, title}
let totalChars = 0;
let buildMs = 0;
let piecesUsed = 0;

function tokensOf(text) {
  const out = [];
  for (const tok of String(text || '').split(/[^\p{L}\p{N}_]+/u)) if (tok) out.push(tok);
  return out;
}

const ins = inv.prepare('INSERT INTO terms(word, uid, n) VALUES (?, ?, ?)');
for (const seg of segs) {
  if (fileStats.length >= MAX_FILES || totalChars >= MAX_CHARS || piecesUsed >= MAX_PIECES) break;
  const dl = Date.now();
  const enc = await assetBuffer(seg.id);
  const plain = decryptBuffer(enc, key);
  const path = `/tmp/piece-${seg.n}.db`;
  writeFileSync(path, plain);
  log(`⬇️ قطعة ${seg.n}: ${(enc.length / 1048576).toFixed(1)} ميجا · تنزيل+فك ${secs(Date.now() - dl)} ث`);
  piecesUsed += 1;
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec('PRAGMA cache_size=-200000;');
  const files = db.prepare('SELECT uid, title, lines FROM files ORDER BY uid').all();
  for (const f of files) {
    if (fileStats.length >= MAX_FILES || totalChars >= MAX_CHARS) break;
    const bt = Date.now();
    const counts = new Map();
    let chars = 0;
    let lines = 0;
    for (const r of db.prepare('SELECT text FROM lines WHERE uid = ?').iterate(f.uid)) {
      const txt = String(r.text || '');
      chars += txt.length;
      lines += 1;
      for (const tok of tokensOf(txt)) counts.set(tok, (counts.get(tok) || 0) + 1);
    }
    if (!chars) continue;
    inv.exec('BEGIN');
    for (const [w, c] of counts) ins.run(w, f.uid, c);
    inv.exec('COMMIT');
    totalChars += chars;
    buildMs += Date.now() - bt;
    const st = { uid: f.uid, title: String(f.title || '').slice(0, 60), chars, lines, words: counts.size, ms: Date.now() - bt };
    fileStats.push(st);
    perUid.set(f.uid, st);
    log(`📄 ملف ${fileStats.length}: ${st.chars.toLocaleString('en')} حرف · ${st.lines.toLocaleString('en')} سطر · ${st.words.toLocaleString('en')} كلمة مختلفة · ${secs(st.ms)} ث · «${st.title}»`);
    counts.clear();
  }
  db.close();
  rmSync(path, { force: true });
}

// ── ٣) الحجم: خام ومضغوط، وزمن بناء فهرس البحث عليه ──
const rawBytes = statSync(INV).size;
const ix = Date.now();
inv.exec('CREATE INDEX idx_terms_word ON terms(word)');
const indexMs = Date.now() - ix;
const withIndexBytes = statSync(INV).size;
const rows = inv.prepare('SELECT count(*) AS n FROM terms').get().n;
const uniq = inv.prepare('SELECT count(DISTINCT word) AS n FROM terms').get().n;
const gz = gzipSync(readFileSync(INV), { level: 6 }).length;
log(`📦 الفهرس: ${fileStats.length} ملف · ${totalChars.toLocaleString('en')} حرف · ${rows.toLocaleString('en')} صف (كلمة×ملف) · ${uniq.toLocaleString('en')} كلمة مختلفة`);
log(`📦 الحجم: خام ${(withIndexBytes / 1048576).toFixed(1)} ميجا (قبل فهرس الكلمة ${(rawBytes / 1048576).toFixed(1)}) · مضغوط ${(gz / 1048576).toFixed(1)} ميجا · فهرس الكلمة ${secs(indexMs)} ث`);
log(`📦 زمن البناء: ${secs(buildMs)} ث للملفات (قراءة+عدّ+كتابة) · ${secs(Date.now() - t0)} ث للتشغيل كله`);
const perM = totalChars ? withIndexBytes / (totalChars / 1e6) : 0;
log(`📐 بايت لكل مليون حرف: ${perM.toFixed(2)} · لو الكوربس ٢٤٠ مليار حرف → ${((perM * 240000) / 1048576).toFixed(0)} جيجا`);

// ── ٤) الاستعلام ──
for (const w of WORDS) {
  const q = Date.now();
  const hit = inv.prepare('SELECT uid, n FROM terms WHERE word = ?').all(w);
  const ms = Date.now() - q;
  log(`🔎 «${w}»: ${hit.length} ملف · ${ms} مللي · ${hit.slice(0, 3).map((h) => `${h.uid.slice(0, 8)}=${h.n}`).join(' ') || 'مفيش'}`);
}

// ── ٥) هل النص اللي في القطعة هو نفسه اللي في الداتابيز؟ (اكتمال الفهرسة) ──
try {
  const res = await fetch(`https://raw.githubusercontent.com/${REPO}/state/reven.db.enc`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!res.ok) throw new Error(`state ${res.status}`);
  const st = decryptBuffer(Buffer.from(await res.arrayBuffer()), key);
  writeFileSync('/tmp/state.db', st);
  const sdb = new DatabaseSync('/tmp/state.db', { readOnly: true });
  let same = 0;
  let diff = 0;
  const worst = [];
  for (const [uid, info] of perUid) {
    const row = sdb.prepare('SELECT text_chars, text_status, status, title FROM items WHERE uid = ?').get(uid);
    const dbChars = Number(row?.text_chars || 0);
    if (!row) { diff += 1; worst.push(`${uid.slice(0, 8)} مش في الداتابيز`); continue; }
    const ratio = info.chars ? dbChars / info.chars : 0;
    if (ratio > 0.95) same += 1;
    else { diff += 1; worst.push(`${uid.slice(0, 8)} ${(ratio * 100).toFixed(0)}% (${dbChars} من ${info.chars})`); }
  }
  log(`✅ اكتمال: ${same} ملف نصه في الداتابيز مطابق للقطعة · ${diff} ناقص${worst.length ? ' → ' + worst.slice(0, 5).join(' · ') : ''}`);
  sdb.close();
} catch (err) {
  log(`⚠️ مقارنة الداتابيز فشلت: ${String(err?.message || err).slice(0, 120)}`);
}
inv.close();
log('خلص');
