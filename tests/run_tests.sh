#!/usr/bin/env bash
# kr-investigator-skills 자동 검증 테스트 (가상사건 + 엣지케이스 회귀 테스트, 외부 패키지 불필요)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="${NODE_BIN:-$(command -v node || echo /usr/local/bin/node)}"
PY_BIN="${PY_BIN:-$(command -v python3 || echo /usr/bin/python3)}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

INDEX_JS="$ROOT/skills/investigation-guardrail/scripts/index_sentences.mjs"
LINT_JS="$ROOT/skills/statement-qa-designer/scripts/lint_qa.mjs"
REGS_PY="$ROOT/skills/investigation-guardrail/scripts/search_regs.py"
SAMPLE_CASE_1="$ROOT/examples/synthetic-case/01_신고서.md"
SAMPLE_REG="$ROOT/examples/sample-regulation.md"

assert_exit() {
  local expected="$1"
  shift
  local status=0
  "$@" > "$TMP/last_out.txt" 2> "$TMP/last_err.txt" || status=$?
  if [ "$status" -ne "$expected" ]; then
    echo "FAIL: 예상 종료 코드 $expected, 실제 $status — 명령: $*" >&2
    cat "$TMP/last_out.txt" "$TMP/last_err.txt" >&2
    exit 1
  fi
}

echo "[1/5] 구문 검사 (Node / Python, __pycache__ 격리)"
"$NODE_BIN" --check "$LINT_JS"
"$NODE_BIN" --check "$INDEX_JS"
PYTHONPYCACHEPREFIX="$TMP/pycache" "$PY_BIN" -m py_compile "$REGS_PY"

echo "[2/5] 원문 줄 색인 부여·제거, 파이프 체인 및 LF 기준 왕복(diff) 테스트"
assert_exit 0 "$NODE_BIN" "$INDEX_JS" --help
assert_exit 2 "$NODE_BIN" "$INDEX_JS" index "$TMP/missing_file.txt"
assert_exit 2 "$NODE_BIN" "$INDEX_JS" index "$SAMPLE_CASE_1" extra_arg

"$NODE_BIN" "$INDEX_JS" index "$SAMPLE_CASE_1" > "$TMP/indexed1.txt"
grep -q '^\[S001\]' "$TMP/indexed1.txt"
"$NODE_BIN" "$INDEX_JS" strip "$TMP/indexed1.txt" > "$TMP/stripped1.txt"
diff -u "$SAMPLE_CASE_1" "$TMP/stripped1.txt"

# node | node 직접 파이프 체인 (EAGAIN 회귀 테스트)
"$NODE_BIN" "$INDEX_JS" index "$SAMPLE_REG" | "$NODE_BIN" "$INDEX_JS" strip > "$TMP/piped_reg.md"
diff -u "$SAMPLE_REG" "$TMP/piped_reg.md"

# 멱등성 + 범위 표기 뒤 번호 이어쓰기 + 4개 백틱 코드블록 보호 확인
"$NODE_BIN" "$INDEX_JS" index "$TMP/indexed1.txt" > "$TMP/indexed1_twice.txt"
diff -u "$TMP/indexed1.txt" "$TMP/indexed1_twice.txt"
APPEND_OUT=$(printf '[S001-S003] 기존 참조\n새로 추가된 문장\n' | "$NODE_BIN" "$INDEX_JS" index)
echo "$APPEND_OUT" | grep -q '^\[S004\] 새로 추가된 문장$'

printf '````md\n```\n[S003] 코드블록 리터럴\n```\n````\n| 가   | 나       |\n본문  간격  유지  \n' > "$TMP/fence_src.md"
"$NODE_BIN" "$INDEX_JS" index "$TMP/fence_src.md" | "$NODE_BIN" "$INDEX_JS" strip > "$TMP/fence_out.md"
diff -u "$TMP/fence_src.md" "$TMP/fence_out.md"

echo "[3/5] 한글·공백 경로 및 심링크 실행 테스트"
mkdir -p "$TMP/바탕 화면"
ln -s "$INDEX_JS" "$TMP/바탕 화면/index_link.mjs"
ln -s "$LINT_JS" "$TMP/바탕 화면/lint_link.mjs"
SYM_IDX_OUT=$(printf '테스트 문장입니다.\n' | "$NODE_BIN" "$TMP/바탕 화면/index_link.mjs" index)
echo "$SYM_IDX_OUT" | grep -q '^\[S001\] 테스트 문장입니다\.$'
SYM_LINT_OUT=$(printf '문 1. 2026. 9. 18. 회의에 참석한 사실이 있습니까?\n답 :\n' | "$NODE_BIN" "$TMP/바탕 화면/lint_link.mjs")
echo "$SYM_LINT_OUT" | grep -q '\[OK\]'

echo "[4/5] 문답조서 문항 린터(lint_qa.mjs) 종료 코드·정확도·느린 파이프 테스트"
assert_exit 0 "$NODE_BIN" "$LINT_JS" --help
assert_exit 2 "$NODE_BIN" "$LINT_JS" "$TMP/missing_qa.md"
assert_exit 2 "$NODE_BIN" "$LINT_JS" "$SAMPLE_CASE_1" extra_arg

# 느린 파이프 입력 (EAGAIN 회귀 테스트)
(sleep 1; printf '문 1. 2026. 9. 18. 회의에 참석한 사실이 있습니까?\n답 :\n') | "$NODE_BIN" "$LINT_JS" > /dev/null

# 정상 문항 (exit 0)
cat << 'EOF' > "$TMP/qa_good.md"
문 1. 제출된 녹취록에 따르면 "머리가 비었느냐?"는 발언이 확인됩니다. 해당 발언을 한 사실이 있습니까?
답 :
문 2. 신고서에 기재된 '운영지원팀' 회의 발언 사실을 인정하십니까, 부인하십니까?
답 :
문 3. 참고인 진술에 따르면 "이럴 거면 그만둬라"고 말한 것으로 되어 있습니다. 당시 경위는 무엇입니까?
답 :
EOF
assert_exit 0 "$NODE_BIN" "$LINT_JS" "$TMP/qa_good.md"

# 품질 위반은 반드시 종료 코드 1 + 구체적 문항·사유 출력
"$PY_BIN" -c 'open("'"$TMP"'/qa_bom_bad.md", "wb").write("\ufeff**문 1.** 잘못을 인정하시죠?\r\n답 :\r\n".encode("utf-8"))'
assert_exit 1 "$NODE_BIN" "$LINT_JS" "$TMP/qa_bom_bad.md"
grep -q '문 1: 유도·평가형' "$TMP/last_out.txt"

# 인정·부인 병기 내 잘못·부당 전제 표현 차단 (exit 1)
printf '문 1. 잘못을 인정하십니까, 부인하십니까?\n답 :\n문 2. 부당하게 폭언한 사실을 인정합니까, 부인합니까?\n답 :\n' > "$TMP/qa_premise.md"
assert_exit 1 "$NODE_BIN" "$LINT_JS" "$TMP/qa_premise.md"
grep -q '문 1: 유도·평가형' "$TMP/last_out.txt"
grep -q '문 2: 유도·평가형' "$TMP/last_out.txt"

# 인용문 내부 단어 자기출처 우회, 짧은 인용, 작은따옴표 발언, 빈 문항, 하위 번호 차단 (exit 1)
cat << 'EOF' > "$TMP/qa_edge_bad.md"
문 1. "신고서를 찢어라"라고 말했습니까?
답 :
문 2. "나가"라고 했습니까?
답 :
문 3. '당장 나가라'라고 했습니까?
답 :
문 4.
답 :
문 5-1. 잘못을 인정하시죠?
답 :
EOF
assert_exit 1 "$NODE_BIN" "$LINT_JS" "$TMP/qa_edge_bad.md"
grep -q '문 1: 따옴표 인용 발언에 출처' "$TMP/last_out.txt"
grep -q '문 2: 따옴표 인용 발언에 출처' "$TMP/last_out.txt"
grep -q '문 3: 따옴표 인용 발언에 출처' "$TMP/last_out.txt"
grep -q '문 4: 질문 본문이 비어 있습니다' "$TMP/last_out.txt"
grep -q '문 5-1: 유도·평가형' "$TMP/last_out.txt"

# 리뷰 실측 미탐 사례: 의문사 묶음, ~잖아요, 부정 의문, 수단 명사 출처 위장, 감정어, 서식·답란·번호 중복, 결론 전제어 (exit 1)
cat << 'EOF' > "$TMP/qa_review_bad.md"
문 1. 언제, 어디서, 누구에게 그런 말을 했고 왜 그랬습니까?
답 :
문 2. 회의에서 폭언하셨잖아요?
답 :
문 3. 그날 신고인에게 고성을 지르지 않았습니까?
답 :
문 4. 당시 메신저로 "세차해 놔"라고 보낸 사실이 있습니까?
답 :
문 5. 그때 기분은 어떠셨습니까?
답 :
문 6. 얼마나 무서웠습니까?
답 :
**문 7.** 회의에 참석하였습니까?
문 7. 출장 일정을 알고 있었습니까?
답 :
문 8. 피신고인의 갑질 행위가 시작된 시점은 언제입니까?
답 :
EOF
assert_exit 1 "$NODE_BIN" "$LINT_JS" "$TMP/qa_review_bad.md"
for want in '문 1: 묶음 질문' '문 2: 유도·평가형' '문 3: 유도·평가형' '문 4: 따옴표 인용 발언에 출처' '문 5: 주관적 감정' '문 6: 주관적 감정' '문 7: 문항 앞 서식' '문 7: 다음 줄에 "답 :"' '문 7: 문항 번호 중복' '문 8: 유도·평가형'; do
  grep -qF "$want" "$TMP/last_out.txt" || { echo "FAIL: 미탐 회귀: $want" >&2; exit 1; }
done

# 중립 문항(몇 명·어떤 표현·인정 부인 병기·녹취록에서 확인)은 거짓 경보 없이 통과 (exit 0)
cat << 'EOF' > "$TMP/qa_review_good.md"
문 1. 당시 회의에서 신고인에게 구체적으로 어떤 표현을 사용하였습니까?
답 :
문 2. 신고 내용을 인정하십니까, 부인하십니까?
답 :
문 3. 회의 참석자는 몇 명이었습니까?
답 :
문 4. 녹취록에서 확인되는 "그만둬라"는 발언을 들은 사실이 있습니까?
답 :
EOF
assert_exit 0 "$NODE_BIN" "$LINT_JS" "$TMP/qa_review_good.md"

echo "[5/5] 로컬 규정 BM25 검색 및 조문 검증·교차참조·가지조문 테스트"
SEARCH_OUT=$("$PY_BIN" "$REGS_PY" search "$SAMPLE_REG" "직장 내 괴롭힘 폭언 징계" -k 2)
echo "$SEARCH_OUT" | head -n 1 | grep -q '제5조'
assert_exit 2 "$PY_BIN" "$REGS_PY" search "$SAMPLE_REG" "폭언" -k -1

# 정상 조문 + 확인된 외부 법령 + 같은 법 + "제5조의 3가지" 본조 유지 (exit 0)
printf '근로기준법 제76조의2, 형법 제311조, 같은 법 제312조 및 이 규정 제5조의 3가지 요건과 제18조에 따라 검토한다.\n' > "$TMP/good_draft.md"
assert_exit 0 "$PY_BIN" "$REGS_PY" verify "$SAMPLE_REG" "$TMP/good_draft.md"
grep -q '형법 제311조' "$TMP/last_out.txt"
grep -q '같은 법(형법) 제312조' "$TMP/last_out.txt"
grep -q '\[OK\] 등록 확인: 제5조, 제18조' "$TMP/last_out.txt"

# 미등록 조문(제99조, 조사기법 제98조, 가지조문 제5조의 99) 차단 확인 (exit 1)
printf '근로기준법 제1조, 「직장 내 괴롭힘 예방 및 조사 규정」 제99조, 조사기법 제98조, 제5조의 99에 따른다.\n' > "$TMP/bad_draft.md"
assert_exit 1 "$PY_BIN" "$REGS_PY" verify "$SAMPLE_REG" "$TMP/bad_draft.md"
grep -q '\[EXT\] 외부 법령(검증 제외): 근로기준법 제1조' "$TMP/last_out.txt"
grep -q '제99조' "$TMP/last_out.txt"
grep -q '제98조' "$TMP/last_out.txt"
grep -q '제5조의99' "$TMP/last_out.txt"

# 본문 교차참조('제99조(연계)는…', '**제98조(연계)**에…') 및 다음 줄 '의무를…'이 조문 파싱을 깨지 않는지 직접 verify로 검증
"$PY_BIN" -c 'open("'"$TMP"'/md_reg.md", "wb").write("\ufeff# 제1조（목적）\n의무를 정한다.\n제99조(연계)는 준용한다.\n**제98조(연계)**에 따른다.\n\n**제2조(정의)**\n정의 내용이다.\n".encode("utf-8"))'
printf '제1조 및 제2조를 적용한다.\n' > "$TMP/md_ok.md"
assert_exit 0 "$PY_BIN" "$REGS_PY" verify "$TMP/md_reg.md" "$TMP/md_ok.md"

printf '제99조 및 제98조를 적용한다.\n' > "$TMP/md_fake.md"
assert_exit 1 "$PY_BIN" "$REGS_PY" verify "$TMP/md_reg.md" "$TMP/md_fake.md"
grep -q '\[WARN\] 등록 규정에 없는 조문: 제99조, 제98조' "$TMP/last_out.txt"

# 리뷰 실측 거짓 통과 사례: 다른 규정·목록 밖 법령은 [OK] 가 아니라 확인 필요 (exit 1)
printf '인사규정 제5조와 취업규칙 제18조, 지방자치법 제5조에 따라 처리한다.\n' > "$TMP/other_reg.md"
assert_exit 1 "$PY_BIN" "$REGS_PY" verify "$SAMPLE_REG" "$TMP/other_reg.md"
grep -q '\[CHECK\].*인사규정 제5조' "$TMP/last_out.txt"
grep -q '\[CHECK\].*지방자치법 제5조' "$TMP/last_out.txt"
if grep -q '\[OK\]' "$TMP/last_out.txt"; then echo "FAIL: 다른 규정 인용이 [OK] 로 통과" >&2; exit 1; fi

# 연속 인용·동법 시행령은 외부 법령으로 이어받음 (exit 0), 조문 제목 불일치는 확인 필요 (exit 1)
printf '근로기준법 제76조의2 및 제76조의3, 동법 시행령 제5조를 본다.\n' > "$TMP/cont_law.md"
assert_exit 0 "$PY_BIN" "$REGS_PY" verify "$SAMPLE_REG" "$TMP/cont_law.md"
grep -q '근로기준법 제76조의3' "$TMP/last_out.txt"
printf '제5조(징계 기준)에 따라 요구한다.\n' > "$TMP/title_bad.md"
assert_exit 1 "$PY_BIN" "$REGS_PY" verify "$SAMPLE_REG" "$TMP/title_bad.md"
grep -q '조문 제목 불일치' "$TMP/last_out.txt"

# 법제처 형식(조 제목과 본문이 한 줄)도 조문으로 인식
printf '제1조(목적) 이 규정은 복무 기준을 정한다.\n제3조(금지) 직원은 폭언을 하여서는 아니 된다.\n' > "$TMP/sameline_reg.md"
"$PY_BIN" "$REGS_PY" search "$TMP/sameline_reg.md" "폭언" -k 1 | head -n 1 | grep -q '제3조(금지)'

# 조문 0개 파일은 종료 코드 2
printf '조문 형식이 전혀 없는 문서입니다.\n' > "$TMP/empty_reg.md"
assert_exit 2 "$PY_BIN" "$REGS_PY" search "$TMP/empty_reg.md" "문서"

echo "ALL_TESTS_PASSED"
