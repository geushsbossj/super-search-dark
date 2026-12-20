#!/usr/bin/env python3
# ═══════════════════════════════════════════════════════════════════════
#  تحويل مقطع صوتي لنص على الجهاز، من غير أي شبكة بعد تنزيل الموديل.
#
#  ليه faster-whisper مش whisper.cpp: whisper.cpp ما بينزلش بايناري جاهز
#  للينكس (الريليزات فيها ويندوز بس)، فمعناه كومبايل على كل تشغيل.
#  faster-whisper ويل جاهز (pip) وint8 على المعالج — نفس المحرّك (CTranslate2)
#  اللي اتقاس عليه ٠.٤٧× لـsmall على خيط واحد.
#
#  الاستخدام:
#    python3 faster-whisper-cli.py --wav chunk.wav --model small --lang ar --threads 4
#  بيطبع النص على stdout وبس. أي خطأ بيروح stderr وبكود خروج غير صفر.
# ═══════════════════════════════════════════════════════════════════════
import argparse
import os
import sys


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--wav', required=True)
    ap.add_argument('--model', default=os.environ.get('WHISPER_MODEL', 'small'))
    ap.add_argument('--lang', default=os.environ.get('WHISPER_LANG', 'ar'))
    ap.add_argument('--threads', type=int, default=int(os.environ.get('WHISPER_THREADS', '4')))
    ap.add_argument('--beam', type=int, default=1)
    args = ap.parse_args()

    if not os.path.exists(args.wav):
        print(f'مفيش ملف صوت: {args.wav}', file=sys.stderr)
        return 2
    try:
        from faster_whisper import WhisperModel
    except Exception as exc:  # noqa: BLE001
        print(f'faster-whisper مش مسطّب: {exc}', file=sys.stderr)
        return 3
    try:
        model = WhisperModel(args.model, device='cpu', compute_type='int8', cpu_threads=max(1, args.threads))
        segments, _info = model.transcribe(
            args.wav,
            language=None if args.lang in ('', 'auto') else args.lang,
            beam_size=max(1, args.beam),
            vad_filter=True,
        )
        parts = [seg.text.strip() for seg in segments if seg.text and seg.text.strip()]
        sys.stdout.write('\n'.join(parts))
        return 0
    except Exception as exc:  # noqa: BLE001
        print(f'التحويل فشل: {exc}', file=sys.stderr)
        return 4


if __name__ == '__main__':
    sys.exit(main())
