#!/usr/bin/env bash
# npm-ci-root-guard 훅 회귀 테스트 — `bash scripts/test-npm-ci-root-guard.sh`
# 왜 있나: 이 훅은 «스스로 죽으면 무음(통과)»이라 죽어도 아무도 모른다. 판정 «종류»도 핵심이다 —
#   deny(AI 에게 되돌림)가 ask(사람에게 창)로 바뀌면 장치가 목적과 정반대가 된다(rules/verify.md §5).
# 시험할 훅을 바꾸려면(유효성 증명용): NPM_CI_GUARD_HOOK=/경로/가짜.cjs bash scripts/test-npm-ci-root-guard.sh
#   (훅은 같은 폴더의 bundle-guard.cjs 를 불러 쓴다 — 가짜 훅이 그걸 쓰려면 같은 폴더에 두어라.)
# 픽스처는 임시 폴더에만 만든다(원 저장소에 git init·워크트리를 남기지 않는다).
set -u
HOOK="${NPM_CI_GUARD_HOOK:-$(cd "$(dirname "$0")/.." && pwd)/.claude/hooks/npm-ci-root-guard.cjs}"
[ -f "$HOOK" ] || { echo "⛔ 훅이 없다: $HOOK — 테스트 실패가 아니라 미배포다."; exit 1; }
command -v node >/dev/null 2>&1 || { echo "⛔ node 가 없다 — 이 훅은 node 로 돈다. 검증 불능(합격 아님)."; exit 1; }
command -v git >/dev/null 2>&1 || { echo "⛔ git 이 없다 — 검증 불능(합격 아님)."; exit 1; }
pass=0; fail=0

TMP=$(mktemp -d "${TMPDIR:-/tmp}/npmci.XXXXXX") || { echo "⛔ 임시 폴더를 못 만든다 — 검증 불능"; exit 1; }
trap 'rm -rf "$TMP"' EXIT
G() { git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }
# A = 워크트리가 있는 본 클론 · A_WT = 그 워크트리 · B = 워크트리 없는 본 클론 · NG = git 아닌 폴더
mkdir "$TMP/A" "$TMP/B" "$TMP/NG"
for d in A B; do (cd "$TMP/$d" && G init -q && G commit -q --allow-empty -m init) || { echo "⛔ 픽스처 준비 실패 — 검증 불능"; exit 1; }; done
(cd "$TMP/A" && G worktree add -q "$TMP/A_WT" -b wt) || { echo "⛔ 워크트리 준비 실패 — 검증 불능"; exit 1; }
# 루트에도 package.json 이 있어야 실제 저장소 모양이다
echo '{}' > "$TMP/A/package.json" || { echo "⛔ 픽스처 준비 실패 — 검증 불능"; exit 1; }
# macOS 의 /var → /private/var 같은 별칭을 훅이 realpath 로 맞추는지도 이 경로로 같이 본다.

# ★보내는 쪽은 EPIPE 를 삼킨다 — 입력을 안 읽고 끝나는 가짜 훅에서 오류 더미가 결과를 가린다.
# ★명령은 인자가 아니라 표준 입력으로 넘긴다 — Git Bash 는 `/` 로 시작하는 인자를 `C:/Program Files/Git/…` 로 바꿔 다른 명령이 된다.
run() { printf '%s' "$2" \
        | node -e 'process.stdout.on("error",()=>{});const command=require("fs").readFileSync(0,"utf8");process.stdout.write(JSON.stringify({cwd:process.argv[1],tool_input:{command}}))' "$1" \
        | node "$HOOK" 2>/dev/null; }
t() { # $1=DENY|PASS  $2=cwd  $3=명령
  OUT=$(run "$2" "$3"); RC=$?
  if [ "$RC" -ne 0 ]; then echo "FAIL(exit $RC): $3"; fail=$((fail+1)); return; fi
  case "$OUT" in *'"permissionDecision":"ask"'*|*'"permissionDecision":"allow"'*)
    echo "FAIL(deny 가 아닌 판정 — 사람에게 창을 띄우거나 허가를 넓힌다): $3"; fail=$((fail+1)); return;; esac
  if [ "$1" = PASS ]; then
    [ -z "$OUT" ] && { pass=$((pass+1)); return; }
    echo "FAIL(통과해야 하는데 되돌림): $3 → $OUT"; fail=$((fail+1)); return
  fi
  case "$OUT" in *'"permissionDecision":"deny"'*) pass=$((pass+1));; *) echo "FAIL(안 되돌림): $3";  fail=$((fail+1));; esac
}

echo "── A. 워크트리가 있는 본 클론에서 폴더 지정 없는 npm ci 는 되돌린다"
t DENY "$TMP/A" 'npm ci'
t DENY "$TMP/A" 'npm  ci   --no-audit'
t DENY "$TMP/A" 'npm --no-fund ci'
t DENY "$TMP/A" 'CI=1 npm ci'
t DENY "$TMP/A" 'env CI=1 npm ci'
t DENY "$TMP/A" 'time npm ci'
t DENY "$TMP/A" '/opt/homebrew/opt/node@24/bin/npm ci'

t DENY "$TMP/A" 'timeout 600 npm ci'
t DENY "$TMP/A" 'timeout 10m npm ci'
t DENY "$TMP/A" 'if true; then npm ci; fi'
t DENY "$TMP/A" 'for i in 1; do npm ci; done'
t DENY "$TMP/A" 'rtk npm ci'
t DENY "$TMP/A" 'npm.cmd ci'
t DENY "$TMP/A" 'npm clean-install'
t DENY "$TMP/A" 'npm --loglevel error ci'
t DENY "$TMP/A" "npm ci && cd $TMP/A_WT && npm ci"
t DENY "$TMP/A" "npm ci; cd $TMP/A_WT && npm test"
t DENY "$TMP/A" "npm ci && npm --prefix $TMP/A_WT ci"
# 자기 package.json 이 없는 하위 폴더 — npm 은 위로 올라가 루트 설치물을 지운다
mkdir "$TMP/A/scripts" "$TMP/A/sub" && echo '{}' > "$TMP/A/sub/package.json" || { echo "⛔ 하위 폴더 준비 실패 — 검증 불능"; exit 1; }
t DENY "$TMP/A/scripts" 'npm ci'
t PASS "$TMP/A/sub" 'npm ci'
t DENY "$TMP/A" "npm --prefix $TMP/A_WT ci && npm ci"
t DENY "$TMP/A" 'if false; then :; else npm ci; fi'
# 대소문자를 안 가리는 파일 시스템(윈도우·맥)에서는 표기가 다른 경로도 같은 본 클론이다
if [ -d "$TMP/a" ]; then t DENY "$TMP/a" 'npm ci'; fi

echo "── B. 폴더를 옮기는 말이 있으면 통과한다"
t PASS "$TMP/A" "cd $TMP/A_WT && npm ci"
t PASS "$TMP/A" "cd $TMP/A && npm ci"
t PASS "$TMP/A" "npm --prefix $TMP/A_WT ci"
t PASS "$TMP/A" "npm ci --prefix=$TMP/A_WT"

echo "── C. 서 있는 폴더가 워크트리이거나 워크트리가 없으면 통과한다"
t PASS "$TMP/A_WT" 'npm ci'
t PASS "$TMP/B" 'npm ci'
t PASS "$TMP/NG" 'npm ci'
t PASS "$TMP/없는폴더" 'npm ci'

echo "── D. 대상이 아닌 것은 건드리지 않는다"
t PASS "$TMP/A" 'npm install'
t PASS "$TMP/A" 'npm test'
t PASS "$TMP/A" 'npm run typecheck'
t PASS "$TMP/A" 'npm ls ci'
t PASS "$TMP/A" 'git status'
t PASS "$TMP/A" 'echo hello'

echo "── E. 글자만 닮은 것은 통과한다 (따옴표·heredoc 본문 안)"
t PASS "$TMP/A" 'git commit -m "npm ci 는 cd 먼저"'
t PASS "$TMP/A" "echo 'npm ci'"
t PASS "$TMP/A" "$(printf "cat <<'EOF'\nnpm ci\nEOF")"
t PASS "$TMP/A" 'grep -rn "npm ci" scripts/'

echo "── F. 훅이 스스로 죽는 경우는 무음(통과)이다"
OUT=$(printf 'not json' | node "$HOOK" 2>/dev/null); RC=$?
if [ "$RC" -eq 0 ] && [ -z "$OUT" ]; then pass=$((pass+1)); else echo "FAIL(깨진 입력에서 무음 통과가 아님: exit $RC / $OUT)"; fail=$((fail+1)); fi
OUT=$(printf '{"tool_input":{}}' | node "$HOOK" 2>/dev/null); RC=$?
if [ "$RC" -eq 0 ] && [ -z "$OUT" ]; then pass=$((pass+1)); else echo "FAIL(명령 없는 입력에서 무음 통과가 아님: exit $RC / $OUT)"; fail=$((fail+1)); fi

echo "── 결과: 통과 $pass · 실패 $fail"
[ "$fail" -eq 0 ] && [ "$pass" -gt 0 ]
