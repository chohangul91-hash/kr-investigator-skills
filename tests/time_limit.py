#!/usr/bin/env python3
"""긴 입력을 제한 시간 안에 처리하는지 확인한다(run_tests.sh, test_v030.mjs 에서 사용, 외부 패키지 없음).

사용법: python3 time_limit.py <제한 초> <명령> [인자 ...]

- 경과 시간이 아니라 명령이 실제로 쓴 CPU 시간을 잰다. 다른 프로그램이 CPU 를 쓰는 동안 기다린 시간은 세지 않는다.
- Windows 는 표준 라이브러리만으로 자식의 CPU 시간을 재기 어려워 경과 시간을 잰다.
- 제한을 넘으면 최대 3번까지 다시 재서 한 번이라도 안에 들면 통과한다. 길이의 제곱으로 느려진 코드는 매번 넘는다.
- 종료 코드: 제한 안이면 명령의 종료 코드 그대로, 넘으면 99.
"""
import subprocess
import sys
import time

try:
    import resource
except ImportError:  # Windows
    resource = None

ATTEMPTS = 3
HANG_SECONDS = 60
TOO_SLOW = 99


def clock():
    if resource is None:
        return time.perf_counter()
    used = resource.getrusage(resource.RUSAGE_CHILDREN)
    return used.ru_utime + used.ru_stime


def main(argv):
    limit, cmd = float(argv[0]), argv[1:]
    spent = []
    for _ in range(ATTEMPTS):
        started = clock()
        try:
            done = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=HANG_SECONDS)
        except subprocess.TimeoutExpired:
            spent.append(f'{HANG_SECONDS}초 안에 끝나지 않음')
            break
        took = clock() - started
        if took < limit:
            sys.stdout.buffer.write(done.stdout)
            sys.stderr.buffer.write(done.stderr)
            return done.returncode
        spent.append(f'{took:.2f}초')
    kind = '경과' if resource is None else 'CPU'
    sys.stderr.buffer.write(f'처리 시간 초과: {kind} 제한 {limit}초, 실측 {", ".join(spent)}\n'.encode('utf-8'))
    return TOO_SLOW


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
