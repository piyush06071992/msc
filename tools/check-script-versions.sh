#!/usr/bin/env bash
# Phones keep files loaded as "name.js?v=N" for good (firebase-messaging-sw.js). If name.js changes
# but the pages still load the same ?v=N, phones keep running the OLD file. This lists such files.
# Usage: tools/check-script-versions.sh [base-ref]   (with a base ref: only files changed since it)
cd "$(dirname "$0")/.." || exit 2
base="$1"; bad=0
refs=$(grep -ho 'src="[A-Za-z0-9_./-]*\.js?v=[0-9]*"' *.html | sed 's/src="//;s/"$//' | sort -u)
for ref in $refs; do
  file="${ref%%\?*}"
  [ -f "$file" ] || continue
  if [ -n "$base" ]; then
    git diff --quiet "$base" -- "$file" && continue                 # file not changed in this PR
    git diff "$base" -- '*.html' | grep -q "^+.*${file//./\\.}?v=" && continue   # version raised in this PR
    echo "STALE: $file changed but pages still load ?v=$(echo "$ref" | sed 's/.*v=//') — raise the number in every page"; bad=1
  else
    since=$(git log -S"$ref" --format=%H -- '*.html' | tail -1)    # commit that first used this version
    [ -n "$since" ] || continue
    if [ -n "$(git log --format=%h "$since"..HEAD -- "$file")" ]; then echo "STALE: $ref (changed after this version was first used)"; bad=1; fi
  fi
done
exit $bad
