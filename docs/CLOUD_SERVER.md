# ARTINX-Soul 云房部署

一台 Linux 主机最多同时开放 10 间训练房。Rust 程序 `artinx-player --room` 在同一个进程中提供仿真、AI、主持与玩家服务。游戏页、在线客户端和队内完整版要使用同一个前端构建。

| 地址 | 服务 |
| --- | --- |
| 服务器 IPv4 的 62719 端口 | 浏览器、手机、桌面线上版与公开 Windows 完整版使用 HTTPS 与 WSS。玩家直接进入房间列表，管理页另有账号和来源网段限制。 |
| 服务器 IPv4 的 62717 端口 | 队内完整版通过双向 TLS 连接。邀请房需输入六位邀请码。 |
| 127.0.0.1 的 62717 端口 | 主持与裁判的本地管理接口。仅用于服务器本机，不对外转发。 |

## 构建与发布目录

从同一份 main 源码执行 `bun install --frozen-lockfile`、`bun run build` 和 `bun run build:phone`。服务器程序用 `cargo build --locked --release --manifest-path player/Cargo.toml` 在 Linux 上构建。每次发布同时递增 Android 版本号，按[安卓说明](ANDROID.md)全量重建签名 APK。网站见[介绍与下载](../website/README.md)。将以下内容放进新的发布目录。

- 根目录放可执行文件 `artinx-player` 和 `THIRD_PARTY_NOTICES.md`。
- `frontend/dist` 放完整桌面构建，包括同一次生成的 build.txt 和 release.json。手机构建放在 `frontend/phone`。
- `scripts` 仅放 cloud-start.js、cloud-cache.js。云房主机不部署官网、安装包和桌面或安卓更新清单。[游戏官网](https://snowstain.github.io/Simulator/)使用 GitHub Pages，安装包与检更清单使用 GitHub Releases。
- 玩家登录后通过 `/api/room/release` 获取本场游戏资源。公开完整版用内置服务端证书验证 HTTPS，建立访客会话后取得 `/api/lan/client` 的配置信息并比对前端版本。带队内邀请的客户端沿用双向 TLS。不同构建的旧完整版需先更新。线上版与 Android 的云房界面由服务端提供。
- 点击云房间直接进入列表。创建时填写房间名，选择赛制和是否开启邀请。六位数字邀请码仅对房主显示。房主可以改名和切换邀请，关闭再开启会生成新码。房主选席后其他人可选席，房主退出后由下一位在席玩家接任。房主仅能操作当前房间，管理后台继续独立认证。

## 满房联调

在 Windows 项目根目录执行 `bun scripts/prepare_play.cjs` 和 `bun run build:phone`。云房脚本会生成临时证书并在测试机本地启动服务，填写测试机自己的 IPv4，确保 62719 端口空闲。

| 入口 | 覆盖范围 |
| --- | --- |
| `node scripts/test_full_room.cjs` | 本机专职主持，局域网回环，默认 RMUL 3V3 |
| `node scripts/test_native_cloud.cjs <测试机IPv4> <openssl.exe路径> --full-room` | 本机 HTTPS 入口和房间隔离、独立双向 TLS 客户端、云房邀请和裁判 |
| 追加 `--uc` | 改为 RMUC 5V5，按玩家目录默认阵容坐满 |
| 追加 `--compare` | 同一局按快照编号比较双方驾驶和观战数据，延迟一名观众的回执 500 毫秒。局域网还比较主持画面。会增加对照连接，单独执行 |
| 追加 `--round --render --meter` | 运行至自然结算。Edge 实际渲染红方 3 号，其余席位用脚本收发。Python 的 psutil 读取房间进程 CPU 时间与工作集 |

[满房脚本](../scripts/test_full_room.cjs)核对四个观战席、满席拒绝、释放补位、断线恢复、结算及原座再次开赛。短测由裁判判蓝方负。测试输出的字节数按 WebSocket 消息体统计，不含 TLS、TCP、首次资源下载和额外轮询。CPU 按每秒消耗的处理器毫秒统计，1000 ms/s 表示占满一个逻辑核。测帧率时只开一个测试房，先关闭本轮的其他测试和构建，保留玩家正在使用的服务。

### 对局传输

驾驶、普通观战与主持画面各自保留可见范围。先发静态场地和完整动态帧，后续按该连接上一次实际发送的版本计算差量。同队同一基准的相邻帧可以复用计算，个人选择、输入回执和私人机体按键不进入共享数据。观战端复用压缩包。慢端跳帧时按自己的基准重算，保留近期事件。断开重连后重新建立基准。

客户端通过 `flow`、`mobile_delta` 和 `binary_delta` 启用二进制流。`pose_version: 2` 表示可复用上一帧浮点数完全相同的高位字节。标签 5、6、7 分别写回 5、6、7 个小端低位字节。高位不同则传完整值。旧端继续接收原格式，解码失败按现有流程退回 JSON。裁判摘要按 [hostTypes.ts](../frontend/src/hostTypes.ts) 的 Unit 和 Side 字段输出，保留设备状态和判罚记录。

## 运行和验证

按 [systemd 模板](../scripts/artinx-room.service.in) 配置发布目录、服务端 IPv4 和允许管理的 IPv4 CIDR 网段。多个网段用逗号隔开。保留原有凭据文件的权限和路径。server.key、server.crt、players.crt、room 和 host 由 systemd 注入。room 存放玩家密码，host 分两行存放管理账号和密码。密钥、邀请文件和口令不进入源码或公开包。

切换前核对本机 `/api/host/state` 中的比赛、机位、观战和错误状态。检查 rooms 数组为空再切换。管理面板展示首间房，多间同时开放时使用各房间内的房主和裁判席操作。保留原服务配置以备回退。确认排队和席位均为空，检查 GitHub 资源可用后再切换。重启后检查旧站跳转、旧静态文件返回 404、玩家登录与退出、建房与清场、资源哈希和队内双向 TLS。回退时恢复原配置并重新加载和启动服务。
