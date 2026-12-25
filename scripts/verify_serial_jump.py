"""One isolated 20 Hz 305 exercise, without a browser or live driver."""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from rmuc_arena.engine import Match,DT
from rmuc_arena.driving import roster_rules
from rmuc_arena.models import lineup_deployments
team=lineup_deployments(roster_rules()['2027']['default_lineup'],'2027')
opts=dict(map_name='rmuc2027',lineups={'red':team,'blue':team})
m=Match(**opts)
d=m.snapshot()['robot_models']['305']
def robot(): return next(v for v in m.robots if v['id']=='red-4')

def check_stance():
    r=robot()
    assert r['model_slot']==305 and r['grounded'] and r['upright']>.99
    assert all(abs(length-.14)<.001 for length in r['legs']), r['legs']

def run(motion,strength,cycle):
    m.reset(**opts)
    m.step({'player_drive':True,'jump_pilot':'red-4','player_field':True,'player_armor':'red'})
    for _ in range(15):
        m.step({})
    check_stance()
    for _ in range(motion):
        m.step({'red':{'4':{'move':[1,0],'heading':0,'power':robot()['power_limit']}}})
    start=robot()
    assert start['model_slot']==305
    take=landing=None
    trace=[start]
    jumps=0
    for i in range(1,34):
        action={'move':[int(bool(motion)),0],'aim':0,'pitch':0,'fire':False}
        if motion:
            action.update(heading=0,power=robot()['power_limit'])
        action['leg_height']=d['leg_nominal_m']
        if i == 1:
            action['jump']=strength
        frame=m.step({'red':{'4':action}})
        jumps+=sum(e['type']=='jump' and e['robot']=='red-4' for e in frame['events'])
        r=robot()
        trace.append(r)
        if not r['grounded'] and take is None:take=i
        if take and r['grounded'] and landing is None:landing=i
    assert jumps==1 and take and landing and (landing-take)*DT<=.8
    stable=next(t for t in range(landing,len(trace)) if all(
        abs(r['vz'])<.1 and r['upright']>.98 and r['grounded'] for r in trace[t:]))
    legs=[sum(r['legs'])/2 for r in trace]
    stroke=[max(legs[:take+1]),min(legs[take:landing]),legs[landing],min(legs[landing:stable+1])]
    assert stroke[0]>stroke[1]<stroke[2]>stroke[3]
    rise=max(r['z']-start['z'] for r in trace)
    print('moving',bool(motion),'strength',strength,'take/air/land/stable s',
          [round(t*DT,2) for t in (take,landing-take,landing,stable)],
          'rise m',round(rise,3),'dx m',round(trace[landing]['x']-start['x'],3),
          'push/tuck/touch/compress m',[round(x,3) for x in stroke])
    assert abs(stable*DT-cycle)<1e-6, (motion, strength, stable)
    if strength==.5: assert .37<rise<.45
    if not motion:
        check_stance()

try:
    for motion in (0,10):
        run(motion,.25,.55)
        run(motion,.5,.8)
finally:
    m.close()

