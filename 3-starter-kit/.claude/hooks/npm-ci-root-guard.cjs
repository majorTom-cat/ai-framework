#!/usr/bin/env node
// npm-ci-root-guard — «워크트리가 따로 있는데 본 클론 루트에서 맨 `npm ci`» 를 **사람에게 창을 띄우는 대신 AI 에게 되돌려 보낸다**(PreToolUse deny).
//
// 왜 있나: `npm ci` 는 `node_modules` 를 통째로 지우고 다시 깐다. 워크트리용으로 친 명령에 `cd 워크트리 &&` 를 빼먹으면
//   셸이 서 있는 본 클론 루트에서 돌아 **본 클론의 설치물을 지운다**(2026-12-07 AI 실수 — 마찰 기록 2026-12-07-1723-o4m1bw · rules/verify.md §3 은 글로만 있었다).
// 되돌리는 모양 하나: 이 호출이 서는 폴더(`cwd`)가 «여러 워크트리를 가진 저장소의 본 클론»(루트, 또는 자기 `package.json` 이 없어 루트 것을 쓰는 하위 폴더)이고,
//   앞에서 `cd`·`pushd` 로 옮기지도, 자기 인자에 `--prefix`·`-C` 를 주지도 않은 `npm ci`.
//   → 본 클론에서 정말 다시 깔려면 `cd {본 클론 절대경로} && npm ci` 로 «의도를 적어» 다시 보내라(워크트리면 그 폴더 절대경로).
// ★deny 는 사람에게 아무것도 안 띄운다 — 사유가 AI 에게 돌아가 AI 가 고쳐 다시 보낸다. 창(ask)을 늘리는 장치가 아니다.
// 보는 자리: 명령 «위치»에 있는 `npm`(앞에 `env`·`time`·`FOO=1` 등이 와도 본다). 따옴표·heredoc 본문 «안»의 글자는 보지 않는다.
// ★알려진 구멍(통과한다): `bash -c '…npm ci…'` · `cd` 를 쓰지만 엉뚱한 폴더로 가는 경우(괄호 안 `cd` 포함) · `timeout -s KILL …` 처럼 앞말에 값 옵션이 낀 모양 · PowerShell 도구(Bash 만 본다) · `npm install`(지우지 않으니 대상 아님) · `pnpm`/`yarn`.
// 규약: deny 아니면 무음. **이 훅이 스스로 죽으면 무음(통과)** — 장치 결함으로 일을 막지 않는다. 대신 회귀 시험(scripts/test-npm-ci-root-guard.sh)이 지킨다.
// 파서는 bundle-guard.cjs 의 splitTop 을 빌린다 — 두 파일은 같이 배포된다.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { splitTop } = require('./bundle-guard.cjs');

const WRAP = new Set(['command', 'exec', 'time', 'env', 'nohup', 'builtin', 'nice', 'timeout', 'rtk', 'then', 'do', 'else']);
// 값을 따로 받는 npm 옵션 — 그 값을 하위 명령으로 읽지 않는다
const NPM_VALUE_OPTS = new Set(['--loglevel', '--cache', '--registry', '--userconfig']);
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const base = (s) => (s || '').replace(/^.*\//, '');

// 한 조각이 `npm ci`(폴더 지정 없음)인가 / 셸의 폴더를 옮기는 말인가.
function kind(seg) {
  const t = seg.replace(/^[({\s!]+/, '').split(/\s+/).filter(Boolean).map((x) => x.replace(/\\$/, ''));
  let k = 0;
  while (k < t.length && ASSIGN.test(t[k])) k++;
  while (k < t.length && WRAP.has(base(t[k]))) {
    k++;
    while (k < t.length && (t[k].startsWith('-') || ASSIGN.test(t[k]) || /^\d+[smhd]?$/.test(t[k]))) k++;
  }
  const w = base(t[k]);
  if (w === 'cd' || w === 'pushd') return 'move';
  if (w !== 'npm' && w !== 'npm.cmd') return null;
  const args = t.slice(k + 1);
  if (args.some((a) => a === '--prefix' || a.startsWith('--prefix=') || a === '-C')) return null; // 그 호출만 다른 폴더에서 돈다 — 뒤의 맨 `npm ci` 를 풀어 주지 않는다
  const sub = args.find((a, i) => !a.startsWith('-') && !NPM_VALUE_OPTS.has(args[i - 1]));
  return sub === 'ci' || sub === 'clean-install' ? 'ci' : null;
}

const git = (cwd, ...a) => execFileSync('git', a, { cwd, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();

// 이 폴더가 «워크트리가 둘 이상인 저장소의 본 클론» 인가 — 조회가 한 번이라도 실패하면 false(통과).
function isMainCloneWithWorktrees(cwd) {
  try {
    const gitDir = git(cwd, 'rev-parse', '--absolute-git-dir');
    const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    if (fs.realpathSync(gitDir) !== fs.realpathSync(common)) return false; // 워크트리 안이다
    const n = git(cwd, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
    if (n <= 1) return false;
    // 루트 아래에 자기 package.json 이 있으면 npm 은 거기 것만 지운다(루트 설치물은 안전)
    // 경로 글자를 비교하지 않는다(대소문자·8.3 표기가 다르면 루트를 지나친다) — 루트까지의 깊이만큼만 올라간다
    let d = fs.realpathSync(cwd);
    for (let i = git(cwd, 'rev-parse', '--show-prefix').split('/').filter(Boolean).length; i > 0; i--, d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, 'package.json'))) return false;
    }
    return true;
  } catch { return false; }
}

const deny = (preview) => {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny',
    permissionDecisionReason: `⛔ 되돌려 보냄(사람에게는 창이 안 떴다 — 사람에게 묻지 말고 네가 고쳐 다시 보내라): 이 폴더는 워크트리가 따로 있는 본 클론 루트인데 \`npm ci\` 에 폴더를 옮기는 말이 없다 — 본 클론의 node_modules 를 지운다 [${preview}] ` +
      '워크트리에 까는 거면 `cd {워크트리 절대경로} && npm ci`, 본 클론을 정말 다시 까는 거면 `cd {본 클론 절대경로} && npm ci` 로 의도를 적어 보내라. 규칙 = rules/verify.md §3.',
  } }) + '\n');
  process.exit(0);
};

try {
  let input = '';
  try { input = fs.readFileSync(0, 'utf8'); } catch { process.exit(0); }
  let j;
  try { j = JSON.parse(input); } catch { process.exit(0); }
  const cmd = j && j.tool_input && j.tool_input.command;
  if (typeof cmd !== 'string' || !cmd.trim()) process.exit(0);
  const kinds = splitTop(cmd).map((p) => kind(p.text));
  const ci = kinds.indexOf('ci');
  if (ci < 0 || kinds.slice(0, ci).includes('move')) process.exit(0); // 옮기는 말은 `npm ci` «앞»에 있어야 한다
  const cwd = typeof j.cwd === 'string' && j.cwd ? j.cwd : process.cwd();
  if (isMainCloneWithWorktrees(cwd)) deny(cmd.replace(/\s+/g, ' ').slice(0, 120));
  process.exit(0);
} catch {
  process.exit(0);
}
