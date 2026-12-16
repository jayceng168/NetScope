# NetScope v1.0.0 验证记录

日期：2026-12-16

## 最终交付物

- 安装包：`release/NetScope-1.0.0-setup.exe`，161,878,138 字节
- SHA-256：`6BBA786C042ACA8C58F07AA4E6A24DA12742DC7233FA90EFD311A8012833A95F`
- 报告：`probe/verify-v2/out/packaging-v100-final3.json`

## 打包检查

最终结果：**PASS=80 FAIL=0 SKIP=0 INFO=0，allPassed=true**。

覆盖：安装包静态检查、静默安装、安装目录文件、安装版启动、ETW 采集与硬件传感器、概览 / 流量明细 / 功耗记录 / 风险记录 / 实时监控 / 设置页面、关闭到托盘、单实例、重开持久化、优雅退出、静默卸载、旧版残留检查。

## 回归修复

- 修复窗口处于隐藏/最小化时概览轮询被 `document.hidden` 阻断、页面一直停在「采集启动中…」的状态刷新问题（App.tsx 的轮询与 capture 状态选择；隐藏窗口时仍做低频率 overview 刷新）。
- 打包检查脚本的 UI 断言在 capture.ready 刚翻转后立即读取 DOM，存在时序抖动；等待一个轮询周期后再断言。

## 截图

`docs/screenshots/` 共 14 张：overview-light / overview-dark / overview-period / traffic / traffic-own / traffic-system / traffic-all / power-hardware / power-software / risk / live / settings / settings-bottom / settings-data。
