#!/usr/bin/env python3
"""로컬 규정 한국어 2음절(Bigram) BM25 검색 및 초안 인용 조문 검증 CLI (표준 라이브러리 전용)

사용법:
  python3 search_regs.py search <규정파일.md> "<검색어>" [-k 5]
  python3 search_regs.py verify <규정파일.md> <보고서초안.md> [--external 법령명 ...] [--name 규정약칭 ...]

verify 출력: [OK] 등록 확인 · [EXT] 외부 법령(검증 제외) · [CHECK] 확인 필요(타 규정·목록 밖 법령, 조문 제목 불일치)
            · [WARN] 등록 규정에 없는 조문
종료 코드: 0 통과 · 1 [CHECK] 또는 [WARN] 있음 · 2 사용법·파일·인코딩 오류
"""
import argparse
import bisect
import math
import re
import sys
from collections import Counter

# 조문 제목 괄호: 한 겹 중첩까지 허용("제3조(징계(경고 포함)의 기준)")
TITLE_PAT = r'[(（]((?:[^()（）\n]|[(（][^()（）\n]*[)）])+)[)）]'
# 줄 맨 앞의 "제○조(제목)"을 조문 경계로 인식한다. 법제처 형식처럼 같은 줄에 본문이 이어져도 되지만,
# 닫는 괄호 바로 뒤에 조사가 붙은 본문 교차참조("제99조(연계)는 준용한다")는 경계로 보지 않는다
ARTICLE_HEAD_LINE_RE = re.compile(
    r'^(제\s*\d+\s*조(?:\s*의\s*\d+)?)\s*' + TITLE_PAT + r'(?:\s+\S.*)?$'
)
# "부칙", "부칙 <제10호, 2026. 1. 1.>" 줄: 이후 조문은 본칙과 따로 관리한다(부칙 제1조가 본칙 제1조를 덮지 않게)
APPENDIX_LINE_RE = re.compile(r'^부\s*칙(?:\s*[<〈《(（\[].*)?$')
# 공백 포함 가지조문("제5조의 99")을 인식하되 "제5조의 3가지", "제5조의 12가지" 같은 수량·단위 표현은 본조("제5조")로 유지한다
CITE_RE = re.compile(
    r'제\s*(\d+)\s*조(?:\s*의\s*(\d+)(?!\d|\s*(?:가지|개|건|명|회|차|항|호|목|일|월|년|원|배|번)))?'
)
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
    r'|[가-힣A-Za-z0-9]{2,24}(?:법률|시행령|시행규칙|조례)'
    r'|[가-힣A-Za-z0-9·]{1,24}법[ \t]+(?:시행령|시행규칙))\s*$'
)
SUB_LAW_TAIL_RE = re.compile(r'[ \t]+(시행령|시행규칙)$')
# "같은 법", "동법 시행령": 단어 중간("노동법")은 제외
SAME_LAW_PREFIX_RE = re.compile(r'(?<![가-힣A-Za-z0-9])(?:같은|동)\s*법\s*(시행령|시행규칙)?\s*$')
REG_SUFFIX_PAT = r'(?:규정|규칙|지침|세칙|요령|기준|내규)'
# "같은 규정", "동 규정": 바로 앞에 인용한 규정을 가리킨다(타 규정 뒤라면 그 규정)
SAME_REG_RE = re.compile(r'(?<![가-힣A-Za-z0-9])(?:같은|동)\s*' + REG_SUFFIX_PAT + r'\s*$')
# "이 규정", "본 규정", "해당 규정": 등록 규정 자신
SELF_REF_RE = re.compile(r'(?<![가-힣A-Za-z0-9])(?:이|본|해당)\s*' + REG_SUFFIX_PAT + r'\s*$')
# 인용 바로 앞의 법령·규정 이름(목록에 없는 이름도 잡아 "확인 필요"로 돌린다)
LAW_NAME_TAIL_RE = re.compile(
    r'(?:「([^」\n]{1,60})」|([가-힣A-Za-z0-9·]*(?:법률|법|시행령|시행규칙|규칙|규정|세칙|지침|강령|조례|정관|훈령|예규|요령|내규)))\s*$'
)
LAW_SUFFIX_END_RE = re.compile(r'(?:법률|법|시행령|시행규칙|규칙|규정|세칙|지침|강령|조례|정관|훈령|예규|요령|내규)$')
# 이름과 조 번호 사이에 끼는 표현: 괄호 개정 표기, "의", "상", "중", "에서 정한", "에 따른"
CONNECTOR_TAIL_RE = re.compile(
    r'(?:[(（][^()（）\n]{1,40}[)）])?[ \t]*(?:의|상|중|에서[ \t]*정한|에서[ \t]*정하는|에[ \t]*따른)?[ \t]*$'
)
APPENDIX_TAIL_RE = re.compile(r'(?<![가-힣A-Za-z0-9])부\s*칙\s*$')
# 앞 인용과 접속어·항·호·괄호 제목만 사이에 둔 연속 인용("제76조의2 및 제76조의3")은 앞 인용의 법령을 이어받는다.
# 줄바꿈을 넘으면 이어받지 않는다(다음 줄 첫머리 "제99조"가 앞 줄 외부 법령으로 빠지지 않게)
CONTINUE_RE = re.compile(
    r'^(?:[ \t]|,|·|및|와|과|또는|내지|부터|까지'
    r'|제[ \t]*\d+[ \t]*(?:항|호|목)(?:[ \t]*의[ \t]*\d+)?'
    r'|[(（][^()（）\n]{1,40}[)）])*\Z'
)
TITLE_AFTER_RE = re.compile(r'[ \t]*' + TITLE_PAT)


def configure_stdio():
    # Windows 에서도 UTF-8 · LF 로 출력한다(Node 스크립트와 같은 형식, 줄 끝 \r 로 결과 비교가 깨지지 않게)
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace', newline='\n')
        except Exception:
            pass


def read_utf8_file(path):
    try:
        with open(path, encoding='utf-8-sig') as f:
            return f.read()
    except UnicodeDecodeError:
        print(f'오류: "{path}" 파일이 UTF-8 인코딩이 아닙니다. UTF-8로 저장한 뒤 다시 시도해 주세요.', file=sys.stderr)
        sys.exit(2)
    except OSError as e:
        print(f'오류: "{path}" 파일을 읽지 못했습니다 ({e}).', file=sys.stderr)
        sys.exit(2)


def norm_no(raw):
    m = re.search(r'제\s*(\d+)\s*조(?:\s*의\s*(\d+))?', raw or '')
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
        s = s[2:-2].strip()
    return s


def article_key(no):
    m = re.match(r'\uc81c(\d+)\uc870(?:\uc758(\d+))?$', no)
    return (int(m.group(1)), int(m.group(2) or 0)) if m else (0, 0)


def parse_articles(text):
    """\uc870\ubb38 \ubaa9\ub85d. \uac01 \uc870\ubb38\uc740 {'no', 'title', 'part'('\ubcf8\uce59'|'\ubd80\uce59'), 'body', 'tokens'}

    - "\ubd80\uce59" \uc904 \uc774\ud6c4 \uc870\ubb38\uc740 part='\ubd80\uce59'\uc73c\ub85c \ub530\ub85c \ub454\ub2e4.
    - \ub9c8\ud06c\ub2e4\uc6b4 \uc81c\ubaa9(#, **)\uc774 \uc544\ub2cc "\uc81c\u25cb\uc870(\uc81c\ubaa9) \u2026" \uc904\uc740 \uc870 \ubc88\ud638\uac00 \uc55e \uc870\ubb38\ubcf4\ub2e4 \ud074 \ub54c(\ub610\ub294 \uc81c1\uc870\ub85c \uc0c8\ub85c \uc2dc\uc791\ud560 \ub54c)\ub9cc
      \uc0c8 \uc870\ubb38\uc73c\ub85c \ubcf8\ub2e4. \ubcf8\ubb38 \uc904 \uccab\uba38\ub9ac\uc758 \uad50\ucc28\ucc38\uc870("\uc81c2\uc870(\uc815\uc758) \uc81c1\ud638\uc5d0 \ub530\ub978 \u2026")\uac00 \uc870\ubb38\uc744 \uc790\ub974\uc9c0 \uc54a\uac8c \ud55c\ub2e4.
    """
    clean = (text or '').lstrip('\ufeff').replace('\r\n', '\n').replace('\r', '\n')
    lines = clean.split('\n')
    headers, stops = [], []
    part, last_key = '\ubcf8\uce59', None
    for idx, line in enumerate(lines):
        stripped = line.strip()
        candidate = strip_md_heading(line)
        if APPENDIX_LINE_RE.match(candidate):
            part, last_key = '\ubd80\uce59', None
            stops.append(idx)
            continue
        m = ARTICLE_HEAD_LINE_RE.match(candidate)
        if m:
            no = norm_no(m.group(1))
            key = article_key(no)
            marked = stripped.startswith(('#', '**'))
            if marked or last_key is None or key > last_key or key == (1, 0):
                headers.append((idx, no, m.group(2).strip(), part))
                stops.append(idx)
                last_key = key
            continue
        if stripped.startswith('#'):
            # \uc7a5\u00b7\uc808 \uc81c\ubaa9\uc774\ub098 \ub2e4\ub978 \ubb38\uc11c \uc81c\ubaa9: \uc870 \ubc88\ud638 \uc21c\uc11c \ud655\uc778\uc744 \uc0c8\ub85c \uc2dc\uc791
            last_key = None

    articles = []
    for line_idx, no, title, art_part in headers:
        pos = bisect.bisect_right(stops, line_idx)
        end_idx = stops[pos] if pos < len(stops) else len(lines)
        body = '\n'.join(lines[line_idx:end_idx]).strip()
        articles.append({'no': no, 'title': title, 'part': art_part, 'body': body, 'tokens': bigrams(body)})
    return articles


def article_label(a):
    return f"\ubd80\uce59 {a['no']}" if a.get('part') == '\ubd80\uce59' else a['no']


def bm25_search(articles, query, k=5):
    q_tokens = bigrams(query)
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


def match_external_law(core, extra_laws):
    trimmed = core.rstrip()
    # "근로기준법 시행령"처럼 띄어 쓴 하위 법령은 본법 이름으로 목록을 찾고 하위 명칭을 붙인다
    base, sub = trimmed, ''
    sm = SUB_LAW_TAIL_RE.search(trimmed)
    if sm:
        base, sub = trimmed[:sm.start()], sm.group(1)
    for law in (*extra_laws, *KNOWN_EXT_LAWS):
        for token in (f'「{law}」', law):
            if base.endswith(token):
                # 단어 중간 우연 일치 방지: 바로 앞이 한글/영문/숫자가 아니어야 한다
                before_idx = len(base) - len(token) - 1
                if before_idx < 0 or not re.match(r'[가-힣A-Za-z0-9]', base[before_idx]):
                    return f'{token} {sub}' if sub else token
    m = EXT_SUFFIX_RE.search(trimmed)
    if m:
        return m.group(0).strip()
    return ''


def reg_names(text, extra_names=()):
    """등록 규정 자신의 이름: 첫 줄 제목(# 제목, 또는 규정·규칙 등으로 끝나는 첫 줄) + --name 으로 받은 별칭"""
    names = [n.strip() for n in extra_names if n.strip()]
    for line in (text or '').lstrip('﻿').splitlines():
        s = line.strip()
        if not s:
            continue
        t = strip_md_heading(s)
        if not ARTICLE_HEAD_LINE_RE.match(t):
            title = re.sub(r'\s*[(（\[][^)）\]]*[)）\]]\s*$', '', t).strip()
            if title and (s.startswith('#') or LAW_SUFFIX_END_RE.search(title)):
                names.append(title)
        break
    return names


def squash(s):
    return re.sub(r'[\s「」]', '', s or '')


def is_self_name(core, names):
    """인용 앞 이름이 등록 규정 자신의 이름인지 판단한다.

    전체 이름(또는 --name 별칭)과 끝이 같으면 자기 규정이다. 기관명 같은 앞부분을 뺀 이름도 인정하되,
    끝에서부터 같은 글자가 이름의 60% 이상(4자 이상)일 때만 인정한다.
    "성희롱 예방 및 조사 규정"이 "… 괴롭힘 예방 및 조사 규정"의 끝부분과 겹친다고 자기 규정으로 보지 않게 한다.
    """
    tail = squash(core)
    for name in names:
        nn = squash(name)
        if len(nn) < 2:
            continue
        if tail.endswith(nn):
            return True
        k = 0
        while k < min(len(tail), len(nn)) and tail[-1 - k] == nn[-1 - k]:
            k += 1
        if k >= 4 and k >= len(nn) * 0.6:
            return True
    return False


def strip_connector(prefix):
    s = prefix.rstrip()
    m = CONNECTOR_TAIL_RE.search(s)
    return s[:m.start()].rstrip() if m else s


def base_law_name(label):
    s = (label or '').replace('「', '').replace('」', '').strip()
    s = re.sub(r'\s+부\s*칙$', '', s)
    return SUB_LAW_TAIL_RE.sub('', s)


def unknown_label(core, name_match):
    if name_match.group(1):
        return name_match.group(1).strip()
    name = name_match.group(2).strip()
    if len(name) > 2:
        return name
    # "조사 규정"처럼 띄어 쓴 이름은 앞 단어 몇 개를 함께 보여 준다
    head = re.split(r'[,.;:]', core)[-1].split()
    return ' '.join(head[-5:]) or name


def classify_citation(prefix, extra_laws, self_names, last_law):
    """((종류, 이름), 이름을_밝힌_인용인지)

    종류: 'ext' 외부 법령 · 'self' 등록 규정 본칙 · 'appendix' 등록 규정 부칙 · 'unknown' 목록 밖 법령·규정
    last_law: 마지막으로 이름을 밝혀 인용한 (종류, 이름). "같은 법", "같은 규정"을 풀 때 쓴다
    """
    core = strip_connector(prefix)
    am = APPENDIX_TAIL_RE.search(core)
    if am:
        (kind, label), named = classify_citation(core[:am.start()], extra_laws, self_names, last_law)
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
    ext_label = match_external_law(core, extra_laws)
    if ext_label:
        return ('ext', ext_label), True
    same_reg = SAME_REG_RE.search(core)
    if same_reg:
        kind, label = last_law
        if kind == 'unknown':
            return ('unknown', f'{same_reg.group(0).strip()}({base_law_name(label)})'), False
        return ('self', ''), False
    if SELF_REF_RE.search(core):
        return ('self', ''), True
    name_match = LAW_NAME_TAIL_RE.search(core)
    if name_match:
        if is_self_name(core, self_names):
            return ('self', ''), True
        return ('unknown', unknown_label(core, name_match)), True
    return ('self', ''), False


def norm_title(s):
    return re.sub(r'\s+', '', (s or '').replace('（', '(').replace('）', ')'))


def verify_citations(articles, draft_text, extra_laws=(), self_names=()):
    # 같은 조 번호가 여럿이면 먼저 나온 조문을 기준으로 한다(부칙은 따로)
    tables = {'self': {}, 'appendix': {}}
    for a in articles:
        tables['appendix' if a.get('part') == '부칙' else 'self'].setdefault(a['no'], a['title'])
    found, external, missing, unknown, title_mismatch = [], [], [], [], []

    def add(items, item):
        if item not in items:
            items.append(item)

    last_law = ('', '')
    prev_end, prev_kind = None, None
    for m in CITE_RE.finditer(draft_text):
        no = f'제{m.group(1)}조의{m.group(2)}' if m.group(2) else f'제{m.group(1)}조'
        between = draft_text[prev_end:m.start()] if prev_end is not None else None
        if prev_kind and between is not None and CONTINUE_RE.match(between):
            kind = prev_kind
        else:
            prefix = draft_text[max(0, m.start() - PREFIX_WINDOW):m.start()]
            kind, named = classify_citation(prefix, extra_laws, self_names, last_law)
            if named:
                last_law = kind
        prev_end, prev_kind = m.end(), kind

        if kind[0] == 'ext':
            add(external, f'{kind[1]} {no}')
            continue
        if kind[0] == 'unknown':
            add(unknown, f'{kind[1]} {no}')
            continue
        table = tables[kind[0]]
        label = f'부칙 {no}' if kind[0] == 'appendix' else no
        if no not in table:
            add(missing, label)
            continue
        # 제목을 함께 쓴 인용은 제목까지 맞아야 [OK]. 틀리면 [CHECK]에만 둔다
        t = TITLE_AFTER_RE.match(draft_text, m.end())
        if t and table[no] and norm_title(t.group(1)) != norm_title(table[no]):
            add(title_mismatch, f'{label}({t.group(1)}) → 등록 제목 "{table[no]}"')
        else:
            add(found, label)
    return found, external, missing, unknown, title_mismatch


def main():
    configure_stdio()
    p = argparse.ArgumentParser(description='로컬 규정 BM25 검색 및 인용 조문 검증')
    sub = p.add_subparsers(dest='cmd', required=True)
    ps = sub.add_parser('search')
    ps.add_argument('reg_file')
    ps.add_argument('query')
    ps.add_argument('-k', type=int, default=5)
    pv = sub.add_parser('verify')
    pv.add_argument('reg_file')
    pv.add_argument('draft_file')
    pv.add_argument('--external', nargs='*', default=[], help='추가 허용 외부 법령명')
    pv.add_argument('--name', nargs='*', default=[], help='등록 규정의 다른 이름(약칭)')
    args = p.parse_args()

    if args.cmd == 'search' and args.k < 1:
        print('오류: -k 값은 1 이상이어야 합니다.', file=sys.stderr)
        sys.exit(2)

    reg_text = read_utf8_file(args.reg_file)
    articles = parse_articles(reg_text)
    if not articles:
        print(f'오류: "{args.reg_file}"에서 "제○조(제목)" 형식의 조문을 찾지 못했습니다.', file=sys.stderr)
        sys.exit(2)

    if args.cmd == 'search':
        hits = bm25_search(articles, args.query, args.k)
        if not hits:
            print('관련 조문을 찾지 못했습니다.')
            return
        for a in hits:
            head = f"{article_label(a)}({a['title']})" if a['title'] else article_label(a)
            print(f'=== {head} ===')
            print(a['body'])
            print()
    else:
        draft = read_utf8_file(args.draft_file)
        found, external, missing, unknown, title_mismatch = verify_citations(
            articles, draft, tuple(args.external), reg_names(reg_text, args.name)
        )
        print(
            f'검증 완료: 확인된 조문 {len(found)}건, 외부 법령(검증 제외) {len(external)}건, '
            f'미등록 조문 {len(missing)}건, 확인 필요 {len(unknown) + len(title_mismatch)}건'
        )
        if found:
            print('[OK] 등록 확인:', ', '.join(found))
        if external:
            print('[EXT] 외부 법령(검증 제외):', ', '.join(external))
        if unknown:
            print('[CHECK] 등록 규정이 아닌 법령·규정(확인 필요, --external 또는 --name 으로 지정):', ', '.join(unknown))
        if title_mismatch:
            print('[CHECK] 조문 제목 불일치:', ', '.join(title_mismatch))
        if missing:
            print('[WARN] 등록 규정에 없는 조문:', ', '.join(missing))
        if missing or unknown or title_mismatch:
            sys.exit(1)


if __name__ == '__main__':
    main()
