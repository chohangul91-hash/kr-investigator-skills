# kr-investigator-skills

공공기관 감사실, 인권센터, 윤리·고충처리위원회, 기업 윤리경영·노무 조사 실무자를 위한 **한국어 조사·감사 AI 스킬셋**입니다.

단순 프롬프트 모음이 아니라 **① 초기 쟁점 분석 → ② 문답조서 설계·린터 → ③ 진술 대조표 & 조사관 결론 체크포인트 → ④ 줄 단위 색인·로컬 규정 BM25 검증**까지 실제 조사 실무 파이프라인을 표준 에이전트 스킬(`SKILL.md`)과 무의존성 CLI 스크립트(Node.js · Python 표준 라이브러리)로 정리했습니다.

## 포함 스킬 (4종)

| 스킬 | 포함 스크립트 · 레퍼런스 | 설명 |
| :--- | :--- | :--- |
| `skills/case-intake-analyzer` | `references/intake-schema.md` | 신고서·민원 초기 분석 및 고유 쟁점(`I1`, `I2`…) 구조화 |
| `skills/statement-qa-designer` | `references/qa-rules.md`, `scripts/lint_qa.mjs` | 신고인·피신고인·참고인·서면 문답조서 설계 및 5대 문항 품질 자동 점검 |
| `skills/evidence-matrix-report` | `references/org-profile.example.md` | 진술 대조표 → 조사관 결론 방향 확정 체크포인트 → 조사결과보고서 작성 및 부분 재작성 |
| `skills/investigation-guardrail` | `scripts/index_sentences.mjs`, `scripts/search_regs.py` | `[S001]` 원문 줄 색인 부여·제거 및 한국어 Bigram BM25 로컬 규정 검색·인용 검증 |

## 권장 실행 순서

```text
[초안 전] investigation-guardrail (원문 줄 색인 부여 · 관련 규정 검색)
   ↓
① case-intake-analyzer       (신고서 초기 분석, [I1]·[I2]… 쟁점 ID 부여)
   ↓
② statement-qa-designer      (대상자별 문답조서 설계 + lint_qa.mjs 5대 품질 점검)
   ↓
③ evidence-matrix-report     (진술 대조표 → 조사관 결론 체크포인트 → 보고서 작성)
   ↓
[제출 전] investigation-guardrail (인용 조문 실존 검증 · [S###] 색인 일괄 제거)
```

## 설치 및 사용 방법

### Claude Code / Codex / Gemini 에이전트 환경
사용하려는 스킬 폴더(`skills/<스킬명>`)를 각 도구의 스킬 디렉터리에 복사합니다.

- **Claude Code**: `~/.claude/skills/` (전역) 또는 프로젝트 루트의 `.claude/skills/`
- **Codex**: `~/.codex/skills/`
- **Gemini**: 사용 중인 에이전트/CLI의 스킬 디렉터리에 `skills/<스킬명>` 복사

### 로컬 LLM (Ollama 등 폐쇄망 환경)
실제 사건 기록을 다룰 때는 외부 클라우드 대신 로컬 환경에서 `SKILL.md` 본문(필요 시 해당 스킬의 `references/` 문서 포함)을 시스템 프롬프트(또는 Ollama `Modelfile`의 `SYSTEM` 지시문)에 넣고, 동봉된 CLI 스크립트를 전·후처리로 실행합니다.

### 가상사건으로 바로 체험하기
`examples/synthetic-case/`에는 사실관계가 일부 어긋나도록 의도적으로 설계한 가상사건 샘플(`01_신고서.md`, `02_진술요지_및_증거.md`)이 들어 있습니다. 아래와 같이 요청하면 1단계 진술 대조표와 2단계 체크포인트에서 멈추는 흐름을 확인할 수 있습니다.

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

## 빠른 검증 (자동 테스트)

외부 패키지(`npm install`, `pip install`) 없이 Node.js(18+)와 Python 3.8+만으로 모든 스크립트와 엣지케이스를 검증할 수 있습니다. (Windows에서는 Git Bash 또는 WSL에서 실행하세요.)

```bash
./tests/run_tests.sh
```

- **가상사건 샘플**: `examples/synthetic-case/01_신고서.md`, `02_진술요지_및_증거.md`
- **가상 규정 샘플**: `examples/sample-regulation.md`
- **기관별 커스터마이징**: `skills/evidence-matrix-report/references/org-profile.example.md`를 소속 기관 규정에 맞게 수정해 함께 첨부하세요.

## 보안 원칙

자세한 내용은 `SECURITY.md`를 참고하세요. **실제 사건 자료와 개인정보가 포함된 문서는 외부 클라우드 LLM에 업로드하지 말고, 반드시 Ollama 등 로컬 LLM 또는 기관 승인 폐쇄형 환경에서 사용해야 합니다.**

## 라이선스

MIT License
