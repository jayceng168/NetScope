# NetScope v1.0.1 验证记录

日期：2026-12-17

## 交付物

- 安装包：`release/NetScope-1.0.1-setup.exe`，161,885,134 字节
- SHA-256：`C529BC890A9F648FB2256CC181124AB112E873235C5329F7AA40EE1CA0A4F21B`
- 最终报告：`probe/verify-v2/out/packaging-v101-rerun1.json`

## 本版功能

- **流量 / 速度限制**：流量明细勾选应用后可设置流量上限（达到后阻断该应用联网）或速度上限（Windows QoS 限速）；支持生效日期、每日时段、生效星期，可停用 / 删除，每 5 秒核对一次。
- **概览运行状态**：运行状态卡实时显示 CPU、GPU、内存占用比例（百分比 + 进度条），内存同时显示已用 / 总量；GPU 利用率来自 nvidia-smi，`GetLive()` 返回 `sensors` 字典。
- **概览右栏自适应**：运行状态列表的 9 行均分并填满右栏空间，不再留有空白。
- 其余功能（流量明细与来源筛选、流量对比、功耗记录、周期统计、风险操作记录、实时监控、设置）见 README。

## 打包检查

最终结果：**PASS=78 FAIL=0 SKIP=0 INFO=2，allPassed=true**。

覆盖：安装包静态检查、静默安装、安装目录文件、安装版启动、ETW 采集与硬件传感器、概览 / 流量明细 / 功耗记录 / 风险记录 / 实时监控 / 设置页面、关闭到托盘、单实例、重开持久化、优雅退出、静默卸载、旧版残留检查。

实现验证（开发版）：限速规则保存后 `Get-NetQosPolicy` 出现 `netscope-limit-limit-1797472843527-kl3o-0-speed`（ThrottleRate 1.024 KBits/sec）；配额规则触发后 `Get-NetFirewallRule` 出现入站/出站 Block 规则，删除后均清零。`getOverview()` 的 `hardware.sensors.gpuUtilPercent` 正常返回；概览截图 `docs/screenshots/overview-resource-moved.png` 显示 CPU / GPU / 内存三项且右栏无空白。

说明：验证前已临时移开 data-location 自定义数据目录指针，避免旧配置影响 settings 默认值断言；验证后已恢复原数据目录指针及设置。本版本为已发布 v1.0.0 之后的下一个版本。
