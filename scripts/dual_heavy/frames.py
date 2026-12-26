"""Decode the selected source frames at their presentation timestamps, no audio."""
import hashlib
import json
from pathlib import Path
import sys

import av

out = Path(__file__).resolve().parents[2] / 'build' / 'dual-heavy' / 'source'
out.mkdir(parents=True, exist_ok=True)
video = Path(sys.argv[1])
shots = {
    0: '低位收纳', .2: '前臂离开台面', .4: '双臂外展', .8: '低位展开',
    1.2: '躯干抬升', 1.6: '双肘下沉', 2.4: '屈肘伸展',
    15.5: '低姿侧视', 16.9: '双臂对接', 17.5: '双手持握', 18: '夹爪近景',
    18.5: '核心灯带变化', 19.5: '画面左爪松开', 20.1: '左侧撤离，右侧仍持握',
    21: '双手取件', 23.6: '单侧先撤',
    25.2: '双臂分离', 26: '翻腕回收', 26.8: '对准两处仓位',
    27.6: '双单元入仓', 30: '侧视持握', 35: '三级兑换侧视',
    58.6: '侧向展臂', 59.4: '双臂平展',
}
rows = []
with av.open(str(video)) as container:
    for index, frame in enumerate(container.decode(video=0)):
        target = list(shots)[len(rows)]
        if frame.time < target - 0.5 / 30:
            continue
        assert abs(frame.time - target) <= 0.5 / 30
        filename = f'{index:04d}.png'
        frame.to_image().save(out / filename, compress_level=2)
        rows.append(dict(file=filename, frame=index, pts=frame.pts,
                         seconds=frame.time, label=shots[target]))
        if len(rows) == len(shots):
            break
    assert len(rows) == len(shots)
    record = dict(source=video.name, sha256=hashlib.sha256(video.read_bytes()).hexdigest(),
                  time_base=str(container.streams.video[0].time_base), frames=rows)
    (out / 'index.json').write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding='utf8')
    print([(s['frame'], s['seconds']) for s in rows])
