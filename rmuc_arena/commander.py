"""One-shot RMUC 2027 commander requests, separate from policy and pilot input."""
import copy
import math
import re
import threading


def sentry_options(season, modes=None, confirmation=None):
    """Resolve both teams once so that preview, live game and replay agree."""
    teams = ("red", "blue")
    for values in (modes, confirmation):
        if values is not None and (not isinstance(values, dict) or not set(values) <= set(teams)):
            raise ValueError("哨兵设置须按红蓝队指定")
    if season != "2027":
        if modes or confirmation:
            raise ValueError("哨兵指挥仅适用于 2027 赛季")
        return {}
    if any(v not in ("automatic", "semi_automatic") for v in (modes or {}).values()):
        raise ValueError("哨兵控制方式无效")
    if any(type(v) is not bool for v in (confirmation or {}).values()):
        raise ValueError("哨兵手动确认设置无效")
    return {"sentry_modes": {t: (modes or {}).get(t, "automatic") for t in teams},
            "sentry_manual_confirmation": {t: (confirmation or {}).get(t, False) for t in teams}}


def validate_commander_action(action):
    """Constrain the envelope here. The engine decides price and eligibility at execution."""
    if not isinstance(action, dict):
        raise ValueError("指挥操作格式无效")
    fields = set(action)
    tasks = ("attack", "scout", "intercept", "dock")
    if fields == {"drone_mode"}:
        valid = action["drone_mode"] in tasks
    elif fields == {"drone_order"}:
        order = action["drone_order"]
        valid = (isinstance(order, dict) and set(order) == {"index", "mode"}
                 and type(order["index"]) is int and 1 <= order["index"] <= 4
                 and order["mode"] in tasks)
    elif fields in ({"dart_open"}, {"dart_switch"}):
        valid = next(iter(action.values())) in ("outpost", "fixed", "random_fixed", "random_moving", "terminal_moving")
    elif fields == {"dart_fire"}:
        valid = action["dart_fire"] is True
    elif fields in ({"revive"}, {"confirm_revive"}, {"remote_heal"}):
        valid = next(iter(action.values())) is True
    elif fields == {"radar_wave"}:
        code = action["radar_wave"]
        valid = isinstance(code, str) and re.fullmatch(r"[0-9A-Za-z]{6}", code)
    elif fields == {"marker"}:
        point = action["marker"]
        valid = (isinstance(point, list) and len(point) == 2 and
                 all(type(v) in (int, float) and -2**31 <= v < 2**31 and math.isfinite(v) for v in point))
    elif fields == {"buy_ammo"}:
        order = action["buy_ammo"]
        valid = (isinstance(order, dict) and set(order) == {"amount", "remote"}
                 and type(order["amount"]) is int and 0 < order["amount"] < 2**32
                 and type(order["remote"]) is bool)
    elif fields in ({"posture"}, {"posture", "posture_enhanced"}):
        valid = (action["posture"] in ("attack", "defense", "move")
                 and type(action.get("posture_enhanced", False)) is bool)
    else:
        valid = False
    if not valid:
        raise ValueError("每次仅允许一项有效的指挥操作")
    return action


class CommanderOrders:
    """Each request id has one payload and at most one receipt for this match."""
    def __init__(self, robots):
        self.hangars = {(r["team"], r["slot"]) for r in robots if r["role"] == "aerial"}
        self.airframes = {(r["team"], r["slot"]): {d["index"] for d in r.get("drones", [])}
                          for r in robots if r["role"] == "aerial"}
        self.sentries = {(r["team"], r["slot"]) for r in robots if r["role"] == "sentry"}
        self.lock = threading.Lock()
        self.pending = {}
        self.requests = {}
        self.receipts = {}
        # Updated only by the simulation thread, after referee settlement.
        self.destinations = {}

    def submit(self, team, slot, request_id, action, *, active):
        validate_commander_action(action)
        if "drone_mode" in action or "drone_order" in action:
            if type(slot) is not int or (team, slot) not in self.hangars:
                raise ValueError("该编号未部署无人机库")
            if "drone_order" in action and action["drone_order"]["index"] not in self.airframes[team, slot]:
                raise ValueError("该机位未部署无人机")
        elif next(iter(action)) in ("dart_open", "dart_switch", "dart_fire"):
            if type(slot) is not int or slot != 8 or team not in ("red", "blue"):
                raise ValueError("飞镖系统编号为 8")
        elif "radar_wave" in action:
            if type(slot) is not int or slot != 9 or team not in ("red", "blue"):
                raise ValueError("雷达系统编号为 9")
        elif type(slot) is not int or (team, slot) not in self.sentries:
            raise ValueError("该编号未部署哨兵")
        if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", request_id):
            raise ValueError("指挥请求编号无效")
        order = {"team":team, "slot":slot, "request_id":request_id,
                 "action":copy.deepcopy(action)}
        with self.lock:
            if request_id in self.requests:
                if self.requests[request_id] != order:
                    raise ValueError("该请求编号已用于另一条指令")
            elif not active:
                raise ValueError("比赛进行中才可下达指挥指令")
            elif (team, slot) in self.pending:
                raise ValueError("上一条指挥指令尚未结算")
            else:
                self.requests[request_id] = order
                self.pending[team, slot] = order
            receipt = self.receipts.get(request_id)
            if not active and receipt is None:
                raise ValueError("比赛未在进行，指令尚未结算")
            return {"ok":True, "queued":receipt is None, "request_id":request_id,
                    "result":dict(receipt) if receipt else None}

    def for_tick(self):
        # Single simulation writer. Retain the slot until the receipt is published.
        with self.lock:
            return [self.pending[key] for key in sorted(self.pending)]

    def settle(self, events):
        with self.lock:
            for event in events:
                if event["type"] in ("commander_applied", "commander_refused"):
                    key = event["request_id"]
                    order = self.requests[key]
                    self.receipts[key] = dict(event)
                    if event["type"] == "commander_applied" and "marker" in order["action"]:
                        self.destinations[event["robot"]] = order["action"]["marker"]
                    self.pending.pop((order["team"], order["slot"]))
