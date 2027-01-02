"""Calibrate the UC local selector from rmuc-replay-v4 frame streams.

Pass training recordings first and one independent validation recording last.
Only reads complete frames, including the intact prefix of a native .part.
"""
import json
import math
import sys
from collections import deque


def frames(path):
    decode = json.JSONDecoder().raw_decode
    with open(path, encoding='utf-8', errors='replace') as stream:
        block = stream.read(524288)
        if not block.startswith('{"format":"rmuc-replay-v4","metadata":'):
            raise ValueError('requires a native v4 replay')
        if decode(block.split('"metadata":', 1)[1])[0]['map'] != 'rmuc2027':
            raise ValueError('requires UC 2027')
        block = block.split('"frames":[', 1)[1]
        while True:
            if len(block) < 262144:
                block += stream.read(524288)
            if not block or block[0] == ']':
                return
            try:
                frame, end = decode(block)
            except json.JSONDecodeError:
                if path.endswith('.part') and len(block) < 262144:
                    return
                raise
            yield frame
            block = block[end:].removeprefix(',')


def samples(path):
    # Predict a damaging exchange and whether the opponent will fall in
    # the next second. Future events are labels only, never policy inputs.
    window = deque()
    for f in frames(path):
        bots = [r for r in f['robots'] if r['alive'] and not r['invulnerable']
                and r['role'] != 'aerial' and not r['red_card']]
        hits = {(ev['source'], ev['robot']) for ev in f['events']
                if ev['type'] == 'hit' and ev['damage'] > 0}
        dead = {ev['robot'] for ev in f['events'] if ev['type'] == 'destroy'}
        window.append((f['time'], bots, hits, dead))
        if f['time'] - window[0][0] < 1:
            continue
        _, previous, _, _ = window.popleft()
        if f['tick'] % 5:
            continue
        hits = set().union(*(s[2] for s in window))
        dead = set().union(*(s[3] for s in window))
        for own in previous:
            for foe in previous:
                if own['team'] == foe['team']:
                    continue
                dx, dy = own['x']-foe['x'], own['y']-foe['y']
                d = math.hypot(dx, dy)
                if not 0 < d <= (12 if own['role']=='heavy' else 9.5):
                    continue
                closing = (dx*foe['vx'] + dy*foe['vy']) / d
                yield (d, closing, foe['hp']/foe['max_hp'],
                       (foe['id'], own['id']) in hits, foe['id'] in dead)


def split(rows, feature, label, thresholds):
    # Binary CART, weighted Gini. Restrict each split to its tactical role.
    def cost(limit):
        left = [r for r in rows if r[feature] <= limit]
        n, total = len(left), len(rows)
        if min(n,total-n) < 0.025*total:
            return math.inf
        a = sum(r[label] for r in left)
        b = sum(r[label] for r in rows)-a
        return a*(n-a)/n + b*(total-n-b)/(total-n)
    result = min(thresholds, key=cost)
    if not rows or not math.isfinite(cost(result)):
        raise ValueError('insufficient samples for split')
    return result


def main(paths):
    if len(paths) < 2:
        raise SystemExit('pass training replays followed by a validation replay')
    train = [row for path in paths[:-1] for row in samples(path)]
    valid = list(samples(paths[-1]))
    near = split(train, 0, 3, [i/4 for i in range(6,19)])
    close = split([r for r in train if r[0]>near], 1, 3, [i/4 for i in range(1,9)])
    low = split(train, 2, 4, [i/20 for i in range(3,11)])
    print('distance_m', near, 'closing_mps', close, 'hp_fraction', low)
    for name, rows in [('train',train), ('validation',valid)]:
        print(name, len(rows), 'pair samples')
        for key, label, pred in [('incoming',3,lambda r:r[0]<=near or r[1]>close),
                                 ('finish',4,lambda r:r[2]<=low)]:
            for flag in (True,False):
                group = [r for r in rows if pred(r)==flag]
                print(key,flag,sum(r[label] for r in group),'/',len(group))


if __name__ == '__main__':
    main(sys.argv[1:])
