// OCR للمحتوى الممسوح: pdftoppm بيرسم صفحات الـ PDF، وtesseract بيقراها.
// بيشتغل بس في مرحلة الـ OCR (بعد ما الطابور العادي يفضى)، فالسرعة العادية
// ما بتتأثرش. مفيش سقف على عدد الملفات: كل أرشيف اتعلّم بيتقرا.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let OCR_MODE = false;
export function setOcrMode(on) { OCR_MODE = Boolean(on); }
export function isOcrMode() { return OCR_MODE; }
export const OCR_LANGS = process.env.OCR_LANGS || 'ara+eng';

// عدّاد الصفحات: عشان نقدر نقول كام صفحة في الساعة، مش بس "شغال"
let PAGES = 0;
export function takeOcrPages() { const n = PAGES; PAGES = 0; return n; }

const OCR_DPI = Number(process.env.OCR_DPI || 200);
const PAGE_TIMEOUT = Number(process.env.OCR_PAGE_TIMEOUT_MS || 5 * 60 * 1000);

// بيرجّع نص كل الصفحات. صفحة بتفشل ما بتوقفش الكتاب.
export function pdfToTextOcr(buffer, { langs = OCR_LANGS, dpi = OCR_DPI } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'reven-ocr-'));
  try {
    const file = join(dir, 'in.pdf');
    writeFileSync(file, buffer);
    execFileSync('pdftoppm', ['-r', String(dpi), '-png', file, join(dir, 'p')], {
      timeout: 30 * 60 * 1000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const pages = readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
    const out = [];
    for (const p of pages) {
      try {
        const t = execFileSync('tesseract', [join(dir, p), 'stdout', '-l', langs, '--psm', '3'], {
          timeout: PAGE_TIMEOUT,
          maxBuffer: 128 * 1024 * 1024,
        });
        PAGES += 1;
        const s = String(t || '').trim();
        if (s) out.push(s);
      } catch { /* صفحة وحشة */ }
    }
    return out.join('\n\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
