# RMUC 2027 自动控制

机体代号统一维护在 [player_models_2027.json](../config/player_models_2027.json)。阵容、策略清单与回放继续用数字编号，同型号的两台步兵各自保存任务和路线。

| 机体 | 编号 | 单人模式任务 |
| --- | --- | --- |
| H_01_test | 2711 | 单臂首趟取两枚、第二趟取一枚，登阶完成一至三级兑换，快换后按前哨控制权换炮位。 |
| In_Bal_01 | 305 | 优先跳上高地，助跑不足时登阶，侧翼支援或转攻堡垒。 |
| In_Cro_01 | 2733 | 洞前折叠，出洞后展开，优先争夺对方前哨。 |
| Sen_DL_01 | 2771 | 连续登阶，轮换高地防区，前哨或基地失守时回援。 |
| UAV_2_01、UAV_3_01、UAV_4_01 | 2762、2763、2761 | 分别为双机、三机、四机机库，单人模式由仿真引擎执行飞行指令。 |

步兵和哨兵的任务与火控见 [ground_policy.py](../rmuc_arena/ground_policy.py)。[terrain_routes.py](../rmuc_arena/terrain_routes.py) 负责地面机体和指挥手标点的选路、对正、跨越与受阻重试。通道可用时优先避开起伏路。重装的取件、装配与快换对位留在 [重装策略](claude_opus55_xhigh_2027_adaptive_2711/strategy.py) 中。

每个目录包含控制程序和清单。目录名由 `rmuc_arena/robot_presets.py` 中的 `preset_key` 生成，加载和机位校验见 `rmuc_arena/driving.py` 中的 `controllers`。
