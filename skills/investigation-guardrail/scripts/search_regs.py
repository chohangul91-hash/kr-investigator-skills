#!/usr/bin/env python3
"""로컬 규정 한국어 2음절(Bigram) BM25 검색 및 초안 인용 조문 검증 CLI (표준 라이브러리 전용)

사용법:
  python3 search_regs.py search <규정파일.md> "<검색어>" [-k 5]
  python3 search_regs.py verify <규정파일.md> <보고서초안.md> [--external 법령명 ...] [--name 규정약칭 ...]

verify 출력: [OK] 등록 확인 · [EXT] 외부 법령(검증 제외) · [CHECK] 확인 필요(타 규정·목록 밖 법령, 조문 제목 불일치)
            · [WARN] 등록 규정에 없는 조문, 없는 항·호, 없는 별표·별지, 삭제된 조문 · [참고] 확인하지 못한 별표, 조문 인용을 찾지 못함
종료 코드: 0 통과 · 1 [CHECK] 또는 [WARN] 있음 · 2 사용법·파일·인코딩 오류
"""
import argparse
import bisect
import math
import re
import sys
import unicodedata
from collections import Counter

# 조문 제목 괄호: 한 겹 중첩까지 허용("제3조(징계(경고 포함)의 기준)"). 규정 본문 파싱에서는 대괄호([목적], 【목적】)도 허용
TITLE_PAT = r'[(（]((?:[^()（）\n]|[(（][^()（）\n]*[)）])+)[)）]'
REG_TITLE_PAT = r'(?:[(（]((?:[^()（）\n]|[(（][^()（）\n]*[)）])+)[)）]|[\[【]([^\[\]【】\n]+)[\]】])'
# 줄 맨 앞의 "제○조(제목)"을 조문 경계로 인식한다. 법제처 형식처럼 같은 줄에 본문이 이어져도 되지만,
# 닫는 괄호 바로 뒤에 조사가 붙은 본문 교차참조("제99조(연계)는 준용한다")는 경계로 보지 않는다
ARTICLE_HEAD_LINE_RE = re.compile(
    r'^(제\s*\d+\s*조(?:\s*의\s*\d+)?)\s*' + REG_TITLE_PAT + r'(?:(?:[ \t]+|(?=[①-⑳㉑-㉟]))(\S.*))?$'
)
# 비제목 줄에서 "제15조(예외) 제1항에 해당하는 …"처럼 항·호·목 + 조사로 이어지는 본문 교차참조
CROSS_REF_TAIL_RE = re.compile(
    r'^제\s*\d+\s*(?:항|호|목)(?:\s*의\s*\d+)?(?:\s*(?:제\s*\d+\s*(?:항|호|목)|[가-하]목))*\s*(?:에|의|을|를|은|는|이|가|와|과|로|으로|부터|까지)'
)
# 삭제된 조문·항·호·목 판별: 단독 삭제("삭제", "삭제 <2025. 1. 1.>")와 연혁 괄호("<2025. 1. 1. 삭제>", "<개정 2020. 1. 1.><삭제 2025. 1. 1.>",
# "[삭제 <2025. 6. 1.>]", "<폐지 2025. 1. 1.>")를 구조적으로 판별한다. "<삭제 2018. 1. 1., 신설 2022. 1. 1.>"처럼 재신설된 조문은 유효 조문으로 유지
HIST_CLAUSE_RE = re.compile(
    r'^(?:[\d.,;/·\- \t년월일]|제[ \t]*\d+[ \t]*호|전문|전부|일부|타법|제목|본[조항호목]|규정|법률|조례|규칙|시행령|시행규칙|이동|종전|의하여|따라|으로|로|에|개[ \t]*정|신[ \t]*설|삭[ \t]*제|폐[ \t]*지)+$'
)
HIST_EVENT_RE = re.compile(r'삭[ \t]*제|폐[ \t]*지|신[ \t]*설|개[ \t]*정')
HIST_BRACKET_ONE_RE = re.compile(r'[<〈《(（\[]([^>〉》)）\]\n]{1,160})[>〉》)）\]]')
HIST_BRACKETS_ONLY_RE = re.compile(r'^(?:[<〈《(（\[][^>〉》)）\]\n]{1,160}[>〉》)）\]][ \t]*)+$')
BARE_DELETE_ONLY_RE = re.compile(r'^(?:삭[ \t]*제|폐[ \t]*지)(?:[ \t]*(?:[<〈《(（\[][^>〉》)）\]\n]*[>〉》)）\]][ \t]*)+|\.)?[ \t]*$')
DELETED_HEAD_PREFIX_RE = re.compile(
    r'^(제\s*\d+\s*조(?:\s*의\s*\d+)?)\s*(?:' + REG_TITLE_PAT + r'\s*)?(.+)$'
)
DELETED_TITLE_RE = re.compile(r'^\s*(?:삭\s*제|폐\s*지)\s*$')
ITEM_DEL_TOKEN_RE = re.compile(
    r'[ \t]*(?:(?:[<〈《(（\[][^>〉》)）\]\n]{1,160}[>〉》)）\]][ \t]*)+'
    r'|(?:삭[ \t]*제|폐[ \t]*지)(?:[ \t]*(?:[<〈《(（\[][^>〉》)）\]\n]*[>〉》)）\]][ \t]*)+|\.)?)'
    r'(?=[ \t]*(?:[①-⑳㉑-㉟]|\d{1,2}(?:의\d{1,2})?\.\s|[가나다라마바사아자차카타파하]\.\s|\n|$))'
)


def is_deletion_only(text):
    s = (text or '').strip()
    if not s:
        return False
    if BARE_DELETE_ONLY_RE.match(s):
        return True
    if not HIST_BRACKETS_ONLY_RE.match(s):
        return False
    inners = HIST_BRACKET_ONE_RE.findall(s)
    if not inners:
        return False
    events = []
    for inner in inners:
        if not HIST_CLAUSE_RE.match(inner):
            return False
        events.extend(HIST_EVENT_RE.findall(inner))
    return bool(events) and re.fullmatch(r'삭[ \t]*제|폐[ \t]*지', events[-1]) is not None


def is_deleted_title(title):
    t = (title or '').strip()
    if not t:
        return False
    return bool(DELETED_TITLE_RE.match(t) or is_deletion_only(t) or is_deletion_only(f'[{t}]'))


def match_deleted_line(candidate):
    m = DELETED_HEAD_PREFIX_RE.match(candidate)
    if m and is_deletion_only(m.group(4)):
        return m
    return None


def item_is_deleted(text, pos):
    m = ITEM_DEL_TOKEN_RE.match(text, pos)
    return bool(m and is_deletion_only(m.group(0)))


# 조문 본문의 항(①·①의2)·호(1. 또는 2의2.)·목(가.) 머리. 호·목은 한 줄로 이어 붙은 것도 차례가 맞으면 인정한다
MOK_ORDER = '가나다라마바사아자차카타파하'
ITEM_RE = re.compile(
    r'(?P<h>[①-⑳㉑-㉟])(?:[ \t]*의[ \t]*(?P<hsub>\d+))?'
    r'|(?P<line>^[ \t]*)?(?<![\d.])(?<!\d\.[ \t])(?P<o>\d{1,2}(?:의\d{1,2})?)\.(?=\s)'
    r'|(?P<mline>^[ \t]*)?(?<![가-힣A-Za-z0-9.])(?P<m>[가나다라마바사아자차카타파하])\.(?=\s)',
    re.M
)
# 별표·별지 머리줄 판별(parse_articles 와 article_items 가 공용):
# 명시 머리줄([별표 1], ## 별표 1, 단독 굵은 **별표 1 …**)과 단독 평문 머리줄을 구분하고,
# 본문 속 강조(**별표 1** … 적용한다.)·글머리(* 별표 2 …)·줄바꿈 참조(괄호/조사/항 계속)는 제외한다
ANNEX_NUM_PAT = (
    r'별[ \t]*(?:표(?:[ \t]*(?:제[ \t]*)?\d+(?:[ \t]*의[ \t]*\d+)?)?'
    r'|지(?:[ \t]*제[ \t]*\d+(?:[ \t]*의[ \t]*\d+)?[ \t]*호(?:[ \t]*서식)?|[ \t]*서식(?:[ \t]*\d+)?))'
)
ANNEX_REF_TAIL_RE = re.compile(
    r'(?:(?:다|요|함|임|음|됨|것)\.[ \t]*$'
    r'|(?:의하여|의한|따라|따른|규정[에을]|기준[에을]|적용|준용|정하|처분|하며|하고|이고|으로|에서|까지|부터|을|를|에|에게|이나|거나)[ \t]*$'
    r'|[(（][ \t]*이하[ \t]*["“\'‘「][^"”\'’」\n]{1,30}["”\'’」][ \t]*이?라[ \t]*(?:한다|함)[ \t]*[)）][ \t]*$)'
)
ANNEX_PARTICLE_AFTER_RE = re.compile(
    r'^(?:[ \t]*(?:및|또는|와|과)[ \t]*별|\*{0,2}(?:과|와|에|의|을|를|은|는|이|가|로|으로|에서|까지|부터)(?=[\s.,]|$))'
)
ANNEX_BOUNDARY_AFTER_RE = re.compile(r'^[ \t]*(?:\*{0,2}$|\*{0,2}[ \t]|[(（:\-—])')
ANNEX_STRONG_BRACKET_RE = re.compile(
    r'^[ \t]*[#* \t]*(?:[■□◆][^\[\]<〈\n]{0,40})?[\[<〈][ \t]*별[ \t]*[표지][^\]>〉\n]{0,20}[\]>〉]'
)
ANNEX_STRONG_MD_RE = re.compile(r'^[ \t]*#{1,6}[ \t]+' + ANNEX_NUM_PAT)
ANNEX_STRONG_BOLD_RE = re.compile(r'^[ \t]*\*\*[ \t]*(' + ANNEX_NUM_PAT + r'(?:[ \t]+[^*\n]{1,60})?)\*\*[ \t]*$')
ANNEX_BARE_RE = re.compile(r'^[ \t]*' + ANNEX_NUM_PAT)
ANNEX_NEXT_CONT_RE = re.compile(
    r'^(?:[①-⑳㉑-㉟]|에[ \t]*(?:따라|따른|의하|의한|서|는|도)|의[ \t]|을[ \t]|를[ \t]|와[ \t]|과[ \t]|로[ \t]|으로[ \t]|에서[ \t]|까지[ \t]|부터[ \t])'
)


def is_annex_heading(lines, idx):
    line = lines[idx]
    m = ANNEX_STRONG_BRACKET_RE.match(line)
    if m:
        rest = line[m.end():]
        return not ANNEX_PARTICLE_AFTER_RE.match(rest) and bool(ANNEX_BOUNDARY_AFTER_RE.match(rest))
    m = ANNEX_STRONG_MD_RE.match(line)
    if m:
        rest = line[m.end():]
        return (
            not ANNEX_PARTICLE_AFTER_RE.match(rest)
            and bool(ANNEX_BOUNDARY_AFTER_RE.match(rest))
            and not ANNEX_REF_TAIL_RE.search(line)
        )
    m = ANNEX_STRONG_BOLD_RE.match(line)
    if m:
        inner = m.group(1)
        bm = ANNEX_BARE_RE.match(inner)
        if not bm:
            return False
        rest = inner[bm.end():]
        return (
            not ANNEX_PARTICLE_AFTER_RE.match(rest)
            and bool(ANNEX_BOUNDARY_AFTER_RE.match(rest))
            and not ANNEX_REF_TAIL_RE.search(inner)
        )
    m = ANNEX_BARE_RE.match(line)
    if not m:
        return False
    rest = line[m.end():]
    if ANNEX_PARTICLE_AFTER_RE.match(rest) or not ANNEX_BOUNDARY_AFTER_RE.match(rest) or ANNEX_REF_TAIL_RE.search(line):
        return False
    # 평문 본문에서 다음 비공백 줄이 항 기호(②)·연결 조사(에 따라…)이거나 앞 문맥의 "각 호" 뒤 1. 목록이면 별표 머리줄이 아닌 본문 참조다
    for j in range(idx + 1, len(lines)):
        nxt = lines[j].strip()
        if not nxt:
            continue
        if ANNEX_NEXT_CONT_RE.match(nxt):
            return False
        if re.match(r'^1[.)][ \t]', nxt) and any(re.search(r'각[ \t]*호', lines[k]) for k in range(max(0, idx - 5), idx)):
            return False
        break
    return True


# 인용의 항·호·목: 조 번호(제목) 바로 뒤에 이어질 때만 읽는다(가지항 제1항의2, 축약 범위 제1~3호·가~다목 포함).
# "을 제7호증", "제1호가 목적으로", "제1호의 2배"는 아니다
ITEM_RANGE_SEP_PAT = r'(?:[~∼～\-–－]|내지|[,·ㆍ])'
ITEM_NUM_EXPR_PAT = r'\d+(?:[ \t]*' + ITEM_RANGE_SEP_PAT + r'[ \t]*\d+)*'
ITEM_CIRCLED_EXPR_PAT = r'[①-⑳㉑-㉟](?:[ \t]*' + ITEM_RANGE_SEP_PAT + r'[ \t]*[①-⑳㉑-㉟])*'
ITEM_MOK_EXPR_PAT = r'[가나다라마바사아자차카타파하](?:[ \t]*' + ITEM_RANGE_SEP_PAT + r'[ \t]*[가나다라마바사아자차카타파하])*'
ITEM_SUB_GUARD_PAT = r'(?!\d|[ \t]*(?:가지|개|건|명|회|차|항|호|일|월|년|원|배|번|분의|%))'
CITE_MOD_PAT = r'(?:단서|본문|전단|후단|중|각[ \t]*[호목](?:[ \t]*외의[ \t]*부분)?|[(（][ \t]*(?:단서|본문|전단|후단)[ \t]*[)）])'
CITE_SEP_PAT = r'(?:,|·|ㆍ|및|와|과|또는|내지|부터|까지|[~∼～\-–－])'
CITE_ITEM_RE = re.compile(
    r'(?:[ \t]*(?:' + CITE_MOD_PAT + r'|의))*'
    r'(?:(?P<sep>(?:[ \t]*' + CITE_SEP_PAT + r')+)(?:[ \t]*(?:' + CITE_MOD_PAT + r'|의))*)?'
    r'[ \t]*'
    r'(?:(?:제[ \t]*)?(?P<n>' + ITEM_NUM_EXPR_PAT + r')[ \t]*'
    r'(?P<unit>항(?!목)|호(?!증|실|선|기|수|[ \t]*(?:서식|안건|의안)))'
    r'(?:[ \t]*의[ \t]*(?P<sub>\d+)' + ITEM_SUB_GUARD_PAT + r')?'
    r'|(?P<ch>' + ITEM_CIRCLED_EXPR_PAT + r')(?:[ \t]*항(?!목))?(?:[ \t]*의[ \t]*(?P<chsub>\d+)' + ITEM_SUB_GUARD_PAT + r')?(?![ \t]*항목)'
    r'|(?:제[ \t]*)?(?P<m>' + ITEM_MOK_EXPR_PAT + r')목(?!적|록|표|소리))'
)
RANGE_ONLY_SEP_RE = re.compile(r'^[ \t]*(?:[~∼～\-–－]|내지|부터)[ \t]*$')
ARTICLE_RANGE_BETWEEN_RE = re.compile(
    r'^[ \t]*(?:[(（][^()（）\n]{1,40}[)）][ \t]*|[\[【][^\[\]【】\n]{1,40}[\]】][ \t]*)?(?:[~∼～\-–－]|내지|부터)[ \t]*$'
)
# 초안에서 정한 줄임말: 「규정 이름」(이하 "조사규정"이라 한다)
ALIAS_RE = re.compile(r'[(（][ \t]*이하[ \t]*["“\'‘「『]([^"”\'’」』\n]{2,30})["”\'’」』]')
# "부칙", "부칙 <제10호, 2026. 1. 1.>" 줄 및 한 줄 "부칙 제1조(시행일) …": 이후 조문은 본칙과 따로 관리한다
APPENDIX_LINE_RE = re.compile(r'^부\s*칙(?:\s*[<〈《(（\[].*)?$')
APPENDIX_INLINE_RE = re.compile(r'^(부\s*칙(?:\s*[<〈《(（\[][^>〉》)）\]\n]{1,60}[>〉》)）\]])*)\s+(제\s*\d+\s*조.*)$')
APPENDIX_TAG_RE = re.compile(
    r'제[ \t]*(\d+)[ \t]*호'
    r'|((?:19|20)\d{2})(?:\.[ \t]*(\d{1,2})\.[ \t]*(\d{1,2})\.?|([-/])[ \t]*(\d{1,2})\5[ \t]*(\d{1,2})|[ \t]*년[ \t]*(\d{1,2})[ \t]*월[ \t]*(\d{1,2})[ \t]*일)'
)
# 공백 포함 가지조문("제5조의 99")을 인식하되 "제5조의 3가지", "제5조의 12가지" 같은 수량·단위 표현은 본조("제5조")로 유지한다
CITE_RE = re.compile(
    r'제\s*(\d+)\s*조(?:\s*의\s*(\d+)(?!\d|\s*(?:가지|개|건|명|회|차|항|호|목|일|월|년|원|배|번)))?'
)
REL_TAIL_PAT = r'(?=$|[^가-힣]|제[ \t]*\d|[가나다라마바사아자차카타파하]목|(?:에(?:서는|서|는|도)?|의|을|를|은|는|이|가|와|과|로|으로|도|만|부터|까지)(?![가-힣]))'
REL_REF_RE = re.compile(
    r'(?<![가-힣A-Za-z0-9])'
    r'(?:'
    r'(?P<jo>(?:같은[ \t]*조|동[ \t]*조))' + REL_TAIL_PAT + r'(?:[ \t]*(?P<johang>(?:같은[ \t]*항|동[ \t]*항))' + REL_TAIL_PAT + r')?'
    r'|(?P<hang>(?:같은[ \t]*항|동[ \t]*항))' + REL_TAIL_PAT
    + r'|(?P<ho>(?:같은[ \t]*호|동[ \t]*호))' + REL_TAIL_PAT
    + r')'
)
INLINE_MD_RE = re.compile(
    r'`([^`\n]+)`'
    r'|\*\*\*([^*\n]+)\*\*\*'
    r'|___([^_\n]+)___'
    r'|\*\*([^*\n]+)\*\*'
    r'|__([^_\n]+)__'
    r'|~~([^~\n]+)~~'
    r'|(?<!\*)\*(?![*\s])([^\s*](?:[^*\n]*[^\s*])?)\*(?!\*)'
    r'|(?<![A-Za-z0-9_])_(?![_\s])([^\s_](?:[^_\n]*[^\s_])?)_(?![A-Za-z0-9_])'
)
WRAP_PAIRS = (('「', '」'), ('『', '』'), ('《', '》'), ('<', '>'), ('〈', '〉'), ('【', '】'), ('"', '"'), ('“', '”'), ("'", "'"), ('‘', '’'))
# 인용 앞을 살펴보는 범위(긴 「법령명」과 괄호 개정 표기까지 들어가도록)
PREFIX_WINDOW = 96
# 실무에서 자주 인용되는 확인된 외부 법령명(일반 명사 "조사기법", "처리방법" 오분류 방지)
KNOWN_EXT_LAWS = (
    '근로기준법', '남녀고용평등과 일·가정 양립 지원에 관한 법률', '남녀고용평등법',
    '산업안전보건법', '국가공무원법', '지방공무원법', '공공기관의 운영에 관한 법률',
    '부정청탁 및 금품등 수수의 금지에 관한 법률', '청탁금지법', '공직자의 이해충돌 방지법', '이해충돌방지법',
    '개인정보 보호법', '개인정보보호법', '정보통신망 이용촉진 및 정보보호 등에 관한 법률', '정보통신망법',
    '성폭력범죄의 처벌 등에 관한 특례법', '성폭력처벌법', '스토킹범죄의 처벌 등에 관한 법률', '스토킹처벌법',
    '공익신고자 보호법', '부패방지 및 국민권익위원회의 설치와 운영에 관한 법률', '부패방지권익위법',
    '노동조합 및 노동관계조정법', '채용절차의 공정화에 관한 법률', '행정절차법', '공공감사법',
    '공공감사에 관한 법률', '형법', '민법', '헌법', '상법',
)
# 법률·시행령·시행규칙·조례로 끝나는 이름은 외부 법령으로 본다("근로기준법 시행령"처럼 띄어 쓴 공식 명칭 포함)
EXT_SUFFIX_RE = re.compile(
    r'(?:「[^」\n]{1,40}(?:법률|시행령|시행규칙|조례)」'
    r'|[가-힣A-Za-z0-9·ㆍ・]{2,24}(?:법률|시행령|시행규칙|조례)'
    r'|[가-힣A-Za-z0-9·ㆍ・]{1,24}법[ \t]+(?:시행령|시행규칙))\s*$'
)
SUB_LAW_TAIL_RE = re.compile(r'[ \t]+(시행령|시행규칙)$')
# "같은 법", "동법 시행령": 단어 중간("노동법")은 제외
SAME_LAW_PREFIX_RE = re.compile(r'(?<![가-힣A-Za-z0-9])(?:같은|동)\s*법\s*(시행령|시행규칙)?\s*$')
# 모든 법령·규범 접미사 단일 목록(ALL_LAW_SUFFIXES·REG_SUFFIX_PAT·SELF_LEAD_SUFFIXES 자동 파생)
LAW_SUFFIX_LIST = (
    '법률', '법', '시행령', '시행규칙', '규칙', '규정', '세칙', '지침', '강령', '조례',
    '정관', '훈령', '예규', '요령', '내규', '기준', '요강', '회칙', '규약', '약관',
    '헌장', '협약', '준칙', '규범',
)
ALL_LAW_SUFFIXES = '(?:' + '|'.join(LAW_SUFFIX_LIST) + ')'
STATUTE_REF_SUFFIXES = frozenset(('조례', '시행령', '시행규칙', '법률'))
REG_SUFFIX_PAT = '(' + '|'.join(s for s in LAW_SUFFIX_LIST if s != '법') + ')'
# "같은 규정", "동 규정", "같은 조례": 바로 앞에 인용한 규정을 가리킨다(타 규정 뒤라면 그 규정)
SAME_REG_RE = re.compile(r'(?<![가-힣A-Za-z0-9])(?:같은|동)\s*' + REG_SUFFIX_PAT + r'\s*$')
# "이 규정", "본 규정", "해당 규정", "이 조례", "해당시행규칙": 등록 규정 자신(조례·시행규칙 등은 등록 규정 이름과 맞을 때만)
SELF_REF_RE = re.compile(r'(?<![가-힣A-Za-z0-9])(?:이|본|해당)\s*' + REG_SUFFIX_PAT + r'\s*$')
# 인용 바로 앞의 법령·규정 이름(전용 괄호 「」·『』·《》와 접미사 확인 감싸기 **…**·*…*·"…"·'…'·<…>·〈…〉·`…`·【…】 포함)
LAW_WRAPPED_INNER = r'[가-힣A-Za-z0-9·ㆍ・ \t]{1,50}' + ALL_LAW_SUFFIXES
LAW_NAME_TAIL_RE = re.compile(
    r'(?:'
    r'「([^」\n]{1,60})」'
    r'|『([^』\n]{1,60})』'
    r'|《([^》\n]{1,60})》'
    r'|\*\*(' + LAW_WRAPPED_INNER + r')\*\*'
    r'|\*(' + LAW_WRAPPED_INNER + r')\*'
    r'|["“](' + LAW_WRAPPED_INNER + r')["”]'
    r'|[\'‘](' + LAW_WRAPPED_INNER + r')[\'’]'
    r'|<(' + LAW_WRAPPED_INNER + r')>'
    r'|〈(' + LAW_WRAPPED_INNER + r')〉'
    r'|`(' + LAW_WRAPPED_INNER + r')`'
    r'|【(' + LAW_WRAPPED_INNER + r')】'
    r'|([가-힣A-Za-z0-9·ㆍ・]*' + ALL_LAW_SUFFIXES + r')'
    r')\s*$'
)
CLOSE_WRAP_STRIP_RE = re.compile(r'[」』》>〉"”\'’*`】\s]+$')
WRAP_CHARS_RE = re.compile(r'[「」『』《》〈〉【】*`"\'“”‘’]')
LAW_SUFFIX_END_RE = re.compile(ALL_LAW_SUFFIXES + r'$')
# 이름과 조 번호 사이에 끼는 표현: 괄호 개정 표기, 숫자 포함 <개정 2026. 1. 1.>, "의", "상", "중", "에서 정한/...", "에 따른/..."
CONNECTOR_TAIL_RE = re.compile(
    r'(?:(?:[(（][^()（）\n]{1,40}[)）]|[<〈][^>〉\n]{0,30}\d[^>〉\n]{0,30}[>〉]|(?:등)?(?:의|상|중|에서[ \t]*(?:정한|정하는|정하고[ \t]*있는|규정한|규정하는|규정하고[ \t]*있는)|에[ \t]*(?:따른|따라|의한|의하여|정한|정하는|규정된|규정하는|규정하고[ \t]*있는)|으로[ \t]*(?:정한|정하는)))[ \t]*)*$'
)
APPENDIX_TAIL_RE = re.compile(
    r'(?<![가-힣A-Za-z0-9])부\s*칙(?:\s*[<〈《(（\[][^>〉》)）\]\n]{1,40}[>〉》)）\]])*\s*$'
)
# 앞 인용과 접속어·범위 기호·단서/본문·항·호·제목 괄호만 사이에 둔 연속 인용은 앞 인용의 법령을 이어받는다.
# 줄바꿈을 넘으면 이어받지 않는다(다음 줄 첫머리 "제99조"가 앞 줄 외부 법령으로 빠지지 않게)
CONTINUE_RE = re.compile(
    r'^(?:[ \t]*(?:'
    r'[,·ㆍ~∼～\-–－]|및|와|과|또는|내지|부터|까지'
    r'|' + CITE_MOD_PAT + r'|의'
    r'|(?:제[ \t]*)?' + ITEM_NUM_EXPR_PAT + r'[ \t]*(?:항(?!목)|호(?!증|실|선|기|수|[ \t]*(?:서식|안건|의안))|목(?!적|록|표|소리))(?:[ \t]*의[ \t]*\d+' + ITEM_SUB_GUARD_PAT + r')?'
    r'|[①-⑳㉑-㉟](?:[ \t]*항(?!목))?(?:[ \t]*의[ \t]*\d+' + ITEM_SUB_GUARD_PAT + r')?(?![ \t]*항목)'
    r'|(?:제[ \t]*)?' + ITEM_MOK_EXPR_PAT + r'목(?!적|록|표|소리)'
    r'|[(（][^()（）\n]{1,40}[)）]'
    r'|[\[【][^\[\]【】\n]{1,40}[\]】]'
    r'))*[ \t]*\Z'
)
TITLE_AFTER_RE = re.compile(r'[ \t]*' + REG_TITLE_PAT)
# 대괄호가 조문 제목이 아니라 근거 번호([신고-S001])·쟁점([I1])·확인/지시문 태그·별표 참조인 경우는 제목으로 보지 않는다
NON_BRACKET_TITLE_RE = re.compile(
    r'^(?:(?:[A-Za-z가-힣][A-Za-z0-9가-힣]{0,9}-)?S\d+(?:[ \t]*[,~∼～\-–][ \t]*(?:[A-Za-z가-힣][A-Za-z0-9가-힣]{0,9}-)?S?\d+)*'
    r'|I\d+'
    r'|(?:보강[ \t]*)?확인[ \t]*필요.*'
    r'|적용[ \t]*조항[ \t]*확인[ \t]*필요.*'
    r'|지시문[ \t]*의심.*'
    r'|별[ \t]*[표지].*'
    r'|미확인.*)$'
)
# 조문 제목이 아닌 관용 괄호 보충 표기("제5조(이하 같다)", "제18조(단서)")는 제목 불일치로 보지 않는다
NON_TITLE_PAREN_RE = re.compile(
    r'^(?:이하[ \t]*같다|이하[ \t]*["“\'‘「].*|단서|본문|전단|후단|전문|각[ \t]*호|개정[ \t]*.*|신설[ \t]*.*|전문개정[ \t]*.*|일부개정[ \t]*.*)$'
)


def configure_stdio():
    # Windows 에서도 UTF-8 · LF 로 출력한다(Node 스크립트와 같은 형식, 줄 끝 \r 로 결과 비교가 깨지지 않게)
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace', newline='\n')
        except Exception:
            pass


INVISIBLE_EXTRA = frozenset(
    ('\u034f', '\u115f', '\u1160', '\u3164', '\uffa0')
    + tuple(chr(c) for c in range(0xFE00, 0xFE10))
)
UNICODE_HSPACE_RE = re.compile(r'[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]')
FW_DIGIT_TRANS = str.maketrans('０１２３４５６７８９', '0123456789')


def norm_digits(s):
    return (s or '').translate(FW_DIGIT_TRANS)


def is_invisible(ch):
    code = ord(ch)
    return (
        (code < 0x20 and ch not in ('\t', '\n', '\r'))
        or code == 0x7F
        or unicodedata.category(ch) == 'Cf'
        or ch in INVISIBLE_EXTRA
        or 0xE0100 <= code <= 0xE01EF
    )


def strip_invisible(s):
    # 보이지 않는 제어문자(C0·DEL·Unicode Cf)·한글 채움문자·변이 선택자(VS)·결합문자(CGJ) 제거
    return ''.join(ch for ch in (s or '') if not is_invisible(ch))


def nfc(s):
    # 보이지 않는 제어문자 제거 후 유니코드 가로 공백 정규화 + 자모가 풀린 한글(NFD)을 NFC로 합친다
    return unicodedata.normalize('NFC', UNICODE_HSPACE_RE.sub(' ', strip_invisible(s)))


def unwrap_inline_md(text):
    for _ in range(4):
        nxt = INLINE_MD_RE.sub(lambda m: next(g for g in m.groups() if g is not None), text)
        if nxt == text:
            break
        text = nxt
    return text


def extract_appendix_tags(text):
    tags = set()
    for m in APPENDIX_TAG_RE.finditer(norm_digits(text or '')):
        if m.group(1):
            tags.add(f'호:{int(m.group(1))}')
        elif m.group(2):
            y = int(m.group(2))
            mo = int(m.group(3) or m.group(6) or m.group(8))
            d = int(m.group(4) or m.group(7) or m.group(9))
            tags.add(f'날:{y}-{mo}-{d}')
    return frozenset(tags)


# 줄바꿈: CRLF·CR 과 유니코드 줄 구분 문자(U+2028·U+2029·U+0085, 워드·PDF 복사본에 섞임)를 모두 한 줄 끝으로 본다
LINE_BREAK_RE = re.compile('\r\n?|[\u2028\u2029\u0085]')


def read_utf8_file(path):
    try:
        with open(path, encoding='utf-8-sig') as f:
            return nfc(LINE_BREAK_RE.sub('\n', f.read()))
    except UnicodeDecodeError:
        print(f'오류: "{path}" 파일이 UTF-8 인코딩이 아닙니다. UTF-8로 저장한 뒤 다시 시도해 주세요.', file=sys.stderr)
        sys.exit(2)
    except OSError as e:
        print(f'오류: "{path}" 파일을 읽지 못했습니다 ({e}).', file=sys.stderr)
        sys.exit(2)


def norm_no(raw):
    m = re.search(r'제\s*(\d+)\s*조(?:\s*의\s*(\d+))?', norm_digits(raw or ''))
    if not m:
        return ''
    return f'제{m.group(1)}조의{m.group(2)}' if m.group(2) else f'제{m.group(1)}조'


def bigrams(text):
    tokens = []
    for chunk in re.findall(r'[가-힣A-Za-z0-9]+', (text or '').lower()):
        if len(chunk) <= 2:
            tokens.append(chunk)
        else:
            for i in range(len(chunk) - 1):
                tokens.append(chunk[i:i + 2])
    return tokens


def strip_md_heading(line):
    s = line.strip()
    s = re.sub(r'^#{1,6}[ \t]+', '', s)
    if s.startswith('**') and s.endswith('**') and len(s) >= 4:
        return s[2:-2].strip()
    # 제목만 굵게 쓰고 본문을 같은 줄에 이은 조문: "**제8조(처분)** ① …"
    s = re.sub(r'^\*\*([^*\n]+)\*\*(?=[①<〈])', r'\1 ', s)
    return re.sub(r'^\*\*([^*\n]+)\*\*', r'\1', s)


def article_key(no):
    m = re.match(r'제(\d+)조(?:의(\d+))?$', no)
    return (int(m.group(1)), int(m.group(2) or 0)) if m else (0, 0)


def parse_articles(text):
    """조문 목록. 각 조문은 {'no', 'title', 'part'('본칙'|'부칙'), 'body', 'tokens', 'deleted'}

    - "부칙" 줄 이후 조문은 part='부칙'으로 따로 둔다.
    - 삭제된 조문("제2조 삭제 <…>", "제3조(삭제)")은 deleted=True로 남겨, 인용하면 삭제된 조문이라고 알린다.
    - 마크다운 제목(#, **)이 아닌 "제○조(제목) …" 줄은 교차참조("제15조(예외) 제1항에…")를 걸러내고,
      앞 조문보다 번호가 크게 뛰었다가 뒤에서 이전 연번이 이어지면(단발성 교차참조) 새 조문으로 보지 않는다.
    """
    clean = LINE_BREAK_RE.sub('\n', nfc(text).lstrip('\ufeff'))
    lines = clean.split('\n')
    raw_cands, stops = [], []
    part, sec_id, in_annex, last_main_key, cur_app_tags = '본칙', 0, False, None, frozenset()
    for idx, line in enumerate(lines):
        stripped = line.strip()
        candidate = norm_digits(strip_md_heading(line))
        marked = stripped.startswith('#') or (stripped.startswith('**') and stripped.endswith('**'))
        app_inline = APPENDIX_INLINE_RE.match(candidate)
        if app_inline:
            inline_head, inline_cand = app_inline.group(1), app_inline.group(2)
            dead_in = match_deleted_line(inline_cand)
            m_in = dead_in or ARTICLE_HEAD_LINE_RE.match(inline_cand)
            tail_in = (m_in.group(4) or '').strip() if (m_in and not dead_in and m_in.lastindex and m_in.lastindex >= 4) else ''
            if m_in and (marked or not (tail_in and CROSS_REF_TAIL_RE.match(tail_in))):
                part = '부칙'
                cur_app_tags = extract_appendix_tags(inline_head)
                sec_id += 1
                in_annex = False
                no = norm_no(m_in.group(1))
                title = (m_in.group(2) or m_in.group(3) or '').strip()
                raw_cands.append((idx, no, title, part, bool(dead_in or is_deleted_title(title)), marked, article_key(no), sec_id, cur_app_tags))
                continue
        if APPENDIX_LINE_RE.match(candidate):
            part = '부칙'
            cur_app_tags = extract_appendix_tags(candidate)
            sec_id += 1
            in_annex = False
            stops.append(idx)
            continue
        if is_annex_heading(lines, idx):
            in_annex = True
            stops.append(idx)
            continue
        dead = match_deleted_line(candidate)
        m = dead or ARTICLE_HEAD_LINE_RE.match(candidate)
        if in_annex:
            # 직전 본칙 조문보다 순차 증가하는 조문이 나오면 별표 오인에서 복구한다(서식 예시 제1조 제외)
            if m and part == '본칙' and last_main_key is not None:
                cand_key = article_key(norm_no(m.group(1)))
                has_title = bool(m.group(2) or m.group(3))
                if (marked and cand_key > last_main_key) or (not marked and has_title and cand_key[0] == last_main_key[0] + 1):
                    in_annex = False
                else:
                    continue
            else:
                continue
        if m:
            no = norm_no(m.group(1))
            title = (m.group(2) or m.group(3) or '').strip()
            tail = (m.group(4) or '').strip() if (not dead and m.lastindex and m.lastindex >= 4) else ''
            if not marked and tail and CROSS_REF_TAIL_RE.match(tail):
                continue
            key = article_key(no)
            if part == '본칙' and (last_main_key is None or key > last_main_key):
                last_main_key = key
            app_tags = cur_app_tags if part == '부칙' else frozenset()
            raw_cands.append((idx, no, title, part, bool(dead or is_deleted_title(title)), marked, key, sec_id, app_tags))
            continue
        if stripped.startswith('#'):
            # 장·절 제목이나 다른 문서 제목: 조 번호 순서 확인을 새로 시작
            sec_id += 1

    headers = []
    last_key, last_sec = None, -1
    for ci, (idx, no, title, art_part, deleted, marked, key, cur_sec, app_tags) in enumerate(raw_cands):
        if cur_sec != last_sec:
            last_key, last_sec = None, cur_sec
        if not marked and last_key is not None and key != (1, 0):
            if key <= last_key:
                continue
            if key[0] > last_key[0] + 1:
                later = [c[6] for c in raw_cands[ci + 1:] if c[7] == cur_sec]
                if any(last_key < fk < key for fk in later):
                    continue
        headers.append((idx, no, title, art_part, deleted, app_tags))
        stops.append(idx)
        last_key = key

    stops.sort()
    articles = []
    for line_idx, no, title, art_part, deleted, app_tags in headers:
        pos = bisect.bisect_right(stops, line_idx)
        end_idx = stops[pos] if pos < len(stops) else len(lines)
        body = '\n'.join(lines[line_idx:end_idx]).strip()
        if not deleted:
            rest = '\n'.join(lines[line_idx + 1:end_idx]).strip()
            if rest and is_deletion_only(rest):
                deleted = True
        articles.append({'no': no, 'title': title, 'part': art_part, 'body': body, 'tokens': bigrams(body), 'deleted': deleted, 'app_tags': app_tags})
    return articles


DATE_DOT_STRIP_RE = re.compile(r'(?<!\d)(?:\d{4}\.[ \t]*\d{1,2}\.[ \t]*\d{1,2}\.|\d{1,2}\.[ \t]*\d{1,2}\.)')
LINE_DOT_HO_RE = re.compile(r'(?:^|[ \t])\d{1,2}(?:의\d{1,2})?\.\s', re.M)
LINE_DOT_MOK_RE = re.compile(r'(?:^|[ \t])[가나다라마바사아자차카타파하]\.\s', re.M)
PAREN_HO_AT_RE = re.compile(r'(\d{1,2}(?:의\d{1,2})?)\)(?=\s)')
PAREN_MOK_AT_RE = re.compile(r'([가나다라마바사아자차카타파하])\)(?=\s)')
PREV_TOKEN_HO_RE = re.compile(r'[(（\d.가-힣A-Za-z]')
PREV_TOKEN_MOK_RE = re.compile(r'[(（가-힣A-Za-z0-9.]')


def convert_paren_markers(text, convert_ho=True, convert_mok=True):
    """괄호 깊이 0에서만 괄호형 호(1))·목(가))을 점 형식으로 바꾼다((별표 1) 등 괄호 내부 숫자 오인 방지)."""
    if not convert_ho and not convert_mok:
        return text
    out = []
    depth = 0
    i, n = 0, len(text)
    while i < n:
        ch = text[i]
        if ch == '\n':
            depth = 0
            out.append(ch)
            i += 1
            continue
        if ch in ('(', '（'):
            depth += 1
            out.append(ch)
            i += 1
            continue
        if ch in (')', '）'):
            if depth > 0:
                depth -= 1
            out.append(ch)
            i += 1
            continue
        if depth == 0:
            prev = text[i - 1] if i > 0 else ''
            if convert_ho and ch.isdigit() and (not prev or not PREV_TOKEN_HO_RE.match(prev)):
                mh = PAREN_HO_AT_RE.match(text, i)
                if mh:
                    out.append(mh.group(1) + '.')
                    i = mh.end()
                    continue
            if convert_mok and ch in MOK_ORDER and (not prev or not PREV_TOKEN_MOK_RE.match(prev)):
                mm = PAREN_MOK_AT_RE.match(text, i)
                if mm:
                    out.append(mm.group(1) + '.')
                    i = mm.end()
                    continue
        out.append(ch)
        i += 1
    return ''.join(out)


LINE_WRAP_PAREN_HO_RE = re.compile(r'^([ \t]*)\((\d{1,2}(?:의\d{1,2})?)\)(?=[ \t]+\S)', re.M)


def article_items(body):
    """조문 본문에 실제로 있는 (항, 호, 목) 묶음과, ①이 하나라도 있는지. 삭제된 항·호·목은 넣지 않는다"""
    text = norm_digits(body)
    text = re.sub(
        r'^[ \t#*]*(?:부\s*칙(?:\s*[<〈《(（\[][^>〉》)）\]\n]{1,60}[>〉》)）\]])*\s+)?제\s*\d+\s*조(?:\s*의\s*\d+)?\s*(?:' + REG_TITLE_PAT + r')?[ \t*]*',
        '',
        text,
        count=1,
    )
    body_lines = text.split('\n')
    for bi in range(len(body_lines)):
        if is_annex_heading(body_lines, bi):
            text = '\n'.join(body_lines[:bi])
            break
    # 항별로 점/괄호 호·목 형식을 독립 판별해 한 조문 안의 혼용(① 1. / ② 1) 또는 (1))을 모두 인식한다
    conv_segs = []
    for seg in re.split(r'(?=[①-⑳㉑-㉟])', text):
        seg_no_dates = DATE_DOT_STRIP_RE.sub(' ', seg)
        has_dot_ho = bool(LINE_DOT_HO_RE.search(seg_no_dates))
        has_dot_mok = bool(LINE_DOT_MOK_RE.search(seg_no_dates))
        seg_conv = convert_paren_markers(seg, convert_ho=not has_dot_ho, convert_mok=not has_dot_mok)
        if not has_dot_ho and not LINE_DOT_HO_RE.search(DATE_DOT_STRIP_RE.sub(' ', seg_conv)):
            seg_conv = LINE_WRAP_PAREN_HO_RE.sub(r'\1\2.', seg_conv)
        conv_segs.append(seg_conv)
    text = ''.join(conv_segs)
    items, has_para = set(), False
    h, o, cur_m = '', '', ''
    for m in ITEM_RE.finditer(text):
        alive = not item_is_deleted(text, m.end())
        if m.group('h'):
            ch = ord(m.group('h'))
            base_h = str(ch - 0x245F if ch <= 0x2473 else ch - 0x3251 + 21)
            h = f"{base_h}의{m.group('hsub')}" if m.group('hsub') else base_h
            o, cur_m, has_para = '', '', True
            if alive:
                items.add((h, '', ''))
        elif m.group('o'):
            cur_o = m.group('o')
            tail_after = text[m.end():]
            if m.group('line') is None:
                # 본문 중간의 연도 없는 월.일 날짜("② 시행일 1. 1.부터")는 인라인 호가 아니다
                if re.match(r'[ \t]*\d{1,2}\.', tail_after):
                    continue
            elif re.match(r'[ \t]*\d{1,2}\.(?![ \t]*\d{1,2}\.)[ \t]*(?:부터|까지|에|의|자|기준|시행|이전|이후|현재)', tail_after):
                continue
            if m.group('line') is None and m.start() > 0:
                om = re.match(r'^(\d+)(?:의(\d+))?$', o or '')
                prev_base, prev_sub = (int(om.group(1)), int(om.group(2) or 0)) if om else (0, 0)
                cm = re.match(r'^(\d+)(?:의(\d+))?$', cur_o)
                cur_base, cur_sub = int(cm.group(1)), int(cm.group(2) or 0)
                ok_seq = (cur_sub == 0 and cur_base == prev_base + 1) or (
                    prev_base > 0 and cur_base == prev_base and cur_sub > prev_sub
                )
                if not ok_seq:
                    continue
            o, cur_m = cur_o, ''
            if alive:
                items.add((h, o, ''))
        else:
            mk = m.group('m')
            if m.group('mline') is None and m.start() > 0:
                if not o:
                    continue
                ok_mok = (mk == '가') if not cur_m else (MOK_ORDER.index(mk) == MOK_ORDER.index(cur_m) + 1)
                if not ok_mok:
                    continue
            cur_m = mk
            if alive:
                items.add((h, o, mk))
    return items, has_para


def has_item(article, cited):
    """인용한 (항, 호, 목)이 조문에 있는지. ①이 없는 조문은 전체가 제1항이다"""
    if 'items' not in article:
        article['items'] = article_items(article['body'])
    items, has_para = article['items']
    h, o, m = cited
    if h and not has_para:
        if h != '1':
            return False
        h = ''
    if not o and not m:
        return not h or (h, '', '') in items
    return any((not h or ih == h) and (not o or io == o) and im == m for ih, io, im in items)


def expand_num_expr(expr, sub=''):
    tokens = re.split(r'[ \t]*(~|∼|～|\-|–|－|내지|,|·|ㆍ)[ \t]*', expr.strip())
    vals = [tokens[0]]
    i = 1
    while i + 1 < len(tokens):
        sep, nxt = tokens[i], tokens[i + 1]
        if sep in ('~', '∼', '～', '-', '–', '－', '내지'):
            a, b = int(vals[-1]), int(nxt)
            if a < b and b - a <= 30:
                vals.extend(str(x) for x in range(a + 1, b + 1))
            else:
                vals.append(nxt)
        else:
            vals.append(nxt)
        i += 2
    if sub:
        vals[-1] = f'{vals[-1]}의{sub}'
    return vals


def circled_to_int(ch):
    code = ord(ch)
    return code - 0x245F if code <= 0x2473 else code - 0x3251 + 21


def expand_circled_expr(expr, sub=''):
    tokens = re.split(r'[ \t]*(~|∼|～|\-|–|－|내지|,|·|ㆍ)[ \t]*', expr.strip())
    vals = [str(circled_to_int(tokens[0]))]
    i = 1
    while i + 1 < len(tokens):
        sep, nxt = tokens[i], tokens[i + 1]
        nxt_n = circled_to_int(nxt)
        if sep in ('~', '∼', '～', '-', '–', '－', '내지'):
            a = int(vals[-1])
            if a < nxt_n and nxt_n - a <= 30:
                vals.extend(str(x) for x in range(a + 1, nxt_n + 1))
            else:
                vals.append(str(nxt_n))
        else:
            vals.append(str(nxt_n))
        i += 2
    if sub:
        vals[-1] = f'{vals[-1]}의{sub}'
    return vals


def expand_mok_expr(expr):
    tokens = re.split(r'[ \t]*(~|∼|～|\-|–|－|내지|,|·|ㆍ)[ \t]*', expr.strip())
    vals = [tokens[0]]
    i = 1
    while i + 1 < len(tokens):
        sep, nxt = tokens[i], tokens[i + 1]
        if sep in ('~', '∼', '～', '-', '–', '－', '내지'):
            ia, ib = MOK_ORDER.find(vals[-1]), MOK_ORDER.find(nxt)
            if 0 <= ia < ib:
                vals.extend(MOK_ORDER[k] for k in range(ia + 1, ib + 1))
            else:
                vals.append(nxt)
        else:
            vals.append(nxt)
        i += 2
    return vals


def cited_items_with_end(text, pos, init_h='', init_o=''):
    """조 번호(제목) 바로 뒤에 이어진 항·호·목 묶음들과 끝 위치: "제1항 제2~3호" → ([('1','2',''), ('1','3','')], end)"""
    out, cur, prev_level = [], None, None
    while True:
        m = CITE_ITEM_RE.match(text, pos)
        if not m or (cur is None and m.group('sep')):
            break
        h, o = (cur[0], cur[1]) if cur else (init_h, init_o)
        if m.group('m'):
            vals, level = expand_mok_expr(m.group('m')), 2
            news = [(h, o, mv) for mv in vals]
        elif m.group('ch'):
            vals, level = expand_circled_expr(m.group('ch'), m.group('chsub') or ''), 0
            news = [(hv, '', '') for hv in vals]
        elif m.group('unit').startswith('항'):
            vals, level = expand_num_expr(m.group('n'), m.group('sub') or ''), 0
            news = [(hv, '', '') for hv in vals]
        else:
            vals, level = expand_num_expr(m.group('n'), m.group('sub') or ''), 1
            news = [(h, ov, '') for ov in vals]
        # 반복 단위 범위(제1항~제5항·제1항부터 제5항까지·제1호~제3호·가목~다목)의 중간 항·호·목 전개
        sep = m.group('sep') or ''
        if cur and sep and level == prev_level and RANGE_ONLY_SEP_RE.match(sep):
            if level == 0 and cur[0].isdigit() and news[0][0].isdigit():
                a, b = int(cur[0]), int(news[0][0])
                if a < b and b - a <= 30:
                    out.extend((str(k), '', '') for k in range(a + 1, b))
            elif level == 1 and cur[0] == h and cur[1].isdigit() and news[0][1].isdigit():
                a, b = int(cur[1]), int(news[0][1])
                if a < b and b - a <= 30:
                    out.extend((h, str(k), '') for k in range(a + 1, b))
            elif level == 2 and cur[0] == h and cur[1] == o and cur[2] in MOK_ORDER and news[0][2] in MOK_ORDER:
                ia, ib = MOK_ORDER.find(cur[2]), MOK_ORDER.find(news[0][2])
                if 0 <= ia < ib:
                    out.extend((h, o, MOK_ORDER[k]) for k in range(ia + 1, ib))
        # 이음말 없이 더 깊은 단계로 내려가면 앞 묶음을 늘린 것이고, 아니면 새 묶음이다
        if cur and not sep and not any(cur[level:]):
            out[-1] = news[0]
            out.extend(news[1:])
        else:
            out.extend(news)
        cur, prev_level, pos = news[-1], level, m.end()
    return out, pos


def cited_items(text, pos):
    return cited_items_with_end(text, pos)[0]


def item_label(item):
    h, o, m = item
    h_label = re.sub(r'^(\d+)(?:의(\d+))?$', lambda x: f'제{x.group(1)}항' + (f'의{x.group(2)}' if x.group(2) else ''), h) if h else ''
    o_label = re.sub(r'^(\d+)(?:의(\d+))?$', lambda x: f'제{x.group(1)}호' + (f'의{x.group(2)}' if x.group(2) else ''), o) if o else ''
    return ' '.join(x for x in (h_label, o_label, f'{m}목' if m else '') if x)


def article_label(a):
    return f"부칙 {a['no']}" if a.get('part') == '부칙' else a['no']


def bm25_search(articles, query, k=5):
    q_tokens = bigrams(query)
    articles = [a for a in articles if not a['deleted']]
    if not articles or not q_tokens or k < 1:
        return []
    n_docs = len(articles)
    avgdl = sum(len(a['tokens']) for a in articles) / max(1, n_docs)
    df = Counter()
    for a in articles:
        for t in set(a['tokens']):
            df[t] += 1
    k1, b = 1.5, 0.55
    scored = []
    for a in articles:
        tf = Counter(a['tokens'])
        title_tokens = set(bigrams(a['title']))
        dl = len(a['tokens'])
        score = 0.0
        for qt in q_tokens:
            if qt not in tf:
                continue
            idf = math.log((n_docs - df[qt] + 0.5) / (df[qt] + 0.5) + 1.0)
            score += idf * (tf[qt] * (k1 + 1)) / (tf[qt] + k1 * (1 - b + b * dl / max(1.0, avgdl)))
            if qt in title_tokens:
                score += idf * 0.6
        if a['title'] in ('목적', '정의', '적용범위'):
            score *= 0.7
        if score > 0:
            scored.append((score, a))
    scored.sort(key=lambda x: x[0], reverse=True)
    return [a for _, a in scored[:k]]


def unwrap_tail_wrapper(text):
    """끝이 균형 감싸기 기호(「…」, 『…』, 《…》, "…" 등)로 닫히면 (안쪽, 원형토큰)을 돌려준다."""
    s = text.rstrip()
    for left, right in WRAP_PAIRS:
        if s.endswith(right):
            open_idx = s.rfind(left, 0, len(s) - len(right))
            if open_idx >= 0:
                inner = s[open_idx + len(left):-len(right)].strip()
                if inner and '\n' not in inner:
                    return inner, s[open_idx:]
    return None, None


def match_law_list(trimmed, laws, fuzzy=False):
    # 감싸기 안/밖의 시행령·시행규칙 모두 처리("『근로기준법』 시행령", "『근로기준법 시행령』")
    base, sub = trimmed, ''
    sm = SUB_LAW_TAIL_RE.search(trimmed)
    if sm:
        base, sub = trimmed[:sm.start()].rstrip(), sm.group(1)
    inner, wrapped_tok = unwrap_tail_wrapper(base)
    candidates = [(base, sub, False)]
    if inner is not None:
        candidates.append((inner, sub, True))
        if not sub:
            sm2 = SUB_LAW_TAIL_RE.search(inner)
            if sm2:
                candidates.append((inner[:sm2.start()].rstrip(), sm2.group(1), True))
    norm_dot = lambda s: re.sub(r'[ㆍ・]', '·', s)
    for target, cur_sub, is_wrapped in candidates:
        ntarget = norm_dot(target)
        for law in laws:
            nlaw = norm_dot(law)
            if is_wrapped:
                if ntarget == nlaw:
                    return f'{wrapped_tok} {sub}' if sub else wrapped_tok
            elif ntarget.endswith(nlaw):
                before_idx = len(ntarget) - len(nlaw) - 1
                if before_idx < 0 or not re.match(r'[가-힣A-Za-z0-9]', target[before_idx]):
                    matched_law = target[len(target) - len(law):]
                    return f'{matched_law} {cur_sub}' if cur_sub else matched_law
        if fuzzy:
            for law in laws:
                chars = [re.escape(c) for c in squash(law)]
                if len(chars) < 2:
                    continue
                pat = r'[ \t·ㆍ・]*'.join(chars)
                if is_wrapped:
                    if re.fullmatch(pat, target):
                        return f'{wrapped_tok} {sub}' if sub else wrapped_tok
                else:
                    m = re.search(r'(?<![가-힣A-Za-z0-9])' + pat + r'$', target)
                    if m:
                        return f'{m.group(0)} {cur_sub}' if cur_sub else m.group(0)
    return ''


def match_extra_external_law(core, extra_laws):
    if not extra_laws:
        return ''
    return match_law_list(core.rstrip(), extra_laws, fuzzy=True)


def match_external_law(core, extra_laws=()):
    extra_hit = match_extra_external_law(core, extra_laws)
    if extra_hit:
        return extra_hit
    trimmed = core.rstrip()
    known_hit = match_law_list(trimmed, KNOWN_EXT_LAWS, fuzzy=False)
    if known_hit:
        return known_hit
    m = EXT_SUFFIX_RE.search(trimmed)
    if m:
        return m.group(0).strip()
    inner, wrapped_tok = unwrap_tail_wrapper(trimmed)
    if inner and EXT_SUFFIX_RE.fullmatch(inner):
        return wrapped_tok
    return ''


def reg_names(text, extra_names=()):
    """등록 규정 자신의 이름: 첫 줄 제목(# 제목, 또는 규정·규칙 등으로 끝나는 첫 줄) + --name 으로 받은 별칭"""
    names = [n.strip() for n in extra_names if n.strip()]
    for line in (text or '').lstrip('\ufeff').splitlines():
        s = line.strip()
        if not s:
            continue
        t = strip_md_heading(s)
        if not ARTICLE_HEAD_LINE_RE.match(t):
            title = re.sub(r'(?:\s*[(（\[][^)）\]]*[)）\]])+\s*$', '', t).strip()
            if title and (s.startswith('#') or LAW_SUFFIX_END_RE.search(title)):
                names.append(title)
        break
    return names


def squash(s):
    return re.sub(r'[\s「」『』《》·ㆍ・]', '', s or '')


# 자기 규정명/약칭 앞에 올 수 있는 독립 접속어·지시어·부사(정확 일치만 허용: "비위"→"위", "기본"→"본" 오매칭 차단)
SELF_LEAD_WORDS = frozenset((
    '및', '또는', '따라', '따른', '의한', '정한', '정하는', '규정한', '규정된',
    '위', '상기', '해당', '본', '이', '그', '경우', '때', '위해', '위한',
    '대해', '대한', '관해', '관한', '관련', '이후', '이전', '당시', '결과',
    '직접', '모두', '각', '다만', '또한', '한편', '즉', '특히', '우선', '먼저',
    '다시', '이미', '함께', '이는', '이를', '이에', '그가', '그는', '그를',
))
def is_hangul(ch):
    return 0xAC00 <= ord(ch) <= 0xD7A3


def has_batchim(ch):
    return is_hangul(ch) and (ord(ch) - 0xAC00) % 28 != 0


def no_batchim(ch):
    return is_hangul(ch) and (ord(ch) - 0xAC00) % 28 == 0


# 법령·규범 접미사 + 조사(과/와)는 LAW_SUFFIX_LIST 에서 자동 파생해 누락을 원천 차단한다(부서명 '기획과' 등은 포함되지 않음)
_LAW_CONJ_SUFFIXES = tuple(
    s + ('과' if has_batchim(s[-1]) else '와') for s in (LAW_SUFFIX_LIST + ('법령', '부칙'))
)
SELF_LEAD_SUFFIXES = (
    '에서', '에게', '에는', '에도', '에만', '부터', '까지', '으로', '으로서', '으로써',
    '보다', '처럼', '같이', '마저', '조차', '하며', '하고', '되고', '이고', '있고', '없고',
    '하여', '되어', '하면', '되면', '이면', '으면', '으며', '면서', '해서', '라서', '따르면',
    '법와', '항과', '목과', '건과', '결과와',
) + _LAW_CONJ_SUFFIXES
# 끝 음절이 주격 조사 '이/가'와 우연히 겹치는 3자 이상 명사·복합명사 접미사(타 규정 수식어로 쓰일 수 있음)
NON_PARTICLE_WORDS = frozenset((
    '어린이', '길잡이', '지킴이', '돌봄이', '알림이', '살림이',
    '연구가', '교육가', '행정가', '사업가', '전문가', '예술가', '음악가',
    '미술가', '건축가', '정치가', '법률가', '실무가', '이론가', '운동가', '활동가',
    '공시지가', '개별지가', '표준지가', '기준시가',
))
NON_PARTICLE_SUFFIXES = (
    '어린이', '지킴이', '길잡이', '돌봄이', '알림이', '살림이',
    '벌이', '잡이', '살이', '풀이', '놀이', '먹이',
    '연구가', '교육가', '행정가', '사업가', '전문가', '예술가', '음악가',
    '미술가', '건축가', '정치가', '법률가', '실무가', '이론가', '운동가', '활동가',
    '공시지가', '개별지가', '표준지가', '기준시가',
)


def has_valid_self_lead(before):
    """자기 규정 이름(또는 약칭) 바로 앞이 타 규정 수식어가 아닌 문장 경계인지 확인한다."""
    if not before or before.endswith('\n'):
        return True
    if not re.search(r'[ \t]+$', before):
        return not re.search(r'[가-힣A-Za-z0-9·ㆍ・]$', before)
    trimmed = before.rstrip(' \t')
    if not trimmed or trimmed.endswith('\n'):
        return True
    if not re.search(r'[가-힣A-Za-z0-9·ㆍ・]$', trimmed):
        return True
    m = re.search(r'([가-힣A-Za-z0-9]+)$', trimmed)
    if not m:
        return False
    word = m.group(1)
    if word in NON_PARTICLE_WORDS or (len(word) >= 3 and any(word.endswith(suf) for suf in NON_PARTICLE_SUFFIXES)):
        return False
    if word in SELF_LEAD_WORDS:
        return True
    if any(word.endswith(suf) for suf in SELF_LEAD_SUFFIXES):
        return True
    last = word[-1]
    if len(word) >= 2:
        prev = word[-2]
        if last == '을' and has_batchim(prev):
            return True
        if last == '를' and no_batchim(prev):
            return True
        if last == '와' and no_batchim(prev):
            return True
        if last == '에' and is_hangul(prev):
            return True
    if len(word) >= 3:
        prev = word[-2]
        if last == '은' and has_batchim(prev):
            return True
        if last == '는' and no_batchim(prev):
            return True
        if last == '이' and has_batchim(prev):
            return True
        if last == '가' and no_batchim(prev):
            return True
        if last == '며' and is_hangul(prev):
            return True
    return False


def is_self_name(core, names):
    """인용 앞 이름이 등록 규정 자신의 이름인지 판단한다.

    전체 이름(또는 --name 별칭)과 앞 경계를 포함해 일치하거나, 앞 단어(기관명 등)를 뺀
    5자 이상·전체 60% 이상 접미사가 앞 경계와 함께 일치할 때만 자기 규정으로 본다.
    "감사 규정"에 "자체감사규정"·"국가 감사 규정"이, "인사 관리 규정"에 "보안 관리 규정"이 맞지 않게 막는다.
    """
    s = CLOSE_WRAP_STRIP_RE.sub('', core or '')
    for name in names:
        nn = squash(name)
        if len(nn) < 2:
            continue
        cands = [nn]
        words = name.split()
        for i in range(1, len(words)):
            sub = squash(' '.join(words[i:]))
            if len(sub) >= 5 and len(sub) >= len(nn) * 0.6:
                cands.append(sub)
        for cand in cands:
            flex = r'[ \t·ㆍ・]*'.join(re.escape(c) for c in cand)
            m = re.search(flex + r'$', s)
            if m and has_valid_self_lead(s[:m.start()]):
                return True
    return False


def self_aliases(draft_text, names):
    """초안이 등록 규정에 붙인 줄임말: 「… 조사 규정」(이하 "조사규정"이라 한다) → ['조사규정']"""
    out = []
    for m in ALIAS_RE.finditer(draft_text):
        before = draft_text[max(0, m.start() - PREFIX_WINDOW):m.start()].rstrip()
        alias = m.group(1).strip()
        if LAW_NAME_TAIL_RE.search(before) and is_self_name(before, names) and LAW_SUFFIX_END_RE.search(alias):
            if LAW_SUFFIX_END_RE.sub('', alias).strip():  # "규정"처럼 이름이 없는 줄임말은 어느 규정에나 붙으므로 쓰지 않는다
                out.append(alias)
    return out


def ends_with_alias(core, aliases):
    # 앞말이 꾸미면 다른 규정이다("감사규정"이라는 줄임말이 "자체감사규정", "국가 감사규정"에 맞지 않게).
    s = CLOSE_WRAP_STRIP_RE.sub('', core or '')
    for a in aliases:
        na = squash(a)
        if len(na) < 2:
            continue
        flex = r'[ \t·ㆍ・]*'.join(re.escape(c) for c in na)
        m = re.search(flex + r'$', s)
        if m and has_valid_self_lead(s[:m.start()]):
            return True
    return False


def strip_connector(prefix):
    s = prefix.rstrip()
    m = CONNECTOR_TAIL_RE.search(s)
    return s[:m.start()].rstrip() if m else s


def base_law_name(label):
    s = WRAP_CHARS_RE.sub('', label or '').strip()
    s = re.sub(r'\s+부\s*칙$', '', s)
    return SUB_LAW_TAIL_RE.sub('', s)


def unknown_label(core, name_match):
    groups = name_match.groups()
    for val in groups[:-1]:
        if val:
            return val.strip()
    name = (groups[-1] or '').strip()
    if len(name) > 2:
        return name
    # "조사 규정"처럼 띄어 쓴 이름은 앞 단어 몇 개를 함께 보여 준다
    head = re.split(r'[,.;:]', core)[-1].split()
    return ' '.join(head[-5:]) or name


def self_matches_suffix(self_names, suffix):
    return any(squash(n).endswith(suffix) for n in self_names)


def classify_citation(prefix, extra_laws, self_names, last_law, aliases=()):
    """((종류, 이름), 이름을_밝힌_인용인지)

    종류: 'ext' 외부 법령 · 'self' 등록 규정 본칙 · 'appendix' 등록 규정 부칙 · 'unknown' 목록 밖 법령·규정
    last_law: 마지막으로 이름을 밝혀 인용한 (종류, 이름). "같은 법", "같은 규정"을 풀 때 쓴다
    """
    core = strip_connector(prefix)
    am = APPENDIX_TAIL_RE.search(core)
    if am:
        (kind, label), named = classify_citation(core[:am.start()], extra_laws, self_names, last_law, aliases)
        if kind in ('ext', 'unknown'):
            return (kind, f'{label} 부칙'), named
        return ('appendix', ''), named
    same_law = SAME_LAW_PREFIX_RE.search(core)
    if same_law:
        kind, label = last_law
        base = base_law_name(label) if kind in ('ext', 'unknown') else ''
        tail = f' {same_law.group(1)}' if same_law.group(1) else ''
        shown = f'{same_law.group(0).strip()}({base}{tail})' if base else same_law.group(0).strip()
        return ('ext' if kind == 'ext' else 'unknown', shown), False
    extra_ext = match_extra_external_law(core, extra_laws)
    if extra_ext:
        return ('ext', extra_ext), True
    same_reg = SAME_REG_RE.search(core)
    if same_reg:
        kind, label = last_law
        if kind in ('unknown', 'ext'):
            clean_label = re.sub(r'\s+부\s*칙$', '', WRAP_CHARS_RE.sub('', label or '').strip())
            shown = f'{same_reg.group(0).strip()}({clean_label})' if clean_label else same_reg.group(0).strip()
            return (kind, shown), False
        suf = same_reg.group(1)
        if suf in STATUTE_REF_SUFFIXES and not self_matches_suffix(self_names, suf):
            return ('unknown', same_reg.group(0).strip()), False
        return ('self', ''), False
    self_ref = SELF_REF_RE.search(core)
    if self_ref:
        suf = self_ref.group(1)
        if suf in STATUTE_REF_SUFFIXES and not self_matches_suffix(self_names, suf):
            return ('unknown', self_ref.group(0).strip()), True
        return ('self', ''), True
    name_match = LAW_NAME_TAIL_RE.search(core)
    if name_match and (is_self_name(core, self_names) or ends_with_alias(core, aliases)):
        return ('self', ''), True
    ext_label = match_external_law(core)
    if ext_label:
        return ('ext', ext_label), True
    if name_match:
        return ('unknown', unknown_label(core, name_match)), True
    return ('self', ''), False


# 「제」를 줄이거나 묶어 쓴 조문. 그대로 두면 CITE_RE 가 읽지 못해 확인하지 않은 조문이 [OK] 로 보인다
#  - 묶음: "제5·9조", "제5, 9조", "제5~9조" → "제5조·제9조" …
#  - 이어 쓴 조문: "제5조 및 9조", "제5조 제1항 내지 9조" → "… 및 제9조"
#  - 항·호가 뒤따르는 조문: "5조 3항" → "제5조 3항"
# 금액("9조 원")·편성("3개 조", "2조 근무")은 조문이 아니므로 바꾸지 않는다
ART_GROUP_RE = re.compile(r'제[ \t]*(\d{1,4}(?:[ \t]*[,·ㆍ~∼～][ \t]*\d{1,4}){1,20})[ \t]*조(?![ \t]*의[ \t]*\d)')
# 조 번호 뒤에는 조사·이음말·괄호·항·호만 온다("10조각", "6조항", "12조가 넘는 예산"은 조문이 아니다)
BARE_ART_RE = re.compile(
    r'(?<![\d.,제])(?<!제[ \t])(\d{1,4})[ \t]*조'
    r'(?=$|[^가-힣\d]|(?:에|의|를|는|와|로|도|만|부터|까지|및|또는|내지|제|단서|본문)|가(?![ \t]*(?:넘|량|까이)|[가-힣]))'
    r'(?![ \t]*(?:\d[\d,]*[ \t]*(?:억|만|천|백|교대)|억|만|천|원|달러|규모|근무|교대|편성|단위|씩|명|팀|반장))'
)
BARE_ART_ITEM_RE = re.compile(r'[ \t]*(?:의[ \t]*\d{1,3}[ \t]*)?(?:제[ \t]*)?\d{1,3}[ \t]*(?:항(?!목)|호(?!증|실|선|기|차|수))')
ART_SEP_AT_END_RE = re.compile(CITE_SEP_PAT + r'[ \t]*$')
# 가지조문인지 범위인지 정할 수 없는 표기("제5-9조")와 풀어 쓰지 못한 묶음
AMBIGUOUS_ART_RE = re.compile(r'제[ \t]*\d{1,4}(?:[ \t]*[-–－/][ \t]*\d{1,4})+[ \t]*조')


def expand_article_shorthand(text):
    def group(m):
        parts = re.split(r'[ \t]*([,·ㆍ~∼～])[ \t]*', m.group(1))
        return ''.join(x if i % 2 else f'제{x}조' for i, x in enumerate(parts))
    text = ART_GROUP_RE.sub(group, text)
    out, pos = [], 0
    last_cite_end = None  # 앞 조문(바꿔 쓴 조문 포함)이 끝난 자리
    cites = [m.end() for m in CITE_RE.finditer(text)]
    ci = 0
    for m in BARE_ART_RE.finditer(text):
        while ci < len(cites) and cites[ci] <= m.start():
            last_cite_end = cites[ci] if last_cite_end is None else max(last_cite_end, cites[ci])
            ci += 1
        between = text[last_cite_end:m.start()] if last_cite_end is not None and m.start() - last_cite_end <= PREFIX_WINDOW else None
        linked = between is not None and ART_SEP_AT_END_RE.search(between) and CONTINUE_RE.match(between)
        if not linked and not BARE_ART_ITEM_RE.match(text, m.end()):
            continue
        out.append(text[pos:m.start()] + '제')
        pos = m.start()
        last_cite_end = m.end()
    return ''.join(out) + text[pos:]


def norm_title(s):
    return re.sub(r'\s+', '', (s or '').replace('（', '(').replace('）', ')'))


def match_title_after(draft_text, pos):
    t = TITLE_AFTER_RE.match(draft_text, pos)
    if t and t.group(2) and NON_BRACKET_TITLE_RE.match(t.group(2).strip()):
        return None, ''
    return t, ((t.group(1) or t.group(2)) if t else '')


def verify_citations(articles, draft_text, extra_laws=(), self_names=()):
    # 같은 조 번호가 여럿이면(예: 복수 부칙) 제목·부칙 연혁 태그가 맞는 조문이 있어야 [OK], 항·호·상대 참조도 일치 후보군에서 확인한다
    draft_text = expand_article_shorthand(unwrap_inline_md(norm_digits(nfc(draft_text))))
    tables = {'self': {}, 'appendix': {}}
    for a in articles:
        tables['appendix' if a.get('part') == '부칙' else 'self'].setdefault(a['no'], []).append(a)
    found, external, missing, unknown, title_mismatch, missing_items, deleted = [], [], [], [], [], [], []
    aliases = self_aliases(draft_text, self_names)

    def add(items, item):
        if item not in items:
            items.append(item)

    def resolve_title_candidates(candidates, label, t, t_title):
        if t and not NON_TITLE_PAREN_RE.match(t_title.strip()):
            titled = [a for a in candidates if a['title']]
            if titled:
                wanted = norm_title(t_title)
                matched = [a for a in titled if norm_title(a['title']) == wanted]
                if not matched:
                    reg_titles = ' / '.join(dict.fromkeys(f'"{a["title"]}"' for a in titled))
                    add(title_mismatch, f'{label}({t_title}) → 등록 제목 {reg_titles}')
                    return None
                return matched
        return candidates

    events = [('cite', m.start(), m) for m in CITE_RE.finditer(draft_text)]
    events.extend(('rel', m.start(), m) for m in REL_REF_RE.finditer(draft_text))
    events.sort(key=lambda e: e[1])

    last_law = ('', '')
    prev_end, prev_kind, prev_no, prev_had_items, prev_app_tag_src = None, None, None, False, ''
    last_ctx = None
    for ev_kind, _, m in events:
        if ev_kind == 'rel':
            if not last_ctx:
                continue
            if prev_end is not None and re.search(r'(?:^|\n)[ \t]*#{1,6}[ \t]+', draft_text[prev_end:m.start()]):
                last_ctx = None
                continue
            if m.group('ho'):
                init_h, init_o = last_ctx['h'], last_ctx['o']
            elif m.group('hang') or m.group('johang'):
                init_h, init_o = last_ctx['h'], ''
            else:
                init_h, init_o = '', ''
            t, t_title = match_title_after(draft_text, m.end())
            scan_pos = t.end() if t else m.end()
            rel_items, rel_end = cited_items_with_end(draft_text, scan_pos, init_h=init_h, init_o=init_o)
            rel_candidates = last_ctx['candidates']
            title_ok = True
            if last_ctx['kind'][0] in ('self', 'appendix') and rel_candidates and t and m.group('jo') and not m.group('johang'):
                matched = resolve_title_candidates(rel_candidates, last_ctx['label'], t, t_title)
                if matched is None:
                    title_ok = False
                else:
                    rel_candidates = matched
                    last_ctx['candidates'] = matched
            if rel_items:
                last_ctx['h'], last_ctx['o'] = rel_items[-1][0], rel_items[-1][1]
                if last_ctx['kind'][0] in ('self', 'appendix') and rel_candidates:
                    for x in rel_items:
                        lbl = f"{last_ctx['label']} {item_label(x)}"
                        if any(has_item(a, x) for a in rel_candidates):
                            if title_ok:
                                add(found, lbl)
                        else:
                            add(missing_items, lbl)
            prev_end, prev_kind, prev_no, prev_had_items, prev_app_tag_src = rel_end, last_ctx['kind'], None, bool(rel_items), last_ctx.get('app_tag_src', '')
            continue

        no = f'제{m.group(1)}조의{m.group(2)}' if m.group(2) else f'제{m.group(1)}조'
        t, t_title = match_title_after(draft_text, m.end())
        items, _ = cited_items_with_end(draft_text, t.end() if t else m.end())
        between = draft_text[prev_end:m.start()] if prev_end is not None else None
        inherited = False
        app_tag_src = ''
        if prev_kind and between is not None:
            am_between = APPENDIX_TAIL_RE.search(between)
            if am_between and CONTINUE_RE.match(between[:am_between.start()]):
                if prev_kind[0] in ('ext', 'unknown'):
                    base_lbl = re.sub(r'\s+부\s*칙$', '', prev_kind[1])
                    kind = (prev_kind[0], f'{base_lbl} 부칙')
                else:
                    kind = ('appendix', '')
                    app_tag_src = between[am_between.start():]
                inherited = True
            elif CONTINUE_RE.match(between):
                # 외부·미등록 법령 뒤 단순 쉼표에서 괄호 제목이 새로 붙거나 같은 조 번호가 반복되면 별도 내부 조문 나열로 보고 상속을 멈춘다
                bare_comma = ',' in between and not re.search(r'[·ㆍ~∼～\-–－]|및|와|과|또는|내지|부터|까지', between)
                cur_has_title = bool(t and not NON_TITLE_PAREN_RE.match(t_title.strip()))
                prev_had_title = bool(re.match(r'^[ \t]*[(（\[【]', between))
                break_ext = (
                    prev_kind[0] in ('ext', 'unknown')
                    and bare_comma
                    and ((cur_has_title and not prev_had_title) or (no == prev_no and (cur_has_title or bool(items))))
                )
                if not break_ext:
                    kind = prev_kind
                    inherited = True
                    if kind[0] == 'appendix':
                        app_tag_src = prev_app_tag_src
        if not inherited:
            prefix = draft_text[max(0, m.start() - PREFIX_WINDOW):m.start()]
            kind, named = classify_citation(prefix, extra_laws, self_names, last_law, aliases)
            if named:
                last_law = kind
            if kind[0] == 'appendix':
                am_pref = APPENDIX_TAIL_RE.search(prefix)
                if am_pref:
                    app_tag_src = prefix[am_pref.start():]
        # 반복 조 범위(제1조~제5조·제1조부터 제5조까지·제1조 내지 제5조)의 중간 조문 실존·삭제 검증
        if (inherited and kind[0] in ('self', 'appendix') and prev_kind == kind
                and not prev_had_items and between is not None and ARTICLE_RANGE_BETWEEN_RE.match(between)):
            pm = re.fullmatch(r'제(\d+)조', prev_no or '')
            cm = re.fullmatch(r'제(\d+)조', no)
            if pm and cm:
                a_num, b_num = int(pm.group(1)), int(cm.group(1))
                if a_num < b_num and b_num - a_num <= 30:
                    mid_table = tables[kind[0]]
                    mid_req_tags = extract_appendix_tags(prev_app_tag_src) if kind[0] == 'appendix' else frozenset()
                    for k in range(a_num + 1, b_num):
                        mid_no = f'제{k}조'
                        mid_lbl = f'부칙 {mid_no}' if kind[0] == 'appendix' else mid_no
                        if mid_no not in mid_table:
                            add(missing, mid_lbl)
                            continue
                        mid_pool = mid_table[mid_no]
                        if mid_req_tags:
                            mid_pool = [a for a in mid_pool if mid_req_tags.issubset(a.get('app_tags', frozenset()))]
                            if not mid_pool:
                                add(missing, mid_lbl)
                                continue
                        if not any(not a['deleted'] for a in mid_pool):
                            add(deleted, mid_lbl)
                        else:
                            add(found, mid_lbl)
        prev_end, prev_kind, prev_no, prev_had_items, prev_app_tag_src = m.end(), kind, no, bool(items), app_tag_src

        cur_h = items[-1][0] if items else ''
        cur_o = items[-1][1] if items else ''
        if kind[0] == 'ext':
            add(external, f'{kind[1]} {no}')
            last_ctx = {'kind': kind, 'label': f'{kind[1]} {no}', 'candidates': [], 'h': cur_h, 'o': cur_o, 'app_tag_src': ''}
            continue
        if kind[0] == 'unknown':
            add(unknown, f'{kind[1]} {no}')
            last_ctx = {'kind': kind, 'label': f'{kind[1]} {no}', 'candidates': [], 'h': cur_h, 'o': cur_o, 'app_tag_src': ''}
            continue
        table = tables[kind[0]]
        label = f'부칙 {no}' if kind[0] == 'appendix' else no
        labels = [f'{label} {item_label(x)}' for x in items] or [label]
        if no not in table:
            for x in labels:
                add(missing, x)
            last_ctx = {'kind': kind, 'label': label, 'candidates': [], 'h': cur_h, 'o': cur_o, 'app_tag_src': app_tag_src}
            continue
        pool = table[no]
        if kind[0] == 'appendix':
            req_tags = extract_appendix_tags(app_tag_src)
            if req_tags:
                scoped_all = [a for a in pool if req_tags.issubset(a.get('app_tags', frozenset()))]
                if not scoped_all:
                    for x in labels:
                        add(missing, x)
                    last_ctx = {'kind': kind, 'label': label, 'candidates': [], 'h': cur_h, 'o': cur_o, 'app_tag_src': app_tag_src}
                    continue
                pool = scoped_all
        live = [a for a in pool if not a['deleted']]
        if not live:
            add(deleted, label)
            last_ctx = {'kind': kind, 'label': label, 'candidates': [], 'h': cur_h, 'o': cur_o, 'app_tag_src': app_tag_src}
            continue
        # 제목을 함께 쓴 인용은 같은 번호 조문 중 제목이 일치하는 조문이 있어야 [OK]. 틀리면 [CHECK]에만 둔다("제5조(이하 같다)" 같은 관용 괄호는 제외)
        candidates = resolve_title_candidates(live, label, t, t_title)
        if candidates is None:
            last_ctx = {'kind': kind, 'label': label, 'candidates': [], 'h': cur_h, 'o': cur_o, 'app_tag_src': app_tag_src}
            continue
        last_ctx = {'kind': kind, 'label': label, 'candidates': candidates, 'h': cur_h, 'o': cur_o, 'app_tag_src': app_tag_src}
        for x, text in zip(items or [None], labels):
            add(found if x is None or any(has_item(a, x) for a in candidates) else missing_items, text)
    return found, external, missing, unknown, title_mismatch, missing_items, deleted


# 별표·별지 인용: "별표 1", "별표 제1호의2", "별표 1·2", "별표 1~3", "별지 제2호서식"
ANNEX_CITE_RE = re.compile(
    r'(?<![가-힣A-Za-z0-9])별[ \t]*(?:'
    r'표[ \t]*(?:제[ \t]*)?(?P<t>\d{1,3})(?:의(?P<ts>\d{1,2})(?![ \t]*[호항목]))?(?P<more>(?:[ \t]*[·ㆍ~∼～][ \t]*\d{1,3}(?![\d.]))*)'
    r'|지[ \t]*제[ \t]*(?P<f>\d{1,3})(?:[ \t]*의[ \t]*(?P<fs>\d{1,2}))?[ \t]*호(?:[ \t]*의[ \t]*(?P<fs2>\d{1,2}))?)'
)
# 별표 앞에 이어 붙은 조문·별표 인용. 걷어 내고 남은 앞말로 어느 법령의 별표인지 본다("근로기준법 시행령 제10조 및 별표 1")
ANNEX_LEAD_CITE_RE = re.compile(
    r'(?:제[ \t]*\d{1,4}[ \t]*조(?:[ \t]*의[ \t]*\d{1,3})?(?:[ \t]*[(（][^()（）\n]{1,40}[)）])?'
    r'(?:[ \t]*(?:제[ \t]*)?\d{1,3}[ \t]*[항호](?:[ \t]*의[ \t]*\d{1,2})?|[ \t]*[가-하]목){0,3}'
    r'|별[ \t]*표[ \t]*(?:제[ \t]*)?\d{1,3}(?:[ \t]*의[ \t]*\d{1,2})?|별[ \t]*지[ \t]*제[ \t]*\d{1,3}[ \t]*호(?:[ \t]*서식)?)'
    r'[ \t]*(?:및|와|과|또는|,|·|ㆍ|의|에[ \t]*(?:따른|따라|의한)|관련)?[ \t]*[(（\[]?[ \t]*$'
)
ANNEX_DELETED_RE = re.compile(r'^[ \t\]>〉*)）]*(?:[<〈(（][^>〉)）\n]{0,40}[>〉)）][ \t]*)?(?:삭[ \t]*제|폐[ \t]*지)')


def annex_labels(m):
    if m.group('f'):
        sub = m.group('fs') or m.group('fs2')
        return ['별지 제%d호%s' % (int(m.group('f')), '의%d' % int(sub) if sub else '')]
    first = int(m.group('t'))
    if m.group('ts'):
        return ['별표 %d의%d' % (first, int(m.group('ts')))]
    nums = [first]
    for sep, n in re.findall(r'([·ㆍ~∼～])[ \t]*(\d{1,3})', m.group('more') or ''):
        n = int(n)
        nums.extend(range(nums[-1] + 1, n + 1) if sep in '~∼～' and 0 < n - nums[-1] <= 30 else [n])
    return ['별표 %d' % n for n in nums]


def verify_annexes(reg_text, draft_text, extra_laws=(), self_names=()):
    """초안이 인용한 등록 규정의 별표·별지가 규정 파일에 있는지 → (확인, 없음, 삭제됨, 확인 못 함[(이름, 이유)])"""
    registered, deleted_set = set(), set()
    reg_lines = norm_digits(nfc(reg_text)).split('\n')
    for i, line in enumerate(reg_lines):
        if '별' not in line or not is_annex_heading(reg_lines, i):
            continue
        m = ANNEX_CITE_RE.search(line)
        if m:
            (deleted_set if ANNEX_DELETED_RE.match(re.sub(r'^[ \t]*서식', '', line[m.end():])) else registered).update(annex_labels(m))
    draft = unwrap_inline_md(norm_digits(nfc(draft_text)))
    aliases = self_aliases(draft, self_names)
    draft_lines = draft.split('\n')
    found, missing, deleted, unsure = [], [], [], []

    def add(items, item):
        if item not in items:
            items.append(item)

    for i, line in enumerate(draft_lines):
        if '별' not in line or is_annex_heading(draft_lines, i):  # 초안에 붙인 별표의 제목은 인용이 아니다
            continue
        for m in ANNEX_CITE_RE.finditer(line):
            prefix = line[max(0, m.start() - PREFIX_WINDOW):m.start()]
            for _ in range(6):
                lead = ANNEX_LEAD_CITE_RE.search(prefix)
                if not lead:
                    break
                prefix = prefix[:lead.start()]
            core = strip_connector(prefix)
            for label in annex_labels(m):
                if SAME_LAW_PREFIX_RE.search(core) or SAME_REG_RE.search(core):
                    add(unsure, (label, '"같은 법·같은 규정"이 어느 규정인지 정할 수 없음'))
                    continue
                (kind, name), _named = classify_citation(prefix, extra_laws, self_names, ('', ''), aliases)
                if kind in ('ext', 'unknown'):
                    add(unsure, (f'{name} {label}', '등록 규정이 아님'))
                elif label in registered:
                    add(found, label)
                elif label in deleted_set:
                    add(deleted, label)
                elif not registered and not deleted_set:
                    add(unsure, (label, '규정 파일에 별표·별지가 들어 있지 않음'))
                else:
                    add(missing, label)
    return found, missing, deleted, unsure


def main():
    configure_stdio()
    p = argparse.ArgumentParser(description='로컬 규정 BM25 검색 및 인용 조문 검증')
    sub = p.add_subparsers(dest='cmd', required=True)
    ps = sub.add_parser('search')
    ps.add_argument('reg_file')
    ps.add_argument('query')
    ps.add_argument('-k', type=int, default=5)
    ps.add_argument('--max-chars', type=int, default=0, help='조문당 최대 출력 글자 수(0이면 제한 없음)')
    pv = sub.add_parser('verify')
    pv.add_argument('reg_file')
    pv.add_argument('draft_file')
    pv.add_argument('--external', action='append', nargs='*', default=[], help='추가 허용 외부 법령명(반복 지정 가능)')
    pv.add_argument('--name', action='append', nargs='*', default=[], help='등록 규정의 다른 이름(약칭, 반복 지정 가능)')
    args = p.parse_args()

    if args.cmd == 'search' and args.k < 1:
        print('오류: -k 값은 1 이상이어야 합니다.', file=sys.stderr)
        sys.exit(2)
    if args.cmd == 'search' and args.max_chars < 0:
        print('오류: --max-chars 값은 0 이상이어야 합니다.', file=sys.stderr)
        sys.exit(2)

    reg_text = read_utf8_file(args.reg_file)
    articles = parse_articles(reg_text)
    if not articles:
        print(f'오류: "{args.reg_file}"에서 "제○조(제목)" 형식의 조문을 찾지 못했습니다.', file=sys.stderr)
        sys.exit(2)

    if args.cmd == 'search':
        hits = bm25_search(articles, nfc(args.query), args.k)
        if not hits:
            print('관련 조문을 찾지 못했습니다.')
            return
        for a in hits:
            head = f"{article_label(a)}({a['title']})" if a['title'] else article_label(a)
            print(f'=== {head} ===')
            body = a['body']
            if args.max_chars and len(body) > args.max_chars:
                print(body[:args.max_chars].rstrip())
                print(f'... [생략: 전체 {len(body)}자 중 앞 {args.max_chars}자만 표시]')
            else:
                print(body)
            print()
    else:
        draft = read_utf8_file(args.draft_file)
        extra_laws = tuple(nfc(x) for grp in args.external for x in grp)
        extra_names = [nfc(x) for grp in args.name for x in grp]
        found, external, missing, unknown, title_mismatch, missing_items, deleted = verify_citations(
            articles, draft, extra_laws, reg_names(reg_text, extra_names)
        )
        annex_ok, annex_missing, annex_deleted, annex_unsure = verify_annexes(
            reg_text, draft, extra_laws, reg_names(reg_text, extra_names)
        )
        ambiguous = list(dict.fromkeys(m.group(0) for m in AMBIGUOUS_ART_RE.finditer(unwrap_inline_md(norm_digits(draft)))))
        print(
            f'검증 완료: 확인된 조문 {len(found)}건, 외부 법령(검증 제외) {len(external)}건, '
            f'미등록 조문·항·호 {len(missing) + len(missing_items) + len(deleted)}건, 확인 필요 {len(unknown) + len(title_mismatch) + len(ambiguous)}건'
        )
        if found:
            print('[OK] 등록 확인:', ', '.join(found))
        if annex_ok:
            print('[OK] 별표·별지 확인:', ', '.join(annex_ok))
        if external:
            print('[EXT] 외부 법령(검증 제외):', ', '.join(external))
        if unknown:
            print('[CHECK] 등록 규정이 아닌 법령·규정(확인 필요, --external 또는 --name 으로 지정):', ', '.join(unknown))
        if title_mismatch:
            print('[CHECK] 조문 제목 불일치:', ', '.join(title_mismatch))
        if ambiguous:
            print('[CHECK] 읽을 수 없는 조문 표기("제5조, 제9조"처럼 풀어 쓰세요):', ', '.join(ambiguous))
        if missing:
            print('[WARN] 등록 규정에 없는 조문:', ', '.join(missing))
        if missing_items:
            print('[WARN] 등록 규정에 없는 항·호:', ', '.join(missing_items))
        if deleted:
            print('[WARN] 삭제된 조문:', ', '.join(deleted))
        if annex_missing:
            print('[WARN] 등록 규정에 없는 별표·별지:', ', '.join(annex_missing))
        if annex_deleted:
            print('[WARN] 삭제된 별표·별지:', ', '.join(annex_deleted))
        if annex_unsure:
            print('[참고] 확인하지 못한 별표·별지:', ', '.join(f'{x}({why})' for x, why in annex_unsure))
        if not (found or external or missing or unknown or title_mismatch or missing_items or deleted or ambiguous) and not CITE_RE.search(unwrap_inline_md(norm_digits(nfc(draft)))):
            print('[참고] 초안에서 조문 인용(제○조)을 찾지 못했습니다.')
        if missing or unknown or title_mismatch or missing_items or deleted or ambiguous or annex_missing or annex_deleted:
            sys.exit(1)


if __name__ == '__main__':
    main()
