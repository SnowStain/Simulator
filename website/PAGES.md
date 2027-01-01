# GitHub Pages 发布

[游戏官网](https://snowstain.github.io/Simulator/) · [浏览器单人训练](https://snowstain.github.io/Simulator/play/) · [发布工作流](https://github.com/SnowStain/Simulator/actions/workflows/pages.yml)

## 从 GitHub 网页发布

仓库的 **Settings → Pages → Build and deployment → Source** 选 **GitHub Actions**。只需设置一次。

- **只更新网页或重新部署**　把网页改动合入 main，在 Actions 里打开「发布网页版」，点 Run workflow，选择 main，再点 Run workflow。看到 deploy 成功后，从该次运行的 github-pages 链接打开官网。
- **发布新的游戏版本**　使用同一份发布源码构建桌面版、全新的签名 Android 完整安装包和网页游戏。按[安卓说明](../docs/ANDROID.md)递增版本号，保留原有签名。GitHub 的 Releases → Draft a new release 中，选择已包含当前发布工作流的提交，标签为小写 v 加桌面版本号。上传下载区的四个文件、旧版 Windows 线上客户端更新包、两份版本清单和网页游戏包，核对摘要后点 Publish release。正式版发布后，在 Actions 的「发布网页版」中选择 main 并运行。触发分支和检出分支均须为 main，禁止从标签部署或放宽保护规则。核对官网、试玩和机库底栏的版本。
- **发布入口**　GitHub Pages 展示最新正式版。机库的「线上房间」使用独立的 HTTPS 房间列表，只有邀请房需要六位邀请码。浏览器单人训练无需登录。云房服务不参与官网构建和安装包分发。

| 下载项 | GitHub Release 附件 |
| --- | --- |
| Windows 完整免安装版 | `ARTINX-Soul.zip` |
| Windows 完整安装版 | `ARTINX-Soul-Setup.exe` |
| macOS 云房 | `ARTINX-Soul-Online.app.zip` |
| Android | `ARTINX-Soul-mobile.<versionCode>.apk`，使用 [android-release.json](../scripts/android-release.json) 的数值 |
| 仅供旧版 Windows 线上客户端更新，不在下载区展示 | `ARTINX-Soul-Online.exe` |
| 桌面升级清单 | `desktop-release.json`，保留桌面版本签名 |
| 安卓升级清单 | `android-release.json`，含包名、版本名、版本号和 `apk` 对象，后者与 Release 附件的 `name`、`size`、`digest` 一致 |
| 网页单人训练 | `ARTINX-Soul-Web.tar.gz`，根目录直接放 `index.html`、`soul_mobile.wasm`、资源和静态训练数据 |

仅上传公开发行文件。队内完整版、邀请文件、证书、口令、存档和测试目录均不上传。页面构建时读取 GitHub 最新正式版，核对版本签名、文件名、地址、大小与 SHA-256，按附件原始摘要生成 `files.json`。发布者还需与本机签名成品逐项核对。网页游戏包由工作流校验摘要后解压。没有该附件时从主分支构建。最终试玩版本必须与发行版一致。

## 构建和验证

在项目根目录执行，使用 Node.js 22.12 或更高的 22.x、Bun 1.3.14、Git 与 Rust stable。

```sh
bun install --frozen-lockfile
rustup target add wasm32-unknown-unknown
bun run build:pages
node scripts/website_smoke.cjs
python -m http.server 65424 --bind 127.0.0.1 --directory build/pages
```

检查单人训练时，在另一个终端运行 `node scripts/web_play_smoke.cjs http://127.0.0.1:65424/play/`。Windows 默认使用 Edge，其他系统需要安装 Playwright Chromium。支持将测试地址替换为公开地址。官网与九篇指南可单独执行 `bun website/pages.tsx` 生成。离线检查时，可在命令末尾依次传入 GitHub 正式版 Release 接口的 JSON 文件、该版本安卓和桌面清单的原始附件路径。

网页游戏单独执行 `bun scripts/build_web_play.cjs` 构建。逐项检查 `build/pages/play`，通过后执行 `tar -czf build/ARTINX-Soul-Web.tar.gz -C build/pages/play .`。本地构建使用工作目录源码。验证正式版时，请对线上网址运行上述测试。

`build/pages/` 只包含官网和 `play/` 下的静态游戏。游戏使用 Web Worker 与项目已有的 Rust WebAssembly 引擎，单人训练不依赖本地服务或登录，不记录回放。手机竖屏时自动横向适配，旋转不重建对局。云房间由独立的服务器提供，密码和联机数据不会交给 GitHub Pages。
