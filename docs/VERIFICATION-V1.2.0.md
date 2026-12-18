# NetScope v1.2.0 验证记录

日期：2026-12-18

状态：最终版。v1.2.0 已打包到 `release-1.2.0/`；构建与分发完整性检查通过。全量视觉验收 **2812/2822 通过、10 项已知未通过**，如实记录在下文。

## 交付物

- 安装包：`release-1.2.0/NetScope-1.2.0-setup.exe`，192,842,814 字节
- 安装包 SHA-256：`64A483EC56DCED5EAF0DAC86E75ECAA8239A55609DAC5C5E8B4D382780870DF2`
- 解包目录主程序：`release-1.2.0/win-unpacked/NetScope.exe`，250,780,672 字节，SHA-256：`4E8665177CF4299C3E0E9E5555F6FEDA415815445B7307E03F11BBB0D6BDDC4D`
- 任务栏辅助程序：`release-1.2.0/win-unpacked/resources/taskbar-helper/taskbar-helper.exe`，37,601,051 字节，SHA-256：`AA2AA14E2CEB2AD236B171C507BEC02BC151D1B2D3B004B38196E2354D5CB6AB`
- 采集程序：`release-1.2.0/win-unpacked/resources/capture/NetScope.Capture.exe`，41,411,051 字节，SHA-256：`4933C17405E8BC8826F463FA7D46C908FB8DAB966760AD6DD5FF7185FC41E1EF`
- 应用归档：`release-1.2.0/win-unpacked/resources/app.asar`，58,241,571 字节，SHA-256：`4884A101B55EBA92D28A9EFCB39592B2275B146426A260CC83C9602AC8EF3174`
- 最终报告：`probe/ship120/final-release-check.json`；87 个文件的逐文件清单：`probe/ship120/final-release-manifest.sha256`

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `release-1.2.0/NetScope-1.2.0-setup.exe` | 192,842,814 | `64A483EC56DCED5EAF0DAC86E75ECAA8239A55609DAC5C5E8B4D382780870DF2` |
| `release-1.2.0/win-unpacked/NetScope.exe` | 250,780,672 | `4E8665177CF4299C3E0E9E5555F6FEDA415815445B7307E03F11BBB0D6BDDC4D` |
| `release-1.2.0/win-unpacked/resources/taskbar-helper/taskbar-helper.exe` | 37,601,051 | `AA2AA14E2CEB2AD236B171C507BEC02BC151D1B2D3B004B38196E2354D5CB6AB` |
| `release-1.2.0/win-unpacked/resources/capture/NetScope.Capture.exe` | 41,411,051 | `4933C17405E8BC8826F463FA7D46C908FB8DAB966760AD6DD5FF7185FC41E1EF` |
| `release-1.2.0/win-unpacked/resources/app.asar` | 58,241,571 | `4884A101B55EBA92D28A9EFCB39592B2275B146426A260CC83C9602AC8EF3174` |

## 本版新增

- **悬浮窗重做**：选中的 7 项指标（CPU 占用、内存占用、GPU 占用、实时功耗、实时流量、今日总流量、今日总功耗）同屏常驻，不再分页轮播；提供单行 / 分块 / 双行 / 垂直游戏 OSD / 紧凑矩阵 / 历史微曲线仪表 6 种布局与多套游戏 HUD 风格预设。
- **桌面悬浮窗交互**：支持直接拖动四边和四角调整大小（悬停显示手柄与方向光标，双击恢复自动）、拖动移动与锁定。
- **任务栏位置与拖移**：支持自动 / 靠左 / 靠右 / 自定义位置，可直接在任务栏内水平拖动并持久化；按实际可用空位夹取、避开任务栏已有图标，空间不足时明确提示并回退到桌面；470×40、470×32 紧凑任务栏布局。
- **悬浮窗编辑器**：首屏实时预览、六布局缩略选择、位置与尺寸入口、一键 HUD 风格预设。

## 最终打包与分发检查

结论：**构建、打包与分发完整性通过**；全量视觉验收的 10 项已知未通过见下一节，不能写成“全绿”。

- 最终源码快照 12:05:10（`source-state-before-final8-120510.txt`）与构建后 12:05:20（`source-state-after-final8-120510.txt`）一致。`npm run check:overlay-layouts` 退出码 0：`overlay-layouts: in sync`、`overlay-layouts: constraint check passed (7 layouts x 11 font sizes x 9 item counts)`（`final8-gate-120510.log`）。
- `npm run build`（12:05:17–12:05:18）退出码 0：Vite 构建 2847 modules，`tsc -p tsconfig.electron.json` 通过；`dist` 8 个文件、1,056,052 字节，`dist-electron` 13 个文件、290,816 字节（`final8-build-120510.log`）。最终 dist 文件：`main-C6jr09pv.css`（86,684B，SHA-256 `BBA625373C0CFE11312563DA9A27D427FFD4992E6687321CBD3FDA1B52B90039`）、`main-ue6Ks1f2.js`（696,190B，`84C3AA0C3C307F738CC1653C9BE0840CF03A8D8877AAA81378E127A001F441D3`）、`overlay-Bg3XlQ2a.js`（243,530B，`786FE8347206918A467F8680DE9F8E85DB5CA3EFB0259E456FB051D0C46AAF98`）、`overlay-BqA3cHMe.js`（6,376B，`2A44C94217DDA02BF52EFFF6283540FDC15DF7CDC84A14875145B8570FD48CE1`）、`overlay-CMbj91Mm.css`（3,361B）、`overlay-DNfpFnDG.css`（18,411B）、`index.html`（932B）、`overlay.html`（568B）；逐文件 SHA-256 见 `probe/ship120/final-asar-check.json`。
- `capture:build` 的 `NetScope.Capture.exe`（11:40:30）与 `taskbar:build` 的 `taskbar-helper.exe`（11:06:21）沿用已通过构建的产物，最终包内字节数与 SHA-256 在上表，未再变化。
- `electron-builder` 26.18.0 直接走 GitHub 下载 Electron 多次 `ETIMEDOUT 185.199.108.133:443`（`final7-electron-builder-1202.log` 等），改以 `--config.electronDist=node_modules/electron/dist`（本地 Electron 45.7.0）于 12:05:23–12:06:24 构建成功，退出码 0（`final8-electron-builder-120523.log`）。产物先落 `release-1.2.0-next`，12:07:29 校验后晋升到 `release-1.2.0`；未改动 `release/` 或 `release-1.1.3/`。
- 最终分发目录 `release-1.2.0/`：**87 个文件、705,430,234 字节**（其中 `win-unpacked` 83 个文件、512,380,446 字节），含 `NetScope-1.2.0-setup.exe.blockmap`（199,179B，SHA-256 `2D5EF86755C1C9BBCE6089DF4D42CFED414FABF6D2BE29B221797FB2D0EDC378`）、`latest.yml`、`builder-debug.yml`。全目录 `.sys` 文件数 **0**。因为用了本地 electronDist，`win-unpacked` 比常规下载多 2 个 Electron 自带原文件：`version`（6B）与 `resources/default_app.asar`（110,835B），属正常 Electron 分发文件（electron-builder 的 `isFullCleanup` 仅对下载包生效）；87 = 85 + 2，功能一致。
- 7-Zip（`node_modules/electron-winstaller/vendor/7z-x64.exe`）`t` 退出码 0：`Everything is Ok`，Files: 10，Size 192,217,077，Compressed 192,842,814（`final8-7zip-test.log`）。7-Zip 解包安装包到 `probe/ship120/final8-installer-extract/` 再解 `$PLUGINSDIR/app-64.7z` 到 `final8-installer-app/`：得到 83 个文件，与 `win-unpacked` 逐文件 SHA-256 比对 **83/83，diff=0**（`final8-extract-compare.txt`）。
- `app.asar` 完整性：10,158 个条目，`distEntryCount=8`、`localDistCount=8`、`missingDist=[]`、`allMatch=true`、`packageVersion=1.2.0`、`probePathCount=0`、`hasDataOvFontSize=true`（`final-asar-check.json`，12:08:04 对晋升后的 `release-1.2.0` 重新运行）。8 个 `dist/**` 文件逐一 ASCII 哈希与本地一致。
- 版本元数据：安装包 FileVersion `1.2.0`、ProductVersion `1.2.0`、ProductName `NetScope`；`win-unpacked/NetScope.exe` FileVersion `1.2.0`、ProductVersion `1.2.0.0`；`NetScope.Capture.exe` 与 `taskbar-helper.exe` FileVersion `1.2.0.0`、ProductVersion `1.2.0+4167029e7cd4b8675cf2b99a817bafb8b1bfc0f4`。未做代码签名。
- 用户正在使用的目录未动：`release/` 166 文件 / 1,148,720,588 字节、`release-1.1.3/` 85 文件 / 705,111,051 字节，均与最终前基线逐文件 SHA-256 比对 mismatch=0、extra=0。所有过程未安装、未运行安装后的程序、未启动任何窗口（按用户报告，只做静态编译与文件检查）。

## 全量视觉验收（gallery，最终同源源码）

**结果：150 scenarios、2812/2822 checks 通过、10 failed，0 error。** 时间为 12:05:20–12:08:04；gallery 于 12:04:02 用最终同源时刻的源码（OverlayWidget.tsx 12:03:45 / overlay.css 11:54:27 / overlay-layouts.ts 11:49:19）独立 Vite 构建后运行（文件名为 `index-CNsIe57F.css` 18,759B / `index-YYMXV-2W.js` 244,004B，与打包 dist 的命名不同，是**同源时刻非 byte 比较**）。证据：`probe/gallery120/out/validation.log`、`validation.json`、`shots-manifest.json`、`measure/font-gauge-30.json`、`screenshots/font-gauge-30.png`；priority60 全过在 `out-priority60-pass/validation.log`（1130/1130）。

| 组 | 结果 |
|---|---:|
| float-default | 126/126 |
| taskbar | 44/44 |
| font-extremes | 240/240 |
| width-extremes | 246/252（6 fail） |
| long-values | 160/160 |
| no-data | 176/176 |
| subsets | 284/288（4 fail） |
| taskbar-font-extremes | 80/80 |
| final-recommended | 120/120 |
| final-minimum | 120/120 |
| actual-font-recommended | 240/240 |
| actual-font-minimum | 240/240 |
| actual-subset | 270/270 |
| traffic-only-min | 168/168 |
| taskbar-subsets | 298/298 |

**10 项未通过（已知限制）**：

- 6 项来自 240px 极窄宽度：`width-inline-240` 的 `overlap-free`（1）；`width-block-240` 的 `no-clipped-overflow`、`overlap-free`（2）；`width-stack-240` 的 `overlap-free`（1）；`width-gauge-240` 的 `outside-root-free`、`text-inside-root`（2）。例：width-inline-240 的 `117` 与 `14.7` overlap area 274、`KB/s` 与 `GB` area 85；width-gauge-240 的 `kWh` 出界。
- 4 项 subset 少量指标留白，场景名为 `subset-osd-power2`、`subset-osd-cpu`、`subset-osd-trio`、`subset-matrix-trio`，检查名同为 `subset-compact-no-waste`（各 1 项）。注意 `subset-compact-no-waste` 是检查名，不是场景名。
- 其余组全部通过：font-extremes 240/240、taskbar-font 80/80、actual-font 两组 240/240、final 推荐/最小 120/120、traffic-only-min 168/168、taskbar-subsets 298/298、float-default 126/126、taskbar 44/44；font-gauge-30 通过，priority60 1130/1130 全过。

## 最终 dist 上的 proof 复验

- `v12-120-hidden-09`：**33/33 全绿**（reportOk=true，failed=[]，exit0），`probe/overlay120/runs/v12-120-hidden-09/evidence/report-hidden.json`。
- `v12-120-hidden-10`：**36/36 全绿（33 + 3 项新增）**：font-gauge-30 hidden 定点，float auto + displayStyle gauge + fontSize30 + 七项；bounds 1756×424、viewport 1756×424、rootRect 1755×288.4、sevenFacts=true；文本几何 n=30、outside=0、overlaps=0、doc scroll 1756×424。`probe/overlay120/runs/v12-120-hidden-10/evidence/report-hidden.json`。
- 复验对象为 12:05:18 的最终 dist（即打包进 `release-1.2.0` 的 8 个 dist 文件）。

## 验证范围与限制

- 全量视觉验收未全绿：上述 10 项（6 项 240px 宽 + 4 项 subset 留白）如实列为已知限制。gallery 的成绩来自同源时刻独立构建，不是打包后二进制的逐字节测试；最终 dist 的 proof 复验只有 hidden-09/10。
- 未执行安装、卸载、覆盖安装或安装后的运行验证；未启动窗口测试；未做真实鼠标物理拖动和人工视觉验收。
- 安装包未做代码签名；Electron 直连下载超时后用了本地 `node_modules/electron/dist` 的 electronDist，因而多 2 个标准 Electron 文件（见上）。
- 早期多轮候选（11:44–12:01）均已被后续修复替代，仅供过程记录；最终结论以上述 12:05:18 dist 与 12:06:17 安装包为准。
