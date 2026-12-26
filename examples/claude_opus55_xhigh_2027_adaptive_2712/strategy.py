"""Dual-arm 2712. Transport energy units, operate the core and fit the 42 mm module."""
import math
import sdk
if sdk.__package__:
    from rmuc_arena.terrain_routes import drive as terrain_drive
else:
    from terrain_routes import drive as terrain_drive

from sdk import (DESIGNS, action, aim_at, aim_pitch, assembly_work_point, ballistic_reachable, can_fire,
                 instant_revive_cost, intercept, navigate, rescue_point, resource_pickup_point,
                 terrain_height, tipped_teammates, workbench_point, zone_center)

TACTIC = "balanced"

# A chassis spins at a fraction of its turret's slew rate: the gun has to keep pointing at the
# target while the hull turns, and a spin faster than the turret can follow would trade every
# shot for the armour rotation it buys.
SPIN_TURRET_FRACTION = .55
# 小陀螺 holds for this long after the last hit, and while an enemy is this close even without
# new damage, so incoming fire keeps landing on a different plate.
SPIN_HOLD_S = 1.6
SPIN_RANGE_M = 8.0
# One burst of spinning, then a pause to move in: under sustained fire a robot is hit again inside
# the hold window every time, so an unbounded spin would keep the hull turning for the whole match.
SPIN_BURST_S = 0.5
SPIN_REST_S = 2.0
# Enemy inside this radius gets a retreat first and a shot second (per role).
EVADE_RANGE = {'heavy': 3.2, 'infantry': 2.6, 'sentry': 2.2}
# A retreat keeps a share of the current route: backing straight off lets a chaser pin the robot
# in place, and the robot that never reaches its own plinth loses the whole economy of a match.
EVADE_KEEP = .5
# One dodge burst lasts this long, then the robot holds its line for `EVADE_REST_S`: a chaser
# cannot freeze the task by staying close, and the gun keeps working either way.
EVADE_HOLD_S = 2.5
EVADE_REST_S = 1.5
# Chassis types that can translate while the hull turns; a legged chassis drives along its own
# heading, so it only spins while standing.
STRAFE_CHASSIS = ('mecanum', 'omni', 'swerve')
# Supercap reserve kept for the next climb: the store is 1800 J and a climb burns ~170 J/s.
SUPERCAP_RESERVE_J = 250.0
CLIMB_DELTA_M = .06
# A robot under this many rounds looks for a local exchange point to drive to.
AMMO_RUN_BELOW = 3
# …but only if the shop is this close; past it, remote delivery is cheaper than the detour.
AMMO_RUN_RANGE = 12.0


def wrap(angle):
    return (angle + math.pi) % math.tau - math.pi


def distance(robot, point):
    return math.hypot(robot['x'] - point[0], robot['y'] - point[1])


def other(team):
    return 'blue' if team == 'red' else 'red'


def unstick(robot, move, memory, now):
    """Action fields for `move`; a robot that pushes on without moving or turning for 1.5 s
    backs off at an angle for 0.7 s, keeping its heading (a chassis cannot turn on bumps)."""
    m = memory.setdefault(str(robot['slot']), {'trail': [], 'tries': 0})
    if now < m.get('until', -1):
        return {'move': m['escape'], 'heading': m['heading']}
    trail = m['trail']
    if math.hypot(*move) < .01:
        trail.clear()
        return {'move': move}
    trail.append([now, robot['x'], robot['y'], robot['heading']])
    while now - trail[0][0] > 1.5:
        trail.pop(0)
    turned = abs(wrap(robot['heading'] - trail[0][3]))
    if now - trail[0][0] < 1.4 or distance(robot, trail[0][1:3]) > .1 or turned > .15:
        return {'move': move}
    m['tries'] += 1
    angle = math.atan2(move[1], move[0]) + math.pi + (.9 if (robot['slot'] + m['tries']) % 2 else -.9)
    m.update(escape=[.7 * math.cos(angle), .7 * math.sin(angle)], until=now + .7, heading=robot['heading'])
    trail.clear()
    return {'move': m['escape'], 'heading': m['heading']}


def design(robot):
    """The hardware record the engine plays: turret slew, chassis type, supercap."""
    return DESIGNS.get(str(robot.get('model_slot') or robot['slot']), {})


def turret_rate(robot):
    return float(design(robot).get('turret_yaw_rate_rad_s') or 5.0)


def can_strafe(robot):
    return design(robot).get('chassis_type') in STRAFE_CHASSIS


def supercap(robot):
    return robot.get('supercap_energy_j', 0.0)


def climb_ahead(robot, move, arena, lookahead=.55):
    """Metres the ground rises over the next `lookahead` along `move`."""
    pace = math.hypot(*move)
    if pace < .05:
        return 0.0
    x = robot['x'] + move[0] / pace * lookahead
    y = robot['y'] + move[1] / pace * lookahead
    return terrain_height(arena, x, y) - terrain_height(arena, robot['x'], robot['y'])


def give_way(robot, move, obs):
    """Step around a teammate standing in the way instead of pushing into it.

    Two robots driving into each other used to lock both on the same line: neither could pass
    and the pair spun on the spot. The lower slot keeps the route and the other one sidesteps,
    which is deterministic, so the two never mirror each other's dodge.
    """
    pace = math.hypot(*move)
    if pace < .2:
        return move
    ux, uy = move[0] / pace, move[1] / pace
    for mate in obs['robots']:
        if mate['id'] == robot['id'] or not mate['alive']:
            continue
        rx, ry = mate['x'] - robot['x'], mate['y'] - robot['y']
        gap = math.hypot(rx, ry)
        if gap > 1.6 or gap < 1e-6 or (rx * ux + ry * uy) / gap < .45:
            continue
        if robot['slot'] < mate['slot']:
            continue
        side = 1.0 if (rx * uy - ry * ux) > 0 else -1.0
        return (ux * .5 - uy * side * .86, uy * .5 + ux * side * .86)
    return move


def drive(robot, goal, obs, memory, tolerance=.35):
    """Navigate to `goal`. The chassis draws on its supercap (`power`) on a climb and while it
    is slow under a move order: the 2027 heavy robot has only 50 W for slopes and steps."""
    if goal is None or distance(robot, goal) <= tolerance:
        return {'move': (0, 0)}
    # Keep the base exit on its dedicated approach. Cutting the corner at
    # spawn closes the lane for the jumper and delays both stair users.
    if (obs['time'] >= 4 and robot.get('step_climb_m', 0) >= .2
            and obs['arena']['field_geometry'].get('player_terrain')):
        nav = memory.setdefault('carrier_route', {})
        # Hand the last metre to the rack / core / quick-change alignment.
        if 'cross' in nav or distance(robot, goal) > 1.2:
            fields = terrain_drive(robot, goal, obs['arena'], nav, obs['time'], obs['robots'])
            if 'cross' in nav:
                fields['_busy'] = True
            return fields
        nav.clear()
    fields = unstick(robot, navigate(robot, goal, obs['arena']), memory, obs['time'])
    fields['move'] = give_way(robot, fields['move'], obs)
    # Spend the supercap *before* the chassis stalls: waiting for the stall meant the heavy
    # robot burned its approach against the resource-island slope and then lost the momentum it
    # needed to crest it. The cap is 1800 J and the boost is ~170 W, so a reserve is kept for
    # the next climb instead of emptying it on the flat.
    climbing = climb_ahead(robot, fields['move'], obs['arena']) > CLIMB_DELTA_M
    stalled = math.hypot(robot['vx'], robot['vy']) < .3 and math.hypot(*fields['move']) > .2
    if (climbing or stalled) and supercap(robot) > SUPERCAP_RESERVE_J:
        fields['power'] = 200
    return fields


class Context:
    """Per-decision facts every role reads."""

    def __init__(self, obs, state):
        self.obs, self.state = obs, state
        self.team = obs['team']
        self.enemy = other(self.team)
        self.arena = obs['arena']
        self.time = obs['time']
        self.economy = obs['teams'][self.team]
        self.coins = self.economy['resources']
        self.positions = obs.get('positions', {})
        self.memory = state.setdefault('stuck', {})

    def zone(self, team, kind):
        return zone_center(self.arena, f'{team}_{kind}')

    def controls(self, name, team=None, full=False):
        p = self.positions.get(name)
        return bool(p) and p['controller'] == (team or self.team) and (not full or p['control'] == 'full')

    def enemy_base_vulnerable(self):
        """A base takes no damage while its owner fully controls its own outpost position."""
        return not self.controls(f'{self.enemy}_outpost', self.enemy, full=True) and self.obs['bases'][self.enemy]['hp'] > 0

    def hostile_outpost(self):
        """The outpost to attack: the enemy's, or ours if the enemy rebuilt it as theirs.
        `site` names the outpost by the side it stands on."""
        for site in (self.enemy, self.team):
            o = self.obs['outposts'][site]
            if o['hp'] > 0 and o.get('owner', site) != self.team:
                return dict(o, kind='outpost', site=site)
        return None


def structure_target(robot, ctx):
    outpost = ctx.hostile_outpost()
    if outpost and ballistic_reachable(robot, outpost):
        return outpost
    if ctx.enemy_base_vulnerable():
        base = dict(ctx.obs['bases'][ctx.enemy], kind='base')
        if ballistic_reachable(robot, base):
            return base
    return None


def enemy_target(robot, ctx, reach):
    """Nearest visible, damageable enemy robot within `reach` metres and ballistic range."""
    best = None
    for e in ctx.obs['enemies']:
        if not e['alive'] or not e.get('targetable', True) or e.get('invulnerable'):
            continue
        d = distance(robot, (e['x'], e['y']))
        if d <= reach and (best is None or (d, e['hp']) < best[0]) and ballistic_reachable(robot, e):
            best = ((d, e['hp']), e)
    return intercept(robot, best[1]) if best else None


def weapon(robot, ctx, reach=12.):
    target = enemy_target(robot, ctx, reach) or structure_target(robot, ctx)
    if target is None:
        return {}
    aim = aim_at(robot, target)
    pitch = aim_pitch(robot, target)
    fire = can_fire(robot) and abs(wrap(aim-robot['aim'])) < .08 and abs(pitch-robot['pitch']) < .075
    return {'aim': aim, 'pitch': pitch, 'fire': fire}


def nearest_foe(robot, ctx):
    """Closest visible ground enemy as (distance, enemy); aerial bodies are not a threat."""
    best = None
    for e in ctx.obs['enemies']:
        if not e['alive'] or not e.get('targetable', True) or e.get('invulnerable'):
            continue
        d = distance(robot, (e['x'], e['y']))
        if best is None or d < best[0]:
            best = (d, e)
    return best


def evade(robot, ctx, fields, foe, reach=None):
    """贴近就脱离再输出: back out of an enemy's reach, then keep shooting from there.

    A rowing chassis can only drive along its heading, so it turns away and accepts the turret
    swing; a strafing one keeps the gun on the target and slides sideways out of reach. The
    retreat is a burst, not a state: after `EVADE_HOLD_S` the robot takes its route back for
    `EVADE_REST_S`, which is what stops an enemy that merely stands nearby from pinning it.
    """
    reach = EVADE_RANGE.get(robot['role'], 2.6) if reach is None else reach
    memory = ctx.memory.setdefault('evade-' + str(robot['slot']), {})
    if foe is None or foe[0] > reach:
        memory['since'] = None
        return fields
    if ctx.time < memory.get('rest_until', -1):
        return fields
    since = memory.get('since')
    if since is None or ctx.time < since:
        since = memory['since'] = ctx.time
    if ctx.time - since >= EVADE_HOLD_S:
        memory['since'], memory['rest_until'] = None, ctx.time + EVADE_REST_S
        return fields
    ax, ay = robot['x'] - foe[1]['x'], robot['y'] - foe[1]['y']
    gap = math.hypot(ax, ay) or 1.0
    away = (ax / gap, ay / gap)
    task = fields.get('move') or (0, 0)
    pace = math.hypot(*task)
    if pace > .05:
        away = (away[0] + task[0] / pace * EVADE_KEEP, away[1] + task[1] / pace * EVADE_KEEP)
        length = math.hypot(*away) or 1.0
        away = (away[0] / length, away[1] / length)
    fields.pop('heading', None)
    if can_strafe(robot):
        fields['move'] = away          # the hull keeps its bearing, the turret keeps the target
    else:
        fields['move'] = (away[0] * .7, away[1] * .7)
        fields['heading'] = math.atan2(away[1], away[0])
    if supercap(robot) > SUPERCAP_RESERVE_J:
        fields['power'] = 200          # leaving is worth the capacitor
    return fields


def spin(robot, ctx, fields, foe, busy=False):
    """小陀螺: turn the hull under fire so successive hits land on different armour plates.

    A hit makes the robot stop and spin: that is the whole point of the move, and a chassis
    that keeps driving cannot turn its hull. Merely having an enemy inside `SPIN_RANGE_M` is
    not enough to stop it, so a robot on a task only spins when it is already standing.

    Being hit is enough on its own. The old form bailed out when no enemy was *visible*, which is
    exactly the case a robot is shot from — behind cover, from the flank, or by a sentry across
    the field — so the robots that most needed the move stood still and took it.

    It runs in bursts, not as a state. A robot under sustained fire is hit again within the hold
    window every time, so a plain "spin while recently hit" kept the hull turning for the rest of
    the match: the heavy never reached its plinth and the infantry never reached a shop. Bursts
    give it one second of armour rotation and then a pause to move in.

    `busy` suppresses the mere-pressure trigger for a robot in the middle of a task the rules read
    from its pose (a grab, a core insertion): those phases are stationary by definition.
    """
    if robot.get('weak') or busy:
        # A robot in the middle of a task the rules read from its pose (a grab, a core insertion)
        # does not spin at all: the order is refused unless the chassis holds its dock heading and
        # angular rate, so a spin there would keep it refused for the rest of the match.
        return fields
    now = ctx.time
    strafes = can_strafe(robot)
    damaged = now - robot.get('last_damage_time', -99) <= SPIN_HOLD_S
    # Pressure alone only counts for a chassis that can spin *while* translating, and only while it
    # is standing: a robot driving to its plinth or to a shop is not going to give up the trip for
    # a hull rotation it does not need, while one holding a card has nothing better to do.
    standing = math.hypot(*fields.get('move', (0, 0))) < .2
    pressed = strafes and standing and foe is not None and foe[0] <= SPIN_RANGE_M
    if not (damaged or pressed):
        return fields
    memory = ctx.memory.setdefault('spin-' + str(robot['slot']), {})
    if damaged and now >= memory.get('until', -1) and now >= memory.get('rest_until', -1):
        memory['until'] = now + SPIN_BURST_S
        memory['rest_until'] = memory['until'] + SPIN_REST_S
    burst = now < memory.get('until', -1)
    if not (burst or pressed):
        return fields
    if burst and not strafes:
        fields['move'] = (0, 0)
        fields['brake'] = True
    fields.pop('heading', None)
    fields['yaw_rate'] = round(turret_rate(robot) * SPIN_TURRET_FRACTION, 2)
    return fields


def shops(ctx):
    """Every place the rulebook takes a local exchange, as (name, point, contact radius).

    Rulebook p.74 lists four: the own base, the own supply zone, the own high point and **any
    outpost position the team fully controls**. The policy only knew the first three, so a robot
    that ran dry on the enemy half drove all the way home past a shop it was standing on.
    """
    points = [(kind, ctx.zone(ctx.team, kind), 1.6 if kind == 'base' else 1.0)
              for kind in ('base', 'supply', 'high_point')]
    for site in (ctx.team, ctx.enemy):
        if ctx.controls(f'{site}_outpost', full=True):
            points.append((f'{site}_outpost', ctx.zone(site, 'outpost'), 1.0))
    return points


def can_buy_here(robot, ctx):
    """True when the robot stands inside one of the local exchange points."""
    return any(distance(robot, point) <= reach for _, point, reach in shops(ctx))


def nearest_shop(robot, ctx):
    """The closest local exchange point to drive to for ammunition, or None without one."""
    best = None
    for name, point, _ in shops(ctx):
        gap = distance(robot, point)
        if best is None or gap < best[0]:
            best = (gap, name, point)
    return None if best is None else best[2]


def disengaged(robot, now):
    return now - max(robot.get('last_shot_time', -99), robot.get('last_damage_time', -99)) >= 6.2


def remaining_rounds(ctx):
    return sdk.RULES_2027["economy"]["ammo"]["42mm"]["team_purchase_cap"] - ctx.economy["purchased_42"]


def ammo_fields(robot, ctx, low, reserve):
    """Limit 42 mm orders to the team's remaining quota and available funds."""
    if robot['ammo'] >= low or ctx.time < 1.05 or robot.get('pending_ammo'):
        return {}
    price = sdk.RULES_2027["economy"]["ammo"]["42mm"]
    remaining = remaining_rounds(ctx)
    funds = ctx.coins - reserve
    if can_buy_here(robot, ctx):
        amount = min(20, remaining, int(funds//price['local_cost']))
        if amount > 0:
            return {'buy_ammo': {'amount': amount, 'remote': False}}
    elif remaining >= price['remote_batch'] and funds >= price['remote_cost'] and disengaged(robot, ctx.time):
        return {'buy_ammo': {'amount': price['remote_batch'], 'remote': True}}
    return {}


def revive_fields(robot, ctx, reserve=150):
    cost = instant_revive_cost(robot, ctx.time)
    return {'revive': ctx.time < 330 and ctx.coins >= cost + reserve}


# ---- Heavy robot ---------------------------------------------------------------------------

UNLOCK = {1: 0, 2: 60, 3: 120, 4: 180}


def inventory(robot):
    cargo = robot.get('dual_cargo')
    return robot['carried_units'] + (sum(v is not None for v in cargo['hands']) if cargo else 0)


def heavy(robot, ctx):
    count = inventory(robot)
    obs, team = ctx.obs, ctx.team
    memory = ctx.state.setdefault('heavy', {})
    done = ctx.economy.get('completed_difficulties', [])
    core = obs['assemblies'][team]
    stage = core['stage']
    # Level four needs two arms working simultaneously. Two cargo slots
    # on a single-arm chassis only allow batching levels one and two.
    dual_arm = robot['arm_count'] == 2
    active = stage in ('unloading', 'moving', 'inserting') and (core['difficulty'] != 4 or dual_arm)
    work, heading = core_dock(robot, ctx, done)
    if robot['weak']:
        return drive(robot, ctx.zone(team, 'supply'), obs, ctx.memory)
    launcher = robot.get('launcher', 'locked')
    if active:
        if core['difficulty'] == 4:
            memory['l4_tried'] = True
            if memory.get('leave_core'):
                return heavy_combat(robot, ctx)
        if stage == 'inserting':
            if core['difficulty'] == 4 and ctx.arena['field_geometry'].get('player_terrain'):
                return paired_assembly(robot, ctx, core, heading)
            if core['difficulty'] == 3 and ctx.arena['field_geometry'].get('player_terrain'):
                # Stay on the same measured card depth as for two pins.
                # Follow the grip sideways through Q without backing away
                # from the high point of the flip.
                frame = ctx.arena['assembly_frames'][ctx.team]
                grip = grip_xy(ctx, core)
                offset = sum((grip[i] - frame['origin'][i]) * frame['y_axis'][i] for i in range(2))
                work = paired_stop(ctx, offset)
                if core['operation'] in ('rotating', 'verifying', 'complete'):
                    # Once the pin swings sideways, align the chassis diagonal
                    # with the grip instead of pushing a wheel into the lip.
                    heading = wrap(math.atan2(grip[1]-robot['y'], grip[0]-robot['x']) + math.pi/4)
                    if distance(robot, grip) <= math.dist(work, grip) + core['requirements']['tip_tolerance_m']:
                        return assemble(robot, ctx, core, heading)
                margin = core['requirements']['tip_tolerance_m']
                if (core['blocked_reason'] == 'arm_out_of_reach' or core['operation'] == 'flipping') and distance(robot, work) > margin:
                    return approach_core(robot, ctx, work, heading)
                return assemble(robot, ctx, core, heading)
            correction = realign(robot, ctx, core, work, heading)
            if correction:
                return correction
        if distance(robot, work) > .10:
            return approach_core(robot, ctx, work, heading)
        if stage == 'unloading':
            return {'move': (0, 0), 'brake': True, 'heading': heading, '_busy': True}
        return assemble(robot, ctx, core, heading)
    ctx.state.pop('alignment', None)
    # 2027 has no engineer: the heavy robot's arm rights a tipped teammate close by. Each
    # attempt gets 15 s (a robot wedged where the arm cannot reach is left for a minute),
    # so a failed rescue never stalls the assemblies.
    attempts = memory.setdefault('rescue', {})
    for key, started in list(attempts.items()):
        if ctx.time - started > 75:
            del attempts[key]
    tipped = [t for t in tipped_teammates(obs) if t['role'] != 'aerial' and t['slot'] != robot['slot']
              and distance(robot, (t['x'], t['y'])) < 7 and ctx.time - attempts.get(t['id'], ctx.time) < 15]
    if tipped and launcher != 'installing' and not count:
        target = min(tipped, key=lambda t: distance(robot, (t['x'], t['y'])))
        attempts.setdefault(target['id'], ctx.time)
        far = distance(robot, (target['x'], target['y'])) > .8
        fields = drive(robot, rescue_point(robot, target), obs, ctx.memory, .1) if far else {'move': (0, 0), 'brake': True}
        fields['rescue'] = target['slot']
        return fields
    if launcher in ('unlocked', 'installing'):
        if 3 in done and not memory.get('clear_of_plinth') and ctx.arena['field_geometry'].get('player_terrain'):
            # Back away from the rim before letting navigation turn towards the bench.
            frame = ctx.arena['assembly_frames'][team]
            axis = frame['x_axis']
            centre = zone_center(ctx.arena, team + '_assembly')
            clearance = design(robot)['chassis_size_m'][0]/2
            if sum((robot[k] - centre[j])*axis[j] for j,k in enumerate(('x','y'))) < clearance:
                # Back straight off the lip before steering the four modules.
                # A diagonal command at rest can pin a wheel against the raised edge.
                reverse = (-math.cos(heading), -math.sin(heading))
                return {'move': reverse, 'heading': heading, '_busy': True}
            memory['clear_of_plinth'] = True
        bench = workbench_point(robot, ctx.arena)
        if distance(robot, bench) <= .25:
            fields = {'move': (0, 0), 'brake': True, 'install_launcher': True}
            # The workbench stands in the supply zone: buy 42 mm while the module goes on.
            fields.update(ammo_fields(robot, ctx, 8, 100))
            return fields
        return drive(robot, bench, obs, ctx.memory, .2)
    armed = launcher in ('fitted', 'installed')
    # Level 4 (50% team defense) once, with two units, while there is time to finish it.
    level_four = (dual_arm and armed and 4 not in done and TACTIC != 'assault'
                  and not memory.get('l4_tried') and ctx.time < 285)
    if level_four:
        # Both sockets must be free. Cover the deck instead of queuing
        # motionless on the assembly card while the other team has priority.
        other_core = obs['assemblies'][ctx.enemy]
        if other_core['stage'] in ('unloading', 'moving', 'inserting') or other_core['repeat_cooldown_s'] > 0:
            return heavy_combat(robot, ctx)
    if level_four and count < 2 and ctx.economy.get('energy_units_left', 0) > 0 \
            and distance(robot, resource_pickup_point(robot, ctx.arena)) < 3:
        return pick(robot, ctx)                      # the hub stands beside the workbench
    if level_four and count >= 2:
        return start_assembly(robot, ctx, 4, core, work, heading)
    if armed:
        return heavy_combat(robot, ctx)
    # Economy: levels 1-3 unlock the launcher, raise the infantry level cap and add income.
    wanted = next((d for d in (1, 2, 3) if d not in done), None)
    if wanted is None:
        return heavy_combat(robot, ctx)
    units_left = ctx.economy.get('energy_units_left', 0)
    load = 4 if wanted == 1 and robot.get('dual_cargo') else 2
    if count == 0 or (count < load and units_left > 0
                                      and distance(robot, resource_pickup_point(robot, ctx.arena)) < 1.0):
        if units_left <= 0 and count == 0:
            return heavy_combat(robot, ctx)
        return pick(robot, ctx)
    return start_assembly(robot, ctx, wanted, core, work, heading)


def pick(robot, ctx):
    """Take an energy unit at the own resource hub.

    A two-arm heavy parks square to the dispenser: its arms sit at ±0.21 m off the centreline,
    so a chassis that arrives at an angle leaves the second arm outside the unit's reach and
    the grab stalls until the engine times it out. The heading is squared up during the
    approach. The four-slot engine chooses a reachable free arm and locks it for the grab.

    The grab request must stay asserted for the whole sequence: releasing `pick_unit` reads as
    an abandoned grab and cancels it mid-way. Recovery therefore keys off the engine dropping
    the pickup itself (its own stall timeout), never off a frozen progress number.
    """
    # Leave room for the infantry spawning between the base and the carrier.
    # Move past the base corner before turning toward the dispenser.
    if ctx.time < 4 and ctx.arena['field_geometry'].get('player_terrain') and any(
            mate['role'] == 'infantry' and mate['slot'] == 4 and mate['alive']
            for mate in ctx.obs['robots']):
        exit_point = (4.65, 9.8) if ctx.team == 'red' else (23.35, 5.2)
        if distance(robot, exit_point) < .45:
            ctx.state['heavy']['clear_of_base'] = True
        if not ctx.state['heavy'].get('clear_of_base'):
            return drive(robot, exit_point, ctx.obs, ctx.memory)
    goal = resource_pickup_point(robot, ctx.arena)
    station = next(f for f in ctx.arena['field_geometry']['fixtures'] if f['kind'] == 'resource' and f['team'] == ctx.team)
    facing = math.atan2(station['pick_dir'][1], station['pick_dir'][0])
    arms = robot['arm_count']
    arm = robot['carried_units'] % 2 if arms >= 2 else 0
    selector = {} if robot.get('dual_cargo') else {'pickup_arm': arm}
    gap = distance(robot, goal)
    # A private memory slot: `unstick` owns the plain slot key and expects its own fields there.
    memory = ctx.memory.setdefault('grab-' + str(robot['slot']), {})
    state = robot.get('unit_pickup') or {}
    # A grab the engine cancelled (unreachable, wrong side, chassis drifted out of the zone)
    # needs a new pose: back off the dispenser lane once, then drive in again.
    if memory.get('grab_stage') and not state and inventory(robot) <= memory.get('grab_carry', 0) \
            and ctx.time >= memory.get('retry_until', -1):
        memory['retry_until'] = ctx.time + .8
    memory['grab_stage'] = state.get('stage')
    memory['grab_carry'] = inventory(robot)
    if ctx.time < memory.get('retry_until', -1):
        back = (goal[0] + station['pick_dir'][0] * -.4, goal[1] + station['pick_dir'][1] * -.4)
        fields = drive(robot, back, ctx.obs, ctx.memory, .1)
        fields['heading'] = facing
        return fields
    # Drift across the dispenser lane: the two arms stand ±0.21 m off the centreline, so a
    # chassis that parks a few centimetres to the side leaves the far arm short of the unit and
    # the grab can only time out. Request the grab from the lane, and keep closing until there.
    lateral = abs((robot['x'] - goal[0]) * math.sin(facing) - (robot['y'] - goal[1]) * math.cos(facing))
    on_lane = lateral <= .05
    if gap <= .12 and on_lane:
        return {'move': (0, 0), 'brake': True, 'pick_unit': True, **selector, 'heading': facing}
    fields = drive(robot, goal, ctx.obs, ctx.memory, .03)
    if fields.get('_busy'):
        return fields
    # Square up while still approaching: a chassis that only aligns once it has stopped needs a
    # second pass, and a two-arm heavy cannot reach across its own deck.
    fields['heading'] = facing
    fields.update(selector)
    fields['pick_unit'] = gap <= .3 and on_lane
    return fields


def core_dock(robot, ctx, done):
    frame = ctx.arena['assembly_frames'][ctx.team]
    x, y = zone_center(ctx.arena, ctx.team + '_assembly')
    if not ctx.arena['field_geometry'].get('player_terrain'):
        ox, oy = frame['origin']
        return assembly_work_point(robot, ctx.arena), math.atan2(oy - y, ox - x)
    # The measured plinth drops away before the old waypoint. Park across
    # the card with the right-hand mast towards the pin, leaving room for
    # the wrist to turn through insertion and lift on a tilted socket.
    fx, fy = frame['x_axis']
    # The 2712 tool has a square 0.54 m workspace. Approach on its diagonal
    # for a single pin, keeping room for the last 100 mm of insertion.
    shift = frame['initial_pose'][1]
    # Stay on the card centreline in depth. An extra 80 mm towards
    # the head places a blue front wheel inside the plinth lip.
    facing = math.atan2(-fy, -fx) + math.pi/4
    return paired_stop(ctx, shift), wrap(facing)


def paired_stop(ctx, offset):
    frame = ctx.arena['assembly_frames'][ctx.team]
    at = frame['origin']
    front = math.dist(at, zone_center(ctx.arena, ctx.team + '_assembly'))
    return tuple(at[j] + front*frame['x_axis'][j] + offset*frame['y_axis'][j] for j in range(2))


def paired_assembly(robot, ctx, core, heading):
    """Each mast works on its own diagonal. Turn the chassis between the two stops."""
    a, b = core['cores']
    # At the plinth, straight ahead runs out of travel before full insertion.
    # Leave the last insertion increment pending and split the lift. Stage
    # a long Q turn outside the acceptance band before changing sides.
    # For short turns hold the last flip instead, including a Q target of zero.
    # The paired clocks start on completion, so do not race into a new step.
    tolerance = core['requirements']['rotation_tolerance_deg']
    lead = abs(b['target_rotation']) - 2*tolerance
    if a['operation'] == 'inserting' and a['operation_progress'] < .95:
        side = 0
    elif b['operation'] == 'inserting' or (b['operation'] == 'lifting' and b['operation_progress'] < .5):
        side = 1
    elif a['operation'] in ('inserting', 'lifting'):
        side = 0
    elif b['operation'] == 'lifting' or (b['operation'] == 'flipping' and (lead > 0 or b['operation_progress'] < .9)):
        side = 1
    elif b['operation'] == 'rotating' and abs(b['rotation']) < lead:
        side = 1
    else:
        side = int(a['confirmed'])
    c = core['cores'][side]
    offset = core['current_pose'][1] - core.get('core_spacing_m', .35)*side
    if c['operation'] not in ('inserting', 'lifting') and abs(c['target_rotation']) > 2*tolerance:
        # Centre the usable diagonal on the lateral arc of Q (figure 5-7).
        lever = .169 - .100 + .075 - .015
        offset += .5 * lever * math.sin(math.radians(c['target_rotation']))
    work = paired_stop(ctx, offset)
    heading = wrap(heading - side*math.pi/2)
    fields = {'move': (0, 0), 'brake': True, 'heading': heading, '_busy': True, 'assembly_core': side}
    if distance(robot, work) > .018:
        fields.update(approach_core(robot, ctx, work, heading))
        fields['brake'] = False
    if c['operation'] == 'inserting':
        fields['assembly_insert'] = True
    elif c['operation'] == 'lifting':
        fields['assembly_lift'] = True
    elif c['operation'] == 'flipping':
        fields['assembly_flip'] = True
    elif c['operation'] == 'rotating':
        target = c['target_rotation']
        if side and not a['confirmed']:
            target = math.copysign(lead, target)
        fields['assembly_rotate2' if side else 'assembly_rotate'] = target
    elif c['operation'] == 'complete' and ctx.time >= core['retry_at']:
        fields['assembly_confirm'] = True
    return fields


def approach_core(robot, ctx, work, heading):
    gap = distance(robot, work)
    if gap < .4:
        # On the flat card, finish in chassis-independent world coordinates.
        # The route planner's edge detour and escape timer fight this short strafe.
        scale = min(.6 / gap, 4.) / robot['speed_reference_mps']
        return {'move': ((work[0]-robot['x'])*scale, (work[1]-robot['y'])*scale),
                'heading': heading, '_busy': True}
    fields = drive(robot, work, ctx.obs, ctx.memory, .1)
    move = fields['move']
    pace = math.hypot(*move)
    if gap < 1 and 0 < pace < .25:
        fields['move'] = (move[0] / pace * .25, move[1] / pace * .25)
    if gap < 1.2:
        fields['_busy'] = True
    return fields


def realign(robot, ctx, core, work, heading):
    """Re-seat a stalled grip. Keep a live core on the card and preserve its progress."""
    track = ctx.state.setdefault('alignment', {})
    progress = [core['difficulty'], core['attempt'], core['operation'], round(core['progress'], 3),
                round(core['operation_progress'], 2),
                round(core['rotation'], 1), round(core['confirm_progress_s'], 2)]
    if progress != track.get('progress'):
        track.update(progress=progress, since=ctx.time, tries=0)
    if ctx.time-track['since'] >= 5.:
        if core['difficulty'] == 4 and track['tries'] >= 2 and core['blocked_reason'] == 'arm_out_of_reach':
            # The optional upgrade still has no grip after two approaches.
            # Leave the card and let the referee recover the units.
            ctx.state['heavy']['leave_core'] = True
            return heavy_combat(robot, ctx)
        track['tries'] += 1
        track.update(since=ctx.time, back_until=ctx.time+.55, centering=True)
    if ctx.time < track.get('back_until', -1):
        fx, fy = ctx.arena['assembly_frames'][ctx.team]['x_axis']
        retreat = (work[0]+.16*fx, work[1]+.16*fy)
        if distance(robot, retreat) > .025:
            return approach_core(robot, ctx, retreat, heading)
        return {'brake': True, 'heading': heading, '_busy': True}
    if track.get('centering'):
        if distance(robot, work) > .10:
            return approach_core(robot, ctx, work, heading)
        track.update(centering=False, since=ctx.time)


def start_assembly(robot, ctx, level, core, work, heading):
    if distance(robot, work) > .10:
        return approach_core(robot, ctx, work, heading)
    fields = {'move': (0, 0), 'brake': True, 'heading': heading, '_busy': True}
    if ctx.time + 1e-6 >= UNLOCK[level] and core['repeat_cooldown_s'] <= 0:
        fields['assembly'] = level
    return fields


def grip_xy(ctx, core):
    """Track the unit around the two core pivots, within the 2712 boom travel."""
    frame = ctx.arena['assembly_frames'][ctx.team]
    fx, fy = frame['x_axis']
    sx, sy = frame['y_axis']
    ox, oy = frame['origin']
    x, y, _, theta, phi, alpha = core['current_pose']
    azimuth = math.atan2(fy, fx) + math.radians(theta)
    ca, sa = math.cos(azimuth), math.sin(azimuth)

    def sincos(degrees):
        angle = math.radians(degrees)
        return math.sin(angle), math.cos(angle)

    sf, cf = sincos(phi)
    sr, cr = sincos(alpha)
    sp, cp = sincos(core.get('flipped', 0.))
    sq, cq = sincos(core['rotation'])

    def rotate(out, up, side):
        vertical = cr * up - sr * side
        lateral = sr * up + cr * side
        horizontal = sf * out - cf * vertical
        return (ca * horizontal - sa * lateral, sa * horizontal + ca * lateral, cf * out + sf * vertical)

    # Figure 5-7, same pin, pivot and unit centre as core_goal_2027.
    pin_x, pin_y, pivot_y, grip = .169, -.208, .015, .075
    tx, ty = pin_x - core['inserted'] + grip, pin_y + core.get('lifted', 0.)
    lever = sp * tx + cp * ty - pivot_y
    dx, dy, _ = rotate(cp * tx - sp * ty - pin_x, pivot_y + cq * lever - pin_y, sq * lever)
    return ox + x * fx + y * sx + dx, oy + x * fy + y * sy + dy


def assemble(robot, ctx, core, heading):
    fields = {'move': (0, 0), 'brake': True, 'heading': heading, 'assembly_insert': True, 'assembly_lift': True,
              'assembly_flip': True, '_busy': True}
    cores = core.get('cores') or [{'core': 0, 'operation': core.get('operation'), 'target_rotation': core.get('target_rotation', 0)}]
    if core['stage'] == 'inserting' and ctx.time >= core['retry_at'] and all(
            c['operation'] == 'complete' or (core['difficulty'] <= 2 and c['operation'] == 'verifying')
            for c in cores):
        fields['assembly_confirm'] = True
    if core['difficulty'] == 4 and robot['arm_count'] == 2 and len(cores) == 2:
        fields['assembly_core'] = 2
        fields['assembly_rotate'] = cores[0]['target_rotation']
        fields['assembly_rotate2'] = cores[1]['target_rotation']
        return fields
    fields['assembly_rotate'] = cores[0].get('target_rotation', core.get('target_rotation', 0))
    return fields


def heavy_post(robot, ctx):
    """Cover the threatened flank or advance the gun when the base opens."""
    if not ctx.controls(f'{ctx.team}_outpost') or TACTIC == 'guard':
        task, points = 'defend', ((12., 9.6), (10.8, 6.3))
    elif ctx.enemy_base_vulnerable():
        task, points = 'siege', ((16., 5.2), (17.1, 8.8), (15.4, 10.))
    else:
        task, points = 'cover', ((14.9, 5.), (12.3, 4.8), (15.4, 10.))
    memory = ctx.state.setdefault('battery', {})
    if memory.get('task') != task:
        memory.update(task=task, index=0, arrived=None, started=ctx.time)
    x, y = points[memory['index']]
    goal = (x, y) if ctx.team == 'red' else (28-x, 15-y)
    if distance(robot, goal) < .8 and memory['arrived'] is None:
        memory['arrived'] = ctx.time
    if (memory['arrived'] is not None and ctx.time-memory['arrived'] > 7) or ctx.time-memory['started'] > 24:
        memory.update(index=(memory['index']+1) % len(points), arrived=None, started=ctx.time)
    return goal


def heavy_combat(robot, ctx):
    obs = ctx.obs
    fields = {}
    fields.update(ammo_fields(robot, ctx, AMMO_RUN_BELOW, 60))
    if remaining_rounds(ctx) > 0 and robot['ammo'] == 0 and not robot.get('pending_ammo') and not fields:
        # Out of 42 mm and coins: hold at the nearest local exchange point, where the heavy robot
        # is invulnerable. That used to mean driving home past a captured outpost shop.
        return drive(robot, nearest_shop(robot, ctx) or ctx.zone(ctx.team, 'supply'), obs, ctx.memory)
    if robot['hp'] < robot['max_hp'] * .3:
        fields.update(drive(robot, ctx.zone(ctx.team, 'supply'), obs, ctx.memory))
        return fields
    shop = resupply_goal(robot, ctx) if not robot.get('pending_ammo') else None
    if shop is not None:
        fields.update(drive(robot, shop, obs, ctx.memory, .3))
        fields.update(weapon(robot, ctx, reach=12.0))
        return fields
    fields.update(drive(robot, heavy_post(robot, ctx), obs, ctx.memory, .5))
    foe = nearest_foe(robot, ctx)
    fields.update(weapon(robot, ctx, reach=12.0))
    if not fields.get('_busy'):
        evade(robot, ctx, fields, foe)
    return fields


def resupply_goal(robot, ctx):
    """Where to drive when the robot cannot buy ammunition from where it stands.

    The rulebook's local exchange also works on an outpost position the team fully controls, so a
    robot that runs dry on the far half can turn to the nearest shop instead of driving home past
    one it is already standing on.
    """
    if remaining_rounds(ctx) <= 0 or robot['ammo'] >= AMMO_RUN_BELOW or can_buy_here(robot, ctx):
        return None
    shop = nearest_shop(robot, ctx)
    if shop is None:
        return None
    return shop if distance(robot, shop) <= AMMO_RUN_RANGE else None


def decide(robot, ctx):
    if not robot['alive']:
        ctx.memory.pop('carrier_route', None)
        ctx.state.pop('alignment', None)
        return revive_fields(robot, ctx, 100)
    fields = heavy(robot, ctx)
    busy = (fields.pop('_busy', False) or fields.get('pick_unit') or fields.get('assembly')
            or fields.get('install_launcher') or fields.get('assembly_confirm') or robot.get('unit_pickup'))
    return spin(robot, ctx, fields, nearest_foe(robot, ctx), busy)


def act(obs, state):
    state = state or {}
    ctx = Context(obs, state)
    commands = {str(r['slot']): action(**decide(r, ctx)) for r in obs['robots']
                if str(r['slot']) in obs['controlled_ids']}
    return commands, state
