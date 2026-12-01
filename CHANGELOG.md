# 更新日志（Changelog）

本项目遵循 [语义化版本（SemVer 2.0.0）](https://semver.org/lang/zh-CN/) 进行版本管理。

## [Unreleased]

## [1.0.2] - 2026-12-01

### 修复与优化
- **修复 Electron 打包版检查更新降级失效问题**：针对 Electron `net.fetch` 跟随重定向后 `response.url` 为空字符串的特性，改为请求网页端 JSON 响应并辅以 `net.request` 重定向事件兜底，彻底解决客户端在代理或共享出口 IP 下仍提示频率受限的问题。

## [1.0.1] - 2026-12-01

### 修复与优化
- **解决检查更新触发 GitHub API 403/429 限流问题**：当 `api.github.com` 因代理节点或共享出口 IP 触发频率限制时，自动降级通过 `https://github.com/GIHa12/FeedNaiwa/releases/latest` 网页重定向解析最新版本号与安装包下载链接，无需登录即可稳定检查更新。

## [1.0.0] - 2026-12-01

### 新增与特性
- **开箱即用 Windows 11 (x64) 安装包**：提供独立 NSIS 中文安装向导（`FeedNaiwa-Installer-1.0.0-win-x64.exe`），无需提前安装 Node.js、Python 或管理员权限，安装完成自动注册当前用户右键菜单「投喂给奶蛙」并清理旧版残留。
- **桌面图标精准定位**：通过 Windows Shell COM（`IShellWindows` → `IFolderView::GetItemPosition`）与 UIAutomation / 鼠标坐标双级兜底定位目标，原生兼容 OneDrive 重定向桌面、隐藏扩展名、多显示器与高 DPI 缩放。
- **完整奶蛙互动动画与原版音效**：涵盖跑入现场、仰头捧腹大笑、指认询问气泡、张嘴吸入、左右鼓腮咀嚼、拍肚打嗝、胜利大笑、加速冲刺离场，以及取消退场与文件占用提示。
- **100% 回收站安全删除**：底层使用 Win32 `SHFileOperationW`（`FO_DELETE` + `FOF_ALLOWUNDO`），文件与文件夹均安全移入 Windows 回收站，随时可还原。
- **系统托盘与轻量更新检查**：支持虚拟文件演示、静音切换、右键菜单注册/卸载、开机自启动，以及托盘显示当前版本号与一键检查 GitHub Releases 最新版本。
- **自动化版本管理与发布流水线**：接入 GitHub Actions 自动编译原生助手、运行单元测试、构建 NSIS 安装包、生成 SHA-256 校验文件并发布至 GitHub Releases。
