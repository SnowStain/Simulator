# RMUC 2027 自动控制

这里保留单人模式使用的七套均衡控制程序，覆盖重装 2711、步兵 2733 与 305、空中机器人 2761 至 2763、哨兵 2771。红蓝双方按编成加载对应机型，玩家接管所选地面机位。

每个目录包含控制程序和清单。目录名由 `rmuc_arena/robot_presets.py` 中的 `preset_key` 生成，加载和机位校验见 `rmuc_arena/driving.py` 中的 `controllers`。
