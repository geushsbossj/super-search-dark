#!/usr/bin/env bash
# نشر الريبو على GitHub.
#   deploy/push.sh owner/repo /path/to/pat.txt
# التوكن بيتقري من ملف، وما بيتطبعش ولا بيتحفظ في الريبو.
set -euo pipefail
REPO="${1:?usage: deploy/push.sh owner/repo /path/to/pat-file}"
PATFILE="${2:?usage: deploy/push.sh owner/repo /path/to/pat-file}"
PAT="$(tr -d '\n\r' < "$PATFILE")"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"

git remote remove origin >/dev/null 2>&1 || true
git remote add origin "https://x-access-token:${PAT}@github.com/${REPO}.git"
git push -u origin "${BRANCH}:main" --force

echo "تم الدفع إلى https://github.com/${REPO}"
echo "الخطوة اللي بعدها: node deploy/set-secrets.mjs ${REPO} ${PATFILE}"
