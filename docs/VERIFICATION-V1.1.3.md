# NetScope v1.1.3 验证记录

日期：2026-12-18

## 交付物

- 安装包：`release-1.1.3/NetScope-1.1.3-setup.exe`，192,737,085 字节
- 安装包 SHA-256：`F3FB73DE8A4DE4BE38757CB2691751136A144AD84D1C66B91365C97F8091476A`
- 解包目录主程序：`release-1.1.3/win-unpacked/NetScope.exe`，250,780,672 字节，SHA-256：`2B37672B0C42E06CB6FCC4F8F3E877D14A12A36AE69216186A845B869BEEB01E`
- 任务栏辅助程序：`release-1.1.3/win-unpacked/resources/taskbar-helper/taskbar-helper.exe`，37,596,769 字节，SHA-256：`3712A306185762AE227ACD1BCCC4FC6D12C6180D105E0C18365395C98346FAAD`
- 采集程序：`release-1.1.3/win-unpacked/resources/capture/NetScope.Capture.exe`，41,411,055 字节，SHA-256：`5A18B14A5BAFFA4B329519BE115D3B232BF5926742529AFC628D59DECE86F916`
- 最终报告：`probe/pkgmax/final-packaging-check.json`

## 本版新增

- **悬浮窗显示与设置页改版**：设置页提供与真实悬浮窗同源的预览，支持单行 / 分块 / 双行三种显示样式、主题与每项指标颜色、字体大小与背景设置，以及「占用率变色」三档颜色与阈值；显示 7 项指标可选（CPU、内存、GPU、实时功耗、实时流量、今日总流量、今日总功耗）。
- **原生任务栏嵌入**：随程序分发的 `taskbar-helper.exe` 把悬浮窗以 `SetParent` 嵌入 Windows 任务栏（`Shell_TrayWnd`），自动避开任务栏已有图标，并支持 Explorer 重启、任务栏尺寸或 DPI 变化后的重新嵌入与嵌入状态 / 失败原因提示。
- 打包脚本新增 `taskbar:build`；`npm run dist` / `dist:dir` 现在依次执行 `build` → `capture:build` → `taskbar:build` → electron-builder。采集资源只带 `NetScope.Capture.exe`，不携带同目录的 `NetScope.Capture.sys`（该文件保留在源码目录）。
- 其余功能与 v1.1.2 一致。

## 打包与分发检查

最终结果：**通过**。

- 依赖检查：`npm ls --depth=0` 无缺失；`npx tsc --noEmit` 与 Electron TypeScript 编译通过。
- `npm run build`（10:22）：Vite 构建 7 个 `dist` 文件，`tsc -p tsconfig.electron.json` 通过，生成 `dist-electron/main.js`、`dist-electron/preload.js`，退出码 0。构建产物文件大小与隔离验收对象一致。
- `electron-builder` 26.18.0 生成 `release-1.1.3/NetScope-1.1.3-setup.exe`（NSIS x64）及其 `.blockmap`、`latest.yml`，退出码 0。本次输出目录由 `--config.directories.output=release-1.1.3` 指定，未覆盖 `release/`。本机直连校验文件下载超时后，使用仓库 `.npmrc` 指向的 npmmirror Electron 镜像并复用已缓存 Electron 包完成构建；日志见 `probe/pkgmax/final-build.log`。产物未做代码签名。
- 7-Zip 完整性测试：`7za t` 退出码 0（Everything is Ok；有一条 NSIS 尾部的良性提示：data after the end of archive）。安装包清单共 81 个文件，含 `resources\taskbar-helper\taskbar-helper.exe` 与 `resources\capture\NetScope.Capture.exe`，无任何 `.sys`。
- 分发目录 `release-1.1.3/`：共 85 个文件、705,111,051 字节。`win-unpacked/resources/` 下有 `capture/`（仅 `NetScope.Capture.exe`）、`taskbar-helper/`（仅 `taskbar-helper.exe`）、`app.asar`（58,143,396 字节）、`app-update.yml`、`elevate.exe`、`build/`。
- 全目录扫描 `release-1.1.3/` 的 `.sys` 文件数：**0**。
- `app.asar` 共 10,155 个条目，仅包含 `dist/**/*`、`dist-electron/**/*`、`package.json`，不含 `probe/overlay113` 等测试资料。
- 版本元数据：`NetScope.exe` FileVersion `1.1.3`、ProductVersion `1.1.3.0`；安装包 FileVersion `1.1.3`、ProductVersion `1.1.3`、ProductName `NetScope`。
- 用户正在使用的 `release/win-unpacked` 未改动：验证前后快照一致（84 个文件、636,538,892 字节，逐行清单 `probe/pkgmax/release-before.txt` / `release-after.txt` 相同）。
- 已用 7za 解包安装包到 `probe/pkgmax/installer-extract/`（exit 0）复核：包内 `resources\taskbar-helper\taskbar-helper.exe` 为 37,596,769 字节，SHA-256 `3712A306185762AE227ACD1BCCC4FC6D12C6180D105E0C18365395C98346FAAD`，与隔离验收 22/22 通过的 10:19:22 helper 一致；包内 `resources\capture\NetScope.Capture.exe` 为 41,411,055 字节，SHA-256 `5A18B14A5BAFFA4B329519BE115D3B232BF5926742529AFC628D59DECE86F916`，与预检一致。

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `release-1.1.3/NetScope-1.1.3-setup.exe` | 192,737,085 | `F3FB73DE8A4DE4BE38757CB2691751136A144AD84D1C66B91365C97F8091476A` |
| `release-1.1.3/win-unpacked/NetScope.exe` | 250,780,672 | `2B37672B0C42E06CB6FCC4F8F3E877D14A12A36AE69216186A845B869BEEB01E` |
| `release-1.1.3/win-unpacked/resources/taskbar-helper/taskbar-helper.exe` | 37,596,769 | `3712A306185762AE227ACD1BCCC4FC6D12C6180D105E0C18365395C98346FAAD` |
| `release-1.1.3/win-unpacked/resources/capture/NetScope.Capture.exe` | 41,411,055 | `5A18B14A5BAFFA4B329519BE115D3B232BF5926742529AFC628D59DECE86F916` |

## 悬浮窗隔离验证（开发版）

验证对象为 10:06:46 的 renderer 产物和 10:06:59 的 dist-electron（重构建后对应文件大小一致）。测试使用独立 Electron 隔离 harness、临时 userData、随机端口与令牌，不读写用户数据、日志、设置或指针。

主进程隔离集成 26+14 项早于最终助手；最终助手另过 taskbar 22 项。

| 套件 | 结果 |
|---|---:|
| `layout-test.json` | 38/38 PASS |
| `settings-test.json` | 30/30 PASS |
| `taskbar-test.json` | 22/22 PASS |
| `viewmax-slot-test.json` | exit 0，11 条记录 |
| `contract-tests.json` | 27/27 PASS |

关键结果：

- 三种布局无溢出、文字不裁切：inline 根 839.09×38.33 → 窗 840×40；block 614.49×85.61 → 616×86；stack 616×59.68 → 616×60。最小字号 10；数据变化时宽度稳定；`data-ov-layout` 与 7 个指标键齐全。窄槽 300 时 preview 宽度跟随 rect.width，pages=4。
- 普通权限 Medium 下，真实任务栏嵌入 `parent=root=Shell_TrayWnd`，物理 rect `[9,2100,705,48]` 位于任务栏 `[0,2088,3840,72]` 内，与 TrayNotifyWnd / MSTaskSwWClass 的 overlap=0，中心及 8/8 多点命中；切回桌面后新 hwnd parent=0、root=self、visible，重新嵌入恢复。最终 22/22 是 10:19:22 的新 helper 复测通过（10:21:17）。
- 设置页 73 个 data-testid：外观预览、实时 / 常规 / 高占用来源切换、任务栏状态与失败原因、三布局、样式、颜色预设、每项显示开关等均通过；无 console errors。截图在 `probe/overlay113/out/final/`，汇总见 `probe/overlay113/out/final/FINAL-ACCEPTANCE.md`。
- 完整证据：`probe/overlay113/out/final/layout-test.json`、`settings-test.json`、`taskbar-test.json`、`viewmax-slot-test.json`、`contract-tests.json` 及同目录截图；环境信息 `environment-evidence.json`。

## 验证范围与限制

- 以上为开发版隔离验证与分发静态检查。没有执行安装、卸载或覆盖安装，没有重新执行 v1.1.2 的端到端安装验证，也未启动安装后的程序交付流程。
- 未模拟鼠标物理拖动；定位与吸附结果来自 Electron 窗口的实际矩形、命中测试与截图。
- 安装包未做代码签名验证。
- 未切换数据目录或清理记录；原 `release/win-unpacked` 分发目录未改动。
