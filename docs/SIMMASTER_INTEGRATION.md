# ARTINX-Soul 接入 SimMaster 外设的可行性调研

核对范围为 Soul 工作树（HEAD `d6342a6`）及 [SimMaster f960acd](https://github.com/njupt-robomasters/SimMaster/tree/f960acd10cca6264cbc7f678a10389c35bc4cde9)。以下方案尚未集成。首轮建议只做桌面本地训练、红方 7 号、单相机和单雷达。保留 Soul 作为唯一的比赛时钟和物理世界。

## 先决定要验证哪一层

| 目标 | 数据流 | 验证边界 |
|---|---|---|
| 战队算法能否开车、识别和跟踪 | Soul → 图像、点云、IMU → 战队程序 → Soul 控制适配器 | 绕过设备驱动，适合尽早验证算法。需要战队程序有对应输入输出适配 |
| 真机驱动能否直接工作 | Soul → 独立运行的 SimMaster 引擎 → USB/IP 相机和 Livox UDP → Linux 驱动 | 先复用完整引擎的外设入口，关闭另一套物理采样和原生相机映射。尚需实测无固件启动和设备枚举 |
| 电控固件和串口兼容性 | 战队程序 ↔ 串口适配或固件通道 ↔ Soul | 单独立项。需要明确板端报文、时序和反馈，不随前两层自动完成 |

先验证第二行的设备入口能否独立收发，再决定是否拆出 C++ 模块。上游雷达发送代码也调用 MuJoCo 数学函数，直接复制 sensors 目录无法消除依赖。分发前逐项核对 [授权清单](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/THIRD-PARTY-LICENSES.md)。

## 外设服务最小实验

1. 参照 [engine-contract.mjs](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/scripts/engine-contract.mjs) 用独立配置、日志和缓存目录启动引擎。首轮用 `--port 0`、`--loopback-only`，仅测本机通信。Linux 挂载另测。
2. 本机适配进程向 `/v1/session` 发 POST，带 `X-SimMaster-Client: 1`。按上游测试使用返回的 token 和子协议 `simmaster`、`auth.` 加 token 连接 `/ws`。发送 `engine.hello`，使用 `protocolVersion: 1`，等待 `engine.welcome` 并确认 `isSelfActiveController`。不要抢占已运行的用户会话。消息结构见上游测试的 `{ type, payload, id }`。
3. 发 `sensors.configure`，等 `sensors.status`。雷达先按 [engine-lidar.mjs](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/scripts/engine-lidar.mjs) 的外部输入分支设置 `mid360UdpEnabled`、`mid360TargetHost`、`mid360TargetPort`，完成订阅。发送已知单点和静止 IMU，检查 UDP 实收坐标、单位、时间戳、序号和校验。配置成功不足以证明收到数据。
4. 相机设置 `enabled`、`cameraMode`、`cameraWidth`、`cameraHeight`、`cameraFps`。先用 `uvc-mjpeg` 输出带帧号和彩条的测试图，再测 `hikvision-u3v` 与实际 SDK。检查上下翻转、红蓝通道、裁切和延迟。先打开接收端视频流，再推图。
5. 断开或暂停时清空旧数据，撤销算法控制、停止开火、底盘制动。测试重启、时钟回退、拔掉接收端、控制权丢失和积压。外设服务异常不得阻塞比赛。

## 已核对的协议约束

依据 [会话分发](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/backend/engine/server/session.cpp)、[相机](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/backend/engine/sensors/camera.cpp)、[点云解析](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/backend/engine/sensors/scan_input.cpp)。二进制头均为 32 字节，按偏移写小端整数，禁止直接按缩写拼 ASCII。

| 偏移（字节） | SMIC 图像 | SMLD 点云 |
|---|---|---|
| 0 | 0x534d4943 | 0x534d4c44 |
| 4 | 1 MJPEG、3 RGBA、4 BayerRG8 | 0 仅坐标、1 附强度和标签 |
| 8、12 | 宽、高 | 传感器索引、点数 |
| 16 | 64 位时间戳 | 64 位时间戳 |
| 24 | 本次查看的解析函数未读取 | 本次查看的解析函数未读取 |
| 28 | 负载字节数 | 负载字节数 |

- 图像最大 1440 × 1080。原生共享内存映射存在、未开流、尺寸不符或编码为 2 时，外部帧会被忽略。1440 × 1080 × 120 fps 的 RGBA 单程约 746 MB/s，尚未计复制和读回。先测低分辨率和异步读回。
- 每点 3 个 float32，单位米。带强度时每点 16 字节，坐标后依次为强度、标签及两字节填充。单包最多 250000 点。二进制 SMLD 不包含 IMU。
- `sensors.mid360Frame` 可送 `timestampNs`、`sensorIndex`、`points` 和 `imu`，也可用 `smldBase64` 携带二进制点云。IMU 数组每项使用 `timestampNs`、`angularVelocity`、`specificForce`。陀螺用 rad/s，比力用 m/s²，水平静止时 Z 为 +9.81。上游 Livox 编码器自行除以 9.81。可单独推 IMU，不要把每次采样积压到整帧点云到达。
- [原生扫描器](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/backend/engine/sensors/scanner.cpp) 每 10 ms 扫 384 点，100 ms 一圈，共 38400 点/秒。[发送器](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/backend/engine/sensors/lidar.cpp) 每 96 点拆包，包时间按点偏移乘 5000 ns 递增。外部解析保留 `endOfSweep=true` 默认值，每个非空提交都会结束一帧。把 3840 点一次提交只覆盖约 19.2 ms 的编码时间，逐片提交则会提前换帧。前者可测连通。正式导航应扩展分片结束标志并保留每片采样时间，或直接输出带逐点时间的战队输入格式。以实际驱动解码后的时间检查运动畸变。
- [外设桥](https://github.com/njupt-robomasters/SimMaster/blob/f960acd10cca6264cbc7f678a10389c35bc4cde9/backend/engine/sensors/bridge.cpp) 建立 CDC 要求非空通道，会话从 `hil->channels()` 绑定。只开启 `cdcSerialEnabled` 无法把数据回传给 Soul。

## Soul 内部接线

| 位置 | 拟实施内容 |
|---|---|
| [lib.rs](../simulation/src/lib.rs) 的 Engine::advance | 在每次 world.step 后记录传感器位姿及仿真时间。每个 50 ms 游戏步含 6 个 120 Hz 物理子步。记录子步时间与实际发送时间，独立统计排队延迟 |
| [physics.rs](../simulation/src/physics.rs) | 核验 assist_lens 与装车外参。按真实安装部件求传感器位置和姿态。激光射线检查自遮挡、动态机器人、坡面和碰撞简模偏差。先验证查询结构与采样时刻一致 |
| [commandView.ts](../frontend/src/commandView.ts) | 参考离屏渲染做独立相机，使用同一时刻的全场状态与标定内参。排除 HUD、辅助框和透视标记。不能用 20 Hz 快照重复渲染冒充高帧率 |
| [player.rs](../simulation/src/player.rs) 与 [scheduler.rs](../simulation/src/navigation/scheduler.rs) | 在 scheduler.step 前写入受控机位，明确排除 AI、巡逻和交通修正的冲突。记录最终执行指令。只让算法获得传感器及允许的本机反馈，评估进程另读真值 |

以物理时间统一相机、雷达和 IMU。IMU 用安装点速度差分、扣除重力后旋转到传感器系，包含偏心运动。先验证原生 120 Hz，若驱动要求 200 Hz，再对带时间的物理样本重采样，标记插值来源。提高 IMU 输出频率不会提高实际物理带宽。现有每步一次的动作解析也只提供 20 Hz 更新，低延迟控制需单独设计子步锁存及回放记录。

## 已跑的 Soul 单车实验

使用现有 Windows release 版 rmuc-sim.exe 的标准输入输出，参照 [bench_rollout.mjs](../scripts/bench_rollout.mjs)。每组重新 init，seed 42，duration 420，map 为 rmuc2027，player_terrain 为 true。连续 20 次 step，static 为 false，player_drive 为 true，红方 7 号 aim 固定 0.4，蓝方空指令。下表为仿真第 1 秒的位置。

| move | x（m） | y（m） |
|---|---:|---:|
| [0, 0] | 1.5500 | 6.1551 |
| [0.6, 0] | 2.8554 | 6.0931 |
| [0, 0.6] | 1.5321 | 6.6497 |

三组第一个 50 ms 步的 aim 均为 0.4 rad。只验证了命令入口，未测持续角度跟踪、玩家房间控制和设备联调。move 会限幅并归一化。导航速度应经坐标变换和实测速度反馈控制后再写入。试验前还需确认战队使用的相机 SDK、标定文件、雷达外参、驱动消息类型、控制报文与失联行为。本机 wsl --list --verbose 报告尚未安装 WSL，未改系统配置。
