"""Local simulator only. No device protocol, transport or command IDs.

Battle.queue_referee(command) -> next tick's top-level "referee" array
(up to 16 commands, optional "reason" string of at most 128 characters).
Existing rulings: yellow/red/locator_offline/locator_online + robot,
yellow_both without target, forfeit/dart_offline/dart_red/radar_red/
radar_online/radar_offline + team. Use the live robot id, team red or blue.

RMUC 2027 local training interventions, separate from rulings and telemetry:
    {"kind":"coins","team":"red","set":800}
    {"kind":"coins","team":"blue","delta":-50}
    {"kind":"team_state","team":"red","values":{"level_cap":7}}
    {"kind":"robot_state","robot":"red-3","values":{"level":4,"max_hp":400,"hp":320}}

Coins: integer set or nonzero signed delta, resulting balance 0..65535.
Nonempty values, exact keys. Team: level_cap 1..10, energy_units_left 0..6,
fortress_ammo 0..fortress_capacity. Ground robot (except red card):
hp 0..max_hp (0 destroys, positive revives), max_hp 1..65535,
ammo, heat, max_heat, cooling_rate 0..65535, buffer_energy_j 0..60,
weak boolean, fpv_blocked_s, power_cutoff_s, invulnerable_s 0..420 seconds
remaining. Infantry only: level 1..team level_cap OR experience 0..cap
threshold. All numeric inputs are integers. 65535 is a local editing bound.

Commands execute in array order, before scheduled grants and tick settlement.
Forfeit must be last. An invalid batch produces only referee_error. Each edit
produces referee_adjustment with kind, team, optional robot, zero-based
command_index, reason, tick, before and after. The two objects contain the
requested and changed fields (coins use resources). These events belong to
the local frame and replay. They are outside the teams' referee telemetry.

Level sets threshold XP. Lowering the cap clamps infantry XP and levels.
Performance changes apply before explicit overrides. Overrides last until
the next real level or assembly performance change. Current heat, energy,
HP and timers continue to settle under normal rules. Permanent locks stay.
An explicit weak toggle lasts until released, death, respawn or match end.
Death resets heat, buffer, weakness and protection, so those edits require
a living robot or simultaneous positive HP. A forced revival uses normal
respawn protection and then the specified HP. No score, XP or fee is added.
Station stock excludes units aboard robots and in cores. Finish arm pickups
before changing stock. Trust the Rust frame for all live limits.
"""
from . import seasons
from .engine import SLOT_IDS

_TEAMS = ("red", "blue")
_RULES = seasons.config()["rulebook_2027"]
_THRESHOLDS = _RULES["experience"]["thresholds"]
_ROLES = {f"{team}-{slot}": role for team in _TEAMS for slot, role in seasons.roles("2027").items()}
_CARDS = ("yellow", "red")
_LOCATOR = ("locator_offline", "locator_online")
_TEAM_RULINGS = ("forfeit", "dart_offline", "dart_red", "radar_red", "radar_online", "radar_offline")
_LIMIT = 65535
_TEAM_LIMITS = {
    "level_cap": (1, len(_THRESHOLDS)),
    "energy_units_left": (0, _RULES["assembly"]["units_per_resource_station"]),
    "fortress_ammo": (0, 500),  # §5.6.4, reserve_ammo. Rust also checks current capacity.
}
_ROBOT_LIMITS = {
    "hp": (0, _LIMIT), "max_hp": (1, _LIMIT),
    "level": (1, len(_THRESHOLDS)), "experience": (0, _THRESHOLDS[-1]),
    "ammo": (0, _LIMIT), "heat": (0, _LIMIT), "max_heat": (0, _LIMIT),
    "cooling_rate": (0, _LIMIT),
    "buffer_energy_j": (0, _RULES["power"]["buffer_capacity_j"]),
    **{field: (0, _RULES["match"]["duration_s"])
       for field in ("fpv_blocked_s", "power_cutoff_s", "invulnerable_s")},
}


def _integer(number, low, high):
    return type(number) is int and low <= number <= high


def _validate_values(values, robot, role):
    if not isinstance(values, dict) or not values:
        raise ValueError("请至少选择一项要调整的状态")
    limits = _ROBOT_LIMITS if robot else _TEAM_LIMITS
    for key, number in values.items():
        if robot and key == "weak" and type(number) is bool:
            continue
        if key not in limits or not _integer(number, *limits[key]):
            raise ValueError("请检查调整项和数值范围")
    if robot:
        if role == "aerial":
            raise ValueError("机库没有地面机器人状态")
        if "level" in values and "experience" in values:
            raise ValueError("等级和经验请分开调整")
        if role is not None and role != "infantry" and ("level" in values or "experience" in values):
            raise ValueError("只有步兵可以调整等级和经验")
        if values.get("hp", 0) > values.get("max_hp", _LIMIT):
            raise ValueError("当前血量超过血量上限")
        if values.get("hp") == 0 and values.keys() & {"weak", "heat", "buffer_energy_j", "invulnerable_s"}:
            raise ValueError("请在机器人存活时调整热量、缓冲能量、虚弱或无敌状态")
    return dict(values)


def validate_referee(command, robot_ids=None):
    """Copy and check one queue entry. Rust checks live state in batch order."""
    if not isinstance(command, dict):
        raise ValueError("请检查裁判指令的目标和字段")
    value = dict(command)
    reason = value.get("reason", "referee_decision")
    if not isinstance(reason, str) or len(reason) > 128:
        raise ValueError("裁判原因最多填写 128 个字符")
    try:
        reason.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("裁判原因含无效字符") from None
    kind = value.get("kind")
    fields = {"kind", "reason"}
    if kind in (*_CARDS, *_LOCATOR, "robot_state"):
        fields.add("robot")
        targets = set(robot_ids) if robot_ids is not None else (
            {f"{team}-{slot}" for team in _TEAMS for slot in SLOT_IDS} if kind in _CARDS else _ROLES)
        target = value.get("robot")
        if not isinstance(target, str) or target not in targets:
            raise ValueError("本局没有这台机器人")
        # In a free lineup the live role may differ from the fixed LAN roster.
        # Rust always checks the actual robot, including custom deployments.
        role = _ROLES.get(target) if robot_ids is None or targets == _ROLES.keys() else None
        if kind in _LOCATOR and role == "aerial":
            raise ValueError("请选择地面机器人")
        if kind == "robot_state":
            fields.add("values")
            value["values"] = _validate_values(value.get("values"), True, role)
    elif kind in (*_TEAM_RULINGS, "coins", "team_state"):
        fields.add("team")
        if value.get("team") not in _TEAMS:
            raise ValueError("请选择红方或蓝方")
        if kind == "coins":
            key = "set" if "set" in value else "delta"
            fields.add(key)
            if not _integer(value.get(key), 0 if key == "set" else -_LIMIT, _LIMIT) or (
                    key == "delta" and value[key] == 0):
                raise ValueError("金币数须为整数，增减量不能为零，绝对值不超过 65535")
        elif kind == "team_state":
            fields.add("values")
            value["values"] = _validate_values(value.get("values"), False, None)
    elif kind != "yellow_both":
        raise ValueError("未识别的裁判操作")
    if value.keys() - fields:
        raise ValueError("请检查裁判指令的目标和字段")
    value["reason"] = reason
    return value
