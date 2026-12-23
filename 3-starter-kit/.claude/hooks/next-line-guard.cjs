#!/usr/bin/env node
// Stop 훅 — 응답 마지막 «▶ 다음:» 줄에 AI 몫 명령(/inspect·/security-review)이 명령 형태로 들어 있으면 AI 에게 되돌려 보낸다.
// 왜 있나: «▶ 다음» 은 사람이 칠 명령 자리라, AI 가 할 화면 검사를 거기 적으면 사람에게 입력을 시키는 것으로 읽힌다.
// CLAUDE.md 글 규칙(«AI 몫 단계는 묻지 말고 실행»)이 긴 세션·압축 뒤에 풀려 재발했다(배포처 bnsone #708 3회 · dev 673 /done 8단계 3회 연속).
// 한 번만 되돌린다(stop_hook_active 면 통과 — 무한 반복 방지). 읽지 못하면 조용히 통과(응답을 막는 훅이 스스로 죽어 세션을 가두면 안 된다).
// 입력 = 공식 훅 문서 Stop: `last_assistant_message`(있으면) → 없으면 `transcript_path` JSONL 의 마지막 assistant 글.
//
// 두 번째 검사(배포처 bnsone #1991) — 긴 답(LONG_MIN 글자 이상)에 «생략한 것:» 줄이 없으면 되돌린다.
// 왜 있나: 쉬운 말로 줄이라고 하면 무엇을 뺐는지 표시 없이 일부만 말해 읽는 사람이 그게 전부인 줄 안다. 글 규칙만으론 긴 세션에서 풀린다.
// 한계: 줄이 «있는지»만 본다. 줄 내용이 사실인지·첫 줄이 쉬운 말인지는 기계가 못 가린다(사람의 지적으로 잡는다).
'use strict';

const fs = require('fs');

// AI 몫 명령 — 스킬 본문이 «AI 가 직접 실행»으로 정한 것만. 사람이 고를 명령(/todo·/done·/dev 등)은 넣지 마라.
// 앞 글자에 전각 콜론(：)·괄호도 둔다 — «▶ 다음：/inspect» 가 검사를 빠져나갔다(킷 800530c 리뷰 지적).
const AI_ONLY = /(^|[\s`'"(（«:：·,])\/(inspect|security-review)(?![\w-])/;
// 줄머리 장식: 인용(>)·강조(*_)·제목(#)·목록(-). «## ▶ 다음»·«- ▶ 다음» 도 같은 줄로 본다.
const NEXT = /^[\s>*_#-]*▶\s*다음/;
// «생략한 것:» 줄 — 줄머리 장식은 위와 같이 허용 + 번호(1.)·불릿(•)·표(|)·이모지, 콜론은 전각(：)·굵게(**생략한 것:**·**생략한 것**:)도 인정.
// 문장 중간 언급(«아래에 생략한 것: …»)은 줄로 안 친다. 사람이 자연스럽게 쓰는 모양이 헛 되돌림당하면 턴만 버린다(독립 리뷰 확정 · bnsone #1991).
const OMIT_LINE = /^[\s>*_#|•·\-\d.)(\p{Extended_Pictographic}\uFE0F]*생략한\s*것[\s*_]*[:：]/mu;
// «긴 답» 기준(글자 수, 코드포인트) — 근거 없는 초안값(bnsone #1991 가정 1). 써 보며 조정하고 시험 경계(499/500)도 함께 고친다.
const LONG_MIN = 500;

function lastAssistantText(input) {
  if (typeof input.last_assistant_message === 'string') return input.last_assistant_message;
  if (typeof input.transcript_path !== 'string') return '';
  let lines;
  try { lines = fs.readFileSync(input.transcript_path, 'utf8').split('\n'); } catch (e) { return ''; }
  for (let i = lines.length - 1; i >= 0; i--) {
    let e;
    try { e = JSON.parse(lines[i]); } catch (err) { continue; }
    if (!e || e.type !== 'assistant' || !e.message || !Array.isArray(e.message.content)) continue;
    const text = e.message.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
    if (text.trim()) return text;
  }
  return '';
}

// 반환: null(통과) | 되돌릴 사유 문자열
function decide(input) {
  if (input.stop_hook_active) return null;
  const text = lastAssistantText(input);
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1] || '';
  const m = NEXT.test(last) ? last.match(AI_ONLY) : null;
  if (m) return aiOnlyReason(m);
  if ([...text].length >= LONG_MIN && !OMIT_LINE.test(text)) return OMIT_REASON;
  return null;
}

const OMIT_REASON = '긴 답변인데 «생략한 것:» 줄이 없다(CLAUDE.md 세션 규칙 «긴 답은 끝에 생략한 것 한 줄»). '
  + '쉬운 말로 줄이느라 뺀 내용이 있으면 읽는 사람이 그게 전부인 줄 안다. 방금 답변에서 줄이거나 뺀 것이 있는지 돌아보고, '
  + '`생략한 것: 없음` 또는 `생략한 것: ○○, ○○ (궁금하면 "자세히")` 한 줄만 이어서 써라. 답변을 다시 쓰지 마라(같은 글이 두 번 나온다).';

function aiOnlyReason(m) {
  return `마지막 «▶ 다음:» 줄에 AI 몫 명령 /${m[2]} 가 명령 형태로 들어 있다 — 사람에게 입력을 시키는 것으로 읽힌다(CLAUDE.md «스킬 본문이 AI 몫으로 적은 단계는 묻지 말고 실행»). `
    + `지금 실행할 수 있으면 직접 실행하고 결과로 끝내라. 기다리는 중이면 행동 문장으로 고쳐 써라(예: «▶ 다음: 배포가 끝나면 제가 화면 검사를 이어서 합니다 — 기다리시면 됩니다»). 명령 이름을 그 줄에 쓰지 마라.`;
}

let raw = '';
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let input = {};
  try { input = JSON.parse(raw); } catch (e) { process.exit(0); }
  let reason = null;
  try { reason = decide(input); } catch (e) { process.exit(0); }
  if (reason) process.stdout.write(JSON.stringify({ decision: 'block', reason }) + '\n');
  process.exit(0);
});
