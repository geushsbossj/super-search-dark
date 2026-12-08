import { openSegment } from './runner/corpus.mjs';
const db = openSegment('/tmp/big/seg-0001.db');
const qs = process.argv.slice(2);
for (const q of qs) {
  const expr = q.split(/\s+/).filter(Boolean).map((t) => `"${t}"*`).join(' AND ');
  const t0 = performance.now();
  let rows = [];
  try {
    rows = db.prepare(`SELECT l.uid, l.lineno, l.text, COALESCE(fi.title,'') AS title, COALESCE(fi.ext,'') AS ext
        FROM lines_fts JOIN lines l ON l.id = lines_fts.rowid
        LEFT JOIN files fi ON fi.uid = l.uid
        WHERE lines_fts MATCH ? ORDER BY rank LIMIT 5`).all(expr);
  } catch (e) { console.log(JSON.stringify({ q, error: String(e.message).slice(0,80) })); continue; }
  const ms = performance.now() - t0;
  const t1 = performance.now();
  let n = -1;
  try { n = db.prepare('SELECT count(*) c FROM lines_fts WHERE lines_fts MATCH ?').get(expr).c; } catch {}
  const ms2 = performance.now() - t1;
  console.log(JSON.stringify({ q, top5Ms: Math.round(ms), countMs: Math.round(ms2), hits: n, sample: rows.slice(0,2).map(r => r.text.slice(0,60)) }));
}
