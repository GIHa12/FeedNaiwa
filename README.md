# 投喂奶蛙（FeedNaiwa）

[![GitHub Release](https://img.shields.io/github/v/release/GIHa12/FeedNaiwa?label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC)](https://github.com/GIHa12/FeedNaiwa/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D6)](https://github.com/GIHa12/FeedNaiwa/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

面向 **Windows 11 (x64)** 的透明桌面互动应用：在桌面或资源管理器中右键任意文件或文件夹并选择 **「投喂给奶蛙」**，长腿亮黄奶蛙便会伴随原版音效跑到目标图标旁指认并吃掉它——所有被吃掉的文件都会**安全移入 Windows 回收站**，随时可一键还原。

---

## 下载与安装

普通用户无需安装 Node.js、Python 或任何运行库，直接下载安装包即可使用：

1. 前往 **[GitHub Releases 最新版本页面](https://github.com/GIHa12/FeedNaiwa/releases/latest)**；
2. 在 **Assets** 中下载 **`FeedNaiwa-Installer-<版本号>-win-x64.exe`**（约 119 MB）；
3. 双击运行中文安装向导，选择安装目录后点击安装（默认当前用户安装，**无需管理员权限**，安装后自动注册右键菜单）；
4. 如需验证安装包完整性，可对照 Release 页面中的 `SHA256SUMS.txt` 进行校验；
5. **版本升级**：在系统托盘右键菜单点击 **「🔄 检查更新」**，检测到新版本后点击 **「下载安装包」**，直接双击新安装包覆盖安装即可（现有静音等配置会自动保留）。

> **SmartScreen 提示说明**：独立安装包未购买商业代码签名证书，首次运行若弹出「Windows 已保护你的电脑」，点击 **「更多信息」 → 「仍要运行」** 即可继续安装。

---

## 核心特性

### 完整交互动画链路

1. **跑入现场（`walk_in`）**：伴随脚步声从屏幕边缘跑向目标图标旁（目标贴近屏幕边缘时自动镜像转向）。
2. **仰头捧腹大笑（`laugh_intro`）**：抵达目标旁后仰头捧腹大笑，同步播放笑声音效。
3. **指认询问（`point_and_ask`）**：叉腰伸手指向目标文件，弹出暖色毛玻璃确认气泡：
   - **确认投喂（点击「是的就是它」或按 `Enter`）**：
     - **张嘴吸入（`eat_swallow`）**：同步将真实文件/文件夹移入 **Windows 回收站**，原位生成 1:1 图标被吸入奶蛙口中并迸发金色粒子；
     - **左右鼓腮咀嚼（`chew`）** → **拍肚打嗝（`burp`）** → **胜利大笑（`laugh_outro`）**；
     - **加速冲刺离场（`run_away`）**：双腿交替加速冲出屏幕边缘并扬起脚步尘烟，完成后隐藏叠加层窗口，回到 0% GPU 占用待机状态。
   - **取消投喂（点击「不对，搞错了」或按 `Esc`）**：原文件保持完好，奶蛙伴随轻柔失落提示音与渐弱轻步声双腿交替慢步退场（`cancel_retreat`）。
   - **文件占用保护（`file_locked`）**：若目标文件正被其他程序独占打开，会弹出「文件被占用啦，奶蛙咬不动！」提示并播放抱头烦恼动画，不破坏原文件。

### 安全与工程设计

- **100% 回收站安全删除**：底层调用 Win32 `SHFileOperationW`（`FO_DELETE` + `FOF_ALLOWUNDO`），**永不永久粉碎文件**，文件与整个文件夹均可随时在回收站还原。
- **零 `explorer.exe` 内存注入**：通过 Windows Shell COM 接口（`IShellWindows` → `IFolderView::GetItemPosition`）读取桌面图标位置，搭配 UIAutomation 与鼠标坐标双级兜底，兼容 OneDrive 同步桌面、隐藏扩展名、多显示器与高 DPI 缩放。
- **免管理员权限（零 UAC）**：NSIS 安装包默认当前用户安装（`perMachine: false`），右键菜单写入 `HKCU\Software\Classes`，无需管理员权限即可安装、使用与干净卸载。
- **无黑框瞬时触发**：Electron 常驻托盘监听 Named Pipe（`\\.\pipe\feed_naiwa`），右键菜单经由原生无窗口转发器 `feed_naiwa_trigger.exe` 秒级唤醒；主程序未运行时自动冷启动并直达投喂流程。

---

## 使用方式

### 1. 右键触发

1. 在 **Windows 桌面** 或 **资源管理器任意目录** 中选中目标文件或文件夹；
2. 按 **`Shift + 右键`**（或 **`右键 → 显示更多选项`**）；
3. 点击带有奶蛙图标的 **「投喂给奶蛙」**，随后在确认气泡中按 `Enter` 确认投喂，或按 `Esc` 取消。

### 2. 系统托盘菜单

程序启动后常驻右下角系统托盘（悬停提示 `投喂奶蛙 (FeedNaiwa)`），右键托盘图标可执行：

| 菜单项 | 功能说明 |
| :--- | :--- |
| `🧪 演示测试（投喂虚拟文件）` | 使用虚拟文件完整演示一次互动动画，不触碰任何真实文件 |
| `🔊 静音切换` | 全局静音 / 取消静音（自动保存至 `settings.json`） |
| `🔧 注册右键菜单` / `🗑️ 卸载右键菜单` | 手动注册或移除当前用户（`HKCU`）文件与文件夹右键菜单 |
| `⚙️ 开机自启动` | 开启或关闭随 Windows 登录自动后台启动 |
| `🔄 检查更新` | 查询 GitHub Releases 最新正式版，有新版时弹窗提供一键跳转下载 |
| `ℹ️ 当前版本 vX.Y.Z（GitHub Releases）` | 显示当前运行版本号，点击直达 GitHub Releases 页面 |
| `❌ 退出投喂奶蛙` | 退出托盘进程（之后右键触发仍会自动冷启动） |

---

## 本地开发与打包

### 环境要求

- **操作系统**：Windows 10 / Windows 11 (x64)
- **Node.js**：`>= 22.12.0` 与 `npm`
- **.NET Framework 4.x**：系统内置 `csc.exe`（仅重新编译 `native/*.cs` 时需要，无需安装 Visual Studio）
- **Python 3**（可选）：仅在重新生成图标、精灵动画或音频脚本时需要（依赖 `Pillow`、`numpy` 等）

### 安装依赖与运行

```powershell
# 1. 安装 Node 依赖
npm install

# 若 node_modules/electron/dist/electron.exe 不存在，请补充下载 Electron 二进制：
node node_modules/electron/install.js

# 2. 启动托盘常驻模式
npm start

# 3. 直接运行一次安全的虚拟文件演示
npm run demo
```

> **独立浏览器 UI 预览**：无需启动 Electron，直接通过本地静态服务器或浏览器打开 `src/renderer/index.html?preview=1`，即可使用内置 Mock API 与预览工具条调试气泡样式、粒子特效和动画状态机。

### 常用 `npm` 脚本

| 命令 | 说明 |
| :--- | :--- |
| `npm start` | 开发模式启动托盘常驻进程 |
| `npm run demo` | 启动并立即播放一次虚拟文件演示 |
| `npm test` | 运行核心单元测试（布局边界、DPI 换算、TriggerGuard、Named Pipe、打包路径等） |
| `npm run build:native` | 使用系统 `csc.exe` 重新编译 `win_helper.exe` 与 `feed_naiwa_trigger.exe` |
| `npm run gen:icons` | 基于 `assets/naiwahub/avatar.png` 重新生成多尺寸 `icon.ico` 与 `icon.png` |
| `npm run install:menu` | 为当前开发环境注册 `HKCU` 右键菜单 |
| `npm run uninstall:menu` | 卸载 `HKCU` 右键菜单 |
| `npm run dist:dir` | 构建免安装目录 `dist/win-unpacked/` |
| `npm run dist` | 构建 Windows x64 NSIS 安装包 `dist/FeedNaiwa-Installer-<version>-win-x64.exe` |
| `npm run release:patch` | 自动升级修订号（如 `1.0.0 -> 1.0.1`）、更新 `CHANGELOG.md`、打 `v*` 标签并推送触发云端打包 |
| `npm run release:minor` | 自动升级次版本号（如 `1.0.0 -> 1.1.0`）并触发云端打包发布 |
| `npm run release:major` | 自动升级主版本号（如 `1.0.0 -> 2.0.0`）并触发云端打包发布 |

### 版本管理与自动发布流程

由于完整 Windows 安装包约 **119 MB**（超过 Git 单文件 100 MB 限制），安装包通过 **Git 标签（`v*`）+ GitHub Actions + GitHub Releases** 进行版本分发与托管：

1. 日常开发修改可先记录在 [`CHANGELOG.md`](./CHANGELOG.md) 的 `## [Unreleased]` 小节下；
2. 准备发布新版本时，确保工作区干净后执行以下任一命令（也支持 `-DryRun` 预览或指定精确版本号 `npm run release -- 1.2.0`）：
   ```powershell
   npm run release:patch   # Bug 修复或细节微调
   npm run release:minor   # 新增向后兼容功能
   npm run release:major   # 重大变更
   ```
3. 脚本会自动运行 `npm test`、校验 `build/installer.nsh` 的 UTF-8 BOM、更新 `package.json` / `package-lock.json` / `CHANGELOG.md`、提交 `release: vX.Y.Z`、创建附注标签 `vX.Y.Z` 并推送到 GitHub；
4. [`.github/workflows/release.yml`](./.github/workflows/release.yml) 监听到 `v*` 标签推送后，会在 `windows-latest` Runner 中自动编译原生助手、运行单元测试、打包 NSIS 安装包、计算 `SHA256SUMS.txt` 并自动创建对应的 **GitHub Release**（附带安装包、`.blockmap` 与校验文件）。

---

## 项目目录结构

```text
.
├── .github/
│   └── workflows/
│       └── release.yml                  # GitHub Actions：打 v* 标签自动打包并发布 Release
├── CHANGELOG.md                         # SemVer 版本变更记录
├── package.json                         # 应用元数据、npm 脚本与 electron-builder 配置
├── src/
│   ├── main/                            # Electron 主进程（CommonJS）
│   │   ├── main.js                      # 单实例锁、托盘菜单、透明叠加层窗口与 IPC 调度
│   │   ├── paths.js                     # 开发态 / 打包态资源路径与 CLI 参数解析
│   │   ├── layout-engine.js             # 视口安全布局、镜像站位与 TriggerGuard 防重入队列
│   │   ├── win-bridge.js                # 调用 win_helper.exe 并换算多屏 DPI 坐标
│   │   ├── pipe-server.js               # Windows Named Pipe 服务端
│   │   ├── context-menu.js              # HKCU 右键菜单注册表管理
│   │   ├── update-checker.js            # 轻量 GitHub Releases 版本检查与 SemVer 比较
│   │   └── preload.js                   # contextBridge 安全 API 桥接
│   └── renderer/                        # 透明全屏渲染进程（ES Module）
│       ├── index.html                   # 精灵舞台、确认气泡、虚拟文件卡片与预览条
│       ├── styles.css                   # 毛玻璃气泡、接地阴影与界面动效样式
│       ├── app.js                       # 动画/音频状态机、粒子特效与点击穿透控制
│       ├── naiwa-sprite.js              # 动作清单加载、原子换图翻转与程序化步态同步
│       ├── audio-manager.js             # Web Audio 预加载、循环与淡入淡出管理
│       ├── naiwa-model.js               # 备用 3D 程序化模型（含步态同步）
│       └── glb-loader.js                # 备用 GLB 加载器
├── native/                              # Windows 原生 C# 助手源码与 x64 编译产物
│   ├── WinHelper.cs / win_helper.exe
│   └── FeedNaiwaTrigger.cs / feed_naiwa_trigger.exe
├── assets/
│   ├── icon.ico / icon.png              # 应用、托盘与右键菜单图标
│   ├── audio/                           # 9 段 44.1kHz 16-bit 立体声 WAV 音效（含 cancel_retreat.wav）
│   └── naiwahub/                        # manifest.json 与 11 个动作状态素材 + avatar.png
├── build/
│   └── installer.nsh                    # NSIS 自定义安装/卸载脚本（UTF-8 with BOM）
├── scripts/                             # 原生编译、图标、动效生成与版本发布脚本（不打入安装包）
│   ├── build_native.ps1
│   ├── generate_icons.py
│   ├── release.ps1                      # 本地 SemVer 版本升级、打标签与推送脚本
│   ├── extract-release-notes.mjs        # 从 CHANGELOG.md 提取指定版本发行说明
│   ├── build_run_away_sprint.py         # 生成双腿交替冲刺 run_away.webp
│   ├── build_cancel_retreat_walk.py     # 生成双腿交替慢步退场 cancel_retreat.webp
│   ├── build_cancel_retreat_audio.py    # 合成轻柔取消退场音效 cancel_retreat.wav
│   └── ...
└── test/
    ├── coordinate-layout.test.mjs       # 布局、DPI、Pipe 与打包路径单元测试
    └── release-and-update.test.mjs      # SemVer、更新检查、Changelog 提取与 BOM 校验测试
```

---

## 自定义素材与音效

- **替换音效（`assets/audio/`）**：将自定义音频转为 **44.1kHz、双声道立体声、16-bit PCM WAV** 并覆盖对应文件即可（`walk_steps.wav`、`laugh_1.wav`、`ask.wav`、`gulp.wav`、`chew.wav`、`burp.wav`、`laugh_2.wav`、`run_away.wav`、`cancel_retreat.wav`）。
- **替换动作贴图（`assets/naiwahub/`）**：所有状态由 `assets/naiwahub/manifest.json` 配置（`file`、`animated`、`loopOnce`、`facing`、`width`、`height`）。动作画布高度统一为 `384px`，脚底对齐 `y = 368`（约画布 96% 基线）可保证切换不跳变。
- **更换应用图标**：替换 `assets/naiwahub/avatar.png`（推荐 `256×256` 透明 PNG）后运行 `npm run gen:icons`，再执行 `npm run dist` 重新打包即可生效。

---

## 常见问题（FAQ）

1. **双击安装包弹出「Windows 已保护你的电脑」（SmartScreen）？**
   独立打包产物未购买商业代码签名证书，点击 **「更多信息」 → 「仍要运行」** 即可继续安装。
2. **误删了文件怎么恢复？**
   打开 Windows **「回收站」**，找到对应文件或文件夹右键选择 **「还原」** 即可恢复到原路径。
3. **提示「文件被占用啦，奶蛙咬不动！」？**
   说明该文件正被 Word、PDF 阅读器或其他程序占用，关闭占用程序后重新投喂即可。

---

## 开源协议与素材声明

- 本项目源代码基于 [MIT License](./LICENSE) 开源。
- 项目中使用的奶蛙角色形象与音效素材仅供个人学习交流与娱乐，版权归原版权方所有；如有侵权请联系删除。
