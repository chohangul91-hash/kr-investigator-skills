# kr-investigator-skills

**지어내는 AI는 조사 보고서에 쓸 수 없습니다.**

![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)
[![Version](https://img.shields.io/badge/release-v0.3.1-green.svg)](https://github.com/chohangul91-hash/kr-investigator-skills/releases/latest)
![Zero Dependencies](https://img.shields.io/badge/dependencies-none-brightgreen.svg)
[![tests](https://github.com/chohangul91-hash/kr-investigator-skills/actions/workflows/tests.yml/badge.svg)](https://github.com/chohangul91-hash/kr-investigator-skills/actions/workflows/tests.yml)

> 민감한 사건 기록과 진술서, 사내 규정집 사이에서 직접 조사 업무를 하는 현직 공공기관 조사관이 만들었습니다.

두서없는 신고서와 진술서를 두고 맨땅에서 문답서와 조사보고서를 쓰는 일은 늘 시간이 많이 듭니다. 그렇다고 AI를 써보자니 사건 기록은 외부 클라우드 AI에 올릴 수 없고, 로컬 AI에 맡기면 없는 사실이나 존재하지 않는 사내 규정 조항을 태연히 지어냅니다.

`kr-investigator-skills`는 **신고서 정리부터 문답조서·진술 대조표·조사결과보고서 초안 작성**을 실무 양식에 맞게 도와주고, 초안에 섞일 수 있는 **사실·인용·규정 조항 할루시네이션까지 오프라인 코드로 점검**하는 한국어 조사·감사 AI 스킬 4종과 검증 도구입니다. 외부 패키지 설치 없이 Node.js와 Python 기본 기능만으로 인터넷 없는 폐쇄망 PC에서도 바로 돌아갑니다.

> 쓸모 있었다면 GitHub ⭐ 하나 눌러주세요. 다른 조사·감사 실무자가 이 도구를 찾는 데 도움이 됩니다.

**목차**: [4단계 흐름](#4단계-흐름) · [포함 스킬](#포함-스킬) · [설치 및 사용](#설치-및-사용) · [가상사건으로 체험하기](#가상사건으로-체험하기) · [자주 묻는 질문](#자주-묻는-질문) · [보안 원칙](#보안-원칙-및-라이선스)

## 4단계 흐름

AI에게 보고서를 통째로 맡기지 않습니다. 실제 조사 순서대로 끊어서 일하고, **결론을 내리기 전에는 반드시 멈춰서 조사관에게 묻습니다.**

```text
[작업 전] 투입 전 검사(미리 들어 있는 번호·AI 지시문 의심 줄·인코딩) · 원문 줄 번호([신고-S001]) 붙이기 · 사내 규정에서 관련 조문만 뽑기
   ↓
1. 초기 정리        신고서에서 당사자 관계·시간순 경과·쟁점([I1], [I2]…) 정리
   ↓
2. 문답조서 작성    대상자별 질문 초안 작성 → 유도·묶음·출처 누락·서식 오류 자동 점검
   ↓
3. 보고서 작성      진술·증거 대조표 작성 → [필수 멈춤: 조사관 결정 파일 작성·게이트 검사] → 보고서 초안 완성
   ↓
[제출 전] 초안의 근거 번호·인용문·날짜·판정 원문 대조 · 수치·시각·부인/인정·말한 사람이 원문과 다른 듯한 곳 알림
          사내 규정 조·항·호·별표 실존 대조 · [S001] 번호 일괄 제거 · 남은 작업 표시·개인정보 검사
```

## 포함 스킬

| 스킬 | 하는 일 | 함께 들어 있는 것 |
| :--- | :--- | :--- |
| `skills/case-intake-analyzer` | 두서없는 신고서·민원에서 쟁점(`I1`, `I2`…)과 시효·관할 점검 정리 | `references/intake-schema.md` |
| `skills/statement-qa-designer` | 신고인·피신고인·참고인·서면 질문지 설계 및 5대 품질 자동 점검 | `references/qa-rules.md`, `scripts/lint_qa.mjs` |
| `skills/evidence-matrix-report` | 진술 대조표 → 조사관 결론 체크포인트(결정 파일 게이트) → 보고서 작성 및 부분 재작성 | `references/org-profile.example.md`, `scripts/gate.mjs` |
| `skills/investigation-guardrail` | 자료 투입 전 검사, 원문 줄 번호 부여·제거(위조 번호가 든 원본은 색인하지 않음), 초안 원문 대조, 로컬 사내 규정 검색·조문 실존 검증 및 제출 전 검사 | `references/cli-reference.md`, `scripts/preflight.mjs`, `scripts/index_sentences.mjs`, `scripts/check_draft.mjs`, `scripts/search_regs.py`, `scripts/final_check.mjs` |

## 설치 및 사용

`npm install`, `pip install` 없이 폴더 복사만으로 바로 씁니다. (Node.js 18+, Python 3.8+)

인터넷이 안 되는 PC에는 [최신 릴리스](https://github.com/chohangul91-hash/kr-investigator-skills/releases/latest)의 `Source code (zip)`을 받아 옮기면 됩니다. 릴리스마다 CI 4개 환경(Ubuntu·Windows × 최소·최신 버전)을 통과한 상태이고, 릴리스 노트에 무엇이 더 엄격해졌는지 적혀 있습니다.

- **로컬 LLM (Ollama 등 폐쇄망 — 실제 사건 처리 권장)**: `SKILL.md` 본문(필요 시 `references/` 포함)을 시스템 프롬프트에 넣고, 동봉 스크립트를 전·후처리로 실행
- **Claude Code / Codex / Gemini (가상사건 체험·로컬 모델 연결 시)**: `skills/<스킬명>`을 각 에이전트의 스킬 디렉터리(`~/.claude/skills/`, `~/.codex/skills/` 등)에 복사 *(실제 사건 기록은 외부 클라우드 전송 금지 — `SECURITY.md` 참고)*

```bash
# 가상사건 샘플과 엣지케이스 7단계 자동 검증 (Windows는 Git Bash 또는 WSL)
./tests/run_tests.sh
```

같은 테스트가 GitHub Actions에서 변경마다 Ubuntu·Windows(Git Bash), Node 18·Python 3.8과 최신 버전으로 실행됩니다.

## 가상사건으로 체험하기

`examples/synthetic-case/`에 진술이 일부 엇갈리도록 의도적으로 만든 가상사건 샘플(`01_신고서.md`, `02_진술요지_및_증거.md`)과 가상 규정(`examples/sample-regulation.md`)이 들어 있습니다. 아래처럼 요청해 보세요.

> `examples/synthetic-case/01_신고서.md`, `examples/synthetic-case/02_진술요지_및_증거.md`, `examples/sample-regulation.md`를 바탕으로 `evidence-matrix-report` 스킬에 따라 1단계(사건 개요·진술 대조표)와 2단계 체크포인트까지 작성해 줘.

<details>
<summary>2단계 조사관 체크포인트 출력 예시 보기</summary>

```markdown
### 2단계 체크포인트: 쟁점별 결론 방향 및 조치 방향을 지정해 주세요

- **[I1] 공개 회의 중 폭언 및 인격 모독**
  - 처리 구분: `본안` / `부수 사항` / `제외`
  - 결론 방향: `AI 잠정 의견(조사관 확정 필요)` / `인정` / `일부 인정` / `불인정` / `판단유보`
- **[I2] 근무시간 외 사적 심부름 지시**
  - 처리 구분: `본안` / `부수 사항` / `제외`
  - 결론 방향: `AI 잠정 의견(조사관 확정 필요)` / `인정` / `일부 인정` / `불인정` / `판단유보`
- **전체 조치 방향**: `쟁점 결론에 따른 잠정안` / `중징계 요구` / `경징계 요구` / `징계·시정 요구` / `기각(종결)` / `일부 요구 · 일부 기각` / `판단유보` (+ 제도개선 권고 병행 여부)
```

</details>

`03_대조표.md`(1단계), `04_decisions.json`(2단계 조사관 결정), `05_보고서_초안.md`(3단계)는 같은 사건의 단계별 결과 예시입니다. 게이트와 원문 대조를 직접 돌려 볼 수 있습니다.

```bash
# 저장소 루트에서 실행. 색인본은 git이 무시하는 tmp/ 에 둔다
G=skills/investigation-guardrail/scripts; E=examples/synthetic-case; mkdir -p tmp
node $G/index_sentences.mjs index --prefix 신고 $E/01_신고서.md > tmp/신고서.indexed.md
node $G/index_sentences.mjs index --prefix 진술 $E/02_진술요지_및_증거.md > tmp/진술.indexed.md
node skills/evidence-matrix-report/scripts/gate.mjs $E/03_대조표.md $E/04_decisions.json --src tmp/신고서.indexed.md --src tmp/진술.indexed.md
node $G/check_draft.mjs --src tmp/신고서.indexed.md --src tmp/진술.indexed.md --decisions $E/04_decisions.json $E/05_보고서_초안.md
```

## 자주 묻는 질문

**Q. 인터넷이 완전히 막힌 폐쇄망 PC에서도 되나요?**  
됩니다. 모든 검증 스크립트는 외부 통신 코드가 없고 외부 패키지 설치도 필요 없습니다. Ollama 같은 로컬 모델과 함께 오프라인에서 그대로 쓰면 됩니다.

**Q. 실제 사건 기록을 외부 AI(ChatGPT·Claude 등)에 올려도 되나요?**  
안 됩니다. 개인정보와 미공개 사건 기록은 반드시 내 PC 로컬 AI 또는 기관이 승인한 폐쇄형 환경에서만 처리해야 합니다. 자세한 기준은 `SECURITY.md`를 참고하세요.

**Q. 우리 기관 양식과 규정에 맞게 바꿀 수 있나요?**  
`skills/evidence-matrix-report/references/org-profile.example.md`를 복사해 소속 기관명, 보고서 명칭, 조치 기준, 문체를 채워 함께 첨부하면 됩니다.

**Q. AI가 사실관계를 잘못 판단하면 어떡하나요?**  
이 도구는 조사관을 대신해 결론을 내리지 않습니다. 대조표 작성 후 반드시 멈춰 조사관의 판단 방향을 결정 파일로 받고(빈칸이 있으면 게이트가 3단계 입력을 만들지 않음), 초안의 근거 번호·인용문·날짜·판정을 원문·조사관 결정과 코드로 대조합니다. 인원·금액·시각이나 부인을 인정으로 바꿔 쓴 문장처럼 원문과 달라 보이는 곳은 `[확인 필요]`로 알려 줍니다. 다만 표현만 보고 견주는 것이라 놓치는 오류가 있습니다. 이름, 요건 판단과 인용의 문맥은 사람이 확인합니다.

## 보안 원칙 및 라이선스

- 보안 정책 및 취약점 제보: [`SECURITY.md`](SECURITY.md)
- 변경 이력: [Releases](https://github.com/chohangul91-hash/kr-investigator-skills/releases) (버전별 수정 내용과 검증 결과)
- 라이선스: [`MIT License`](LICENSE)
