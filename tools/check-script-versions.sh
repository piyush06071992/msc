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
# study lock (Windows PCs): installed PCs update themselves only to a HIGHER $ScriptVersion, read from the
# .version file; the script must end with its ##END-OF-SCRIPT line (a cut-off download is refused)
sl=it-security/minerva-study-lock.ps1
if [ -f "$sl" ]; then
  v=$(sed -n 's/^\$ScriptVersion = \([0-9]*\).*/\1/p' "$sl"); f=$(tr -d '[:space:]' < it-security/minerva-study-lock.version 2>/dev/null)
  [ -n "$v" ] && [ "$v" = "$f" ] || { echo "STUDY LOCK: \$ScriptVersion=$v but it-security/minerva-study-lock.version=$f (must match)"; bad=1; }
  [ "$(tail -n 1 "$sl" | tr -d '[:space:]')" = "##END-OF-SCRIPT" ] || { echo "STUDY LOCK: the last line of $sl must be ##END-OF-SCRIPT"; bad=1; }
  if [ -n "$base" ] && ! git diff --quiet "$base" -- "$sl"; then
    old=$(git show "$base:$sl" 2>/dev/null | sed -n 's/^\$ScriptVersion = \([0-9]*\).*/\1/p')
    if [ -n "$old" ] && [ "${v:-0}" -le "$old" ]; then echo "STUDY LOCK: $sl changed: raise \$ScriptVersion above $old (and the .version file), or PCs will not update"; bad=1; fi
  fi
fi
exit $bad
