#!/usr/bin/env python3
"""로컬 규정 한국어 2음절(Bigram) BM25 검색 및 초안 인용 조문 검증 CLI (표준 라이브러리 전용)

사용법:
  python3 search_regs.py search <규정파일.md> "<검색어>" [-k 5]
  python3 search_regs.py verify <규정파일.md> <보고서초안.md> [--external 법령명 ...]
"""
import argparse
import math
import re
import sys
from collections import Counter

# 한 줄 전체가 조문 제목("제○조(제목)")으로만 이루어진 경우만 조문 경계로 인식한다
ARTICLE_HEAD_LINE_RE = re.compile(
    r'^(제\s*\d+\s*조(?:\s*의\s*\d+)?)\s*[(（]([^)）]+)[)）]$'
)
# 공백 포함 가지조문("제5조의 99")을 인식하되 "제5조의 3가지" 같은 수량·단위 표현은 본조("제5조")로 유지한다
CITE_RE = re.compile(
    r'제\s*(\d+)\s*조(?:\s*의\s*(\d+)(?!\s*(?:가지|개|건|명|회|차|항|호|목|일|월|년|원|배|번)))?'
)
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
EXT_SUFFIX_RE = re.compile(
    r'(?:「[^」\n]{1,40}(?:법률|시행령|시행규칙|조례)」|[가-힣A-Za-z0-9]{2,24}(?:법률|시행령|시행규칙|조례))\s*$'
)
SAME_LAW_PREFIX_RE = re.compile(r'(?:같은|동)\s*법\s*$')


def configure_stdio():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')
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


def parse_articles(text):
    clean = (text or '').lstrip('\ufeff').replace('\r\n', '\n').replace('\r', '\n')
    lines = clean.split('\n')
    headers = []
    for idx, line in enumerate(lines):
        candidate = strip_md_heading(line)
        m = ARTICLE_HEAD_LINE_RE.match(candidate)
        if m:
            headers.append((idx, norm_no(m.group(1)), m.group(2).strip()))

    articles = []
    for i, (line_idx, no, title) in enumerate(headers):
        end_idx = headers[i + 1][0] if i + 1 < len(headers) else len(lines)
        body = '\n'.join(lines[line_idx:end_idx]).strip()
        articles.append({'no': no, 'title': title, 'body': body, 'tokens': bigrams(body)})
    return articles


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


def match_external_law(prefix, extra_laws):
    trimmed = prefix.rstrip()
    for law in (*extra_laws, *KNOWN_EXT_LAWS):
        if trimmed.endswith(law) or trimmed.endswith(f'「{law}」'):
            # 단어 중간 우연 일치 방지: 바로 앞이 한글/영문/숫자가 아니어야 한다
            token = f'「{law}」' if trimmed.endswith(f'「{law}」') else law
            before_idx = len(trimmed) - len(token) - 1
            if before_idx < 0 or not re.match(r'[가-힣A-Za-z0-9]', trimmed[before_idx]):
                return token
    m = EXT_SUFFIX_RE.search(prefix)
    if m:
        return m.group(0).strip()
    return ''


def verify_citations(articles, draft_text, extra_laws=()):
    known = {a['no'] for a in articles}
    found, external, missing = [], [], []
    seen = set()
    last_ext_law = ''
    for m in CITE_RE.finditer(draft_text):
        no = f'제{m.group(1)}조의{m.group(2)}' if m.group(2) else f'제{m.group(1)}조'
        prefix = draft_text[max(0, m.start() - 48):m.start()]
        ext_label = match_external_law(prefix, extra_laws)
        if ext_label:
            last_ext_law = ext_label
        elif last_ext_law:
            same_match = SAME_LAW_PREFIX_RE.search(prefix)
            if same_match:
                ext_label = f'{same_match.group(0).strip()}({last_ext_law})'

        key = (no, ext_label)
        if key in seen:
            continue
        seen.add(key)
        if ext_label:
            external.append(f'{ext_label} {no}')
        elif no in known:
            if no not in found:
                found.append(no)
        else:
            if no not in missing:
                missing.append(no)
    return found, external, missing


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
    args = p.parse_args()

    if args.cmd == 'search' and args.k < 1:
        print('오류: -k 값은 1 이상이어야 합니다.', file=sys.stderr)
        sys.exit(2)

    articles = parse_articles(read_utf8_file(args.reg_file))
    if not articles:
        print(f'오류: "{args.reg_file}"에서 "제○조(제목)" 형식의 조문을 찾지 못했습니다.', file=sys.stderr)
        sys.exit(2)

    if args.cmd == 'search':
        hits = bm25_search(articles, args.query, args.k)
        if not hits:
            print('관련 조문을 찾지 못했습니다.')
            return
        for a in hits:
            head = f"{a['no']}({a['title']})" if a['title'] else a['no']
            print(f'=== {head} ===')
            print(a['body'])
            print()
    else:
        draft = read_utf8_file(args.draft_file)
        found, external, missing = verify_citations(articles, draft, tuple(args.external))
        print(f'검증 완료: 확인된 조문 {len(found)}건, 외부 법령(검증 제외) {len(external)}건, 미등록 조문 {len(missing)}건')
        if found:
            print('[OK] 등록 확인:', ', '.join(found))
        if external:
            print('[EXT] 외부 법령(검증 제외):', ', '.join(external))
        if missing:
            print('[WARN] 등록 규정에 없는 조문:', ', '.join(missing))
            sys.exit(1)


if __name__ == '__main__':
    main()
