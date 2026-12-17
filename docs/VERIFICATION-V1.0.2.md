# NetScope v1.0.2 验证记录

日期：2026-12-17

## 交付物

- 安装包：`release/NetScope-1.0.2-setup.exe`，161,892,393 字节
- SHA-256：`9F1721DFC2D6A4E0703DB670B811FBC19573097882F4A2EB1E9C5A8C85D29AE9`
- 最终报告：`probe/verify-v2/out/packaging-v102.json`

## 本版修复

- **CPU 占用率与任务管理器同源**：整机 CPU 百分比改用 Windows `GetSystemTimes` 的 idle / kernel / user 时间差计算（原逐进程 TotalProcessorTime 汇总受采样窗口偏差影响）；核数文案改为「12 逻辑处理器」。
- **内存同口径**：内存占用 / 已用 / 总量优先用 `GlobalMemoryStatusEx`（`dwMemoryLoad`）的结果。
- **占用比例实时刷新**：有实时页面时硬件传感器采样 3s→1s、nvidia-smi 利用率查询 5s→2s；CPU / GPU / 内存三项每秒刷新。
- **概览新增「今日总流量」卡片**：总流量（下载 + 上传）及下载 / 上传分项；6 张指标卡按 3×2 排布。
- 其余功能（流量明细与来源筛选、流量对比、流量 / 速度限制、功耗记录、周期统计、风险操作记录、实时监控、设置）沿用 v1.0.1。

## 打包检查

最终结果：**PASS=78 FAIL=0 SKIP=0 INFO=2，allPassed=true**。

覆盖：安装包静态检查、静默安装、安装目录文件、安装版启动、ETW 采集与硬件传感器、概览 / 流量明细 / 功耗记录 / 风险记录 / 实时监控 / 设置页面、关闭到托盘、单实例、重开持久化、优雅退出、静默卸载、旧版残留检查。

开发版验证：`/live` 的 `hardware.sensors` 的 cpuUtilPercent / gpuUtilPercent / memoryUsagePercent 以约 1s 间隔递增更新（采样时间戳连续），CPU totalPercent 与 Windows `\Processor(_Total)\% Processor Time` 同源、均值一致；`getOverview().trafficToday.total` 与新增「今日总流量」卡片显示一致（3.87 GB = 下载 2.18 GB + 上传 1.69 GB）。

说明：验证前已临时移开 data-location 自定义数据目录指针，避免旧配置影响 settings 默认值断言；验证后已恢复原数据目录指针及设置。本版本为已发布 v1.0.1 之后的下一个版本。
