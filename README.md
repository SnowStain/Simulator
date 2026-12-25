# ARTINX-Soul · A-SOUL

RMUC 2027 单人机器人对抗模拟器。选择红蓝阵营、编排双方阵容，驾驶一台地面机器人参与 5v5 对抗。其余九台由本地程序控制。比赛记录和回放保存在本机。

![ARTINX-Soul 机库](docs/menu.png)

## 启动

先安装 Git、Node.js、Bun 1.3.14 或更高版本、uv、Python 3.10 或更高版本和 Rust 稳定版工具链。Windows 使用 MSVC 工具链时需安装 Visual Studio C++ 生成工具及 Windows SDK。首次构建需要联网下载依赖。

```sh
git clone https://github.com/SnowStain/Simulator.git ARTINX-Soul
cd ARTINX-Soul
bun run setup
bun run start
```

Windows 也可以双击 [Play-ARTINX-Soul.cmd](Play-ARTINX-Soul.cmd)。首次运行会构建前端与仿真引擎。启动后自动打开浏览器，默认地址为 http://127.0.0.1:62716/ ，端口占用时以启动窗口打印的地址为准。游戏期间保留窗口，按 Ctrl+C 停止服务。更新源码后重新运行 `bun run setup`。

## 单人游戏

![RMUC 2027 单人备战](docs/ready.png)

1. 进入「单人游戏」，选边和驾驶机位。「编辑阵容与外观」可以调整机型和外观。6 号空中机器人由程序控制。
2. 点击「开始比赛」。阵容展示可跳过，随后进入 15 秒裁判自检。按 P 展开性能设置，选好后按 Enter 提前进入倒计时。
3. 倒计时可以移动。底盘中心距己方基地中心超过 5 米会在开赛时被判红牌。
4. 点击场地锁定鼠标。WASD 移动，鼠标转向，左键开火，O 购弹，G 打开自适应装甲。305 用空格普通跳、Z 大跳。按 P 打开暂停菜单。
5. 首页「比赛回放」可以播放、切换视角、调速、导出或删除记录。本机数据位于 `.arena_data/`，不会提交到 Git。

单人模式只提供 2027 赛季。旧版配置仅继承有效的 2027 阵容。共享引擎和模型库保留历史规则与资源以支持回放和回归测试。

## 开发验证

- `bun run build` 执行 TypeScript 检查并构建前端。
- `bun run test:js` 运行前端专项测试。
- `bun run test` 运行 Python 驾驶、回放、导航、取矿和地形测试，需先完成引擎构建。
- `bun run test:rust` 运行 Rust 引擎测试。
- 独立启动一个无进行中比赛的本地实例，运行 `node scripts/single_player_smoke.cjs http://127.0.0.1:62716` 进行浏览器测试。可在地址后指定 Chromium 或 Edge 可执行文件路径。测试会创建一条短局记录。

## 来源与许可

基于 [RM-Arena/Arena-1](https://github.com/RM-Arena/Arena-1) 的单人驾驶版本独立整理。主要改动包括 RMUC 2027 单人入口、机体与地形、驾驶与自检、内置自动控制、本地回放、机库动画和菜单视觉。界面参考 [ARTINX 2025 赛季宣传资料](https://bbs.robomaster.com/article/763726?source=4)，采用紫色、夜间渐变和荧光绿点缀。字标为本项目绘制。

仅供非商业个人学习和非商业教学使用。保留原作者版权和许可，详见 [LICENSE](LICENSE) 及 [第三方声明](THIRD_PARTY_NOTICES.md)。第三方素材及商标权利归各自权利人所有。
