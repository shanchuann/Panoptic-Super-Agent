# M2 Windows PowerShell 超时诊断

2026-12-06 在 Windows 上复查。每项探测由 Node 计时，超过 10 秒只终止该探测进程。未找到可确认属于上轮测试的 Node 或浏览器残留，也未结束任何应用进程。

| 探测 | 耗时 | 结果 |
| --- | ---: | --- |
| `Get-Process node,chrome,msedge,pwsh -ErrorAction SilentlyContinue \| Measure-Object` | 755 ms，含 CPU 排行 | 12 个进程 |
| `cmd /d /c echo ok` | 39 ms | 退出码 0，输出 `ok` |
| `node -e "console.log('ok')"` | 70 ms | 退出码 0，输出 `ok` |
| `pwsh -NoProfile -NonInteractive -Command "Get-Date"` | 507 ms | 退出码 0 |
| `pwsh -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process \| Measure-Object"` | 676 ms | 退出码 0，343 个进程 |

临时卷可用 93,974,233,088 字节。临时目录顶层有 1,751 个文件、1,560 个子目录。Windows Defender Operational 最近一小时的 1121 与 1123 事件为零，查询退出码 0。该查询覆盖 Defender 的攻击面缩减和受控文件夹访问事件。

此次进程创建和 WMI 查询均完成。上轮两个 PowerShell 版本的最小输出命令超时，此次未复现，现有记录不足以确定当时的根因。取消回放保留原生工具、后台作业和 Run 控制，只在测试中以 Node 进程树替换 Shell 命令的实际 argv。

进程快照按累计 CPU 和工作集排序。累计 CPU 单位为秒，工作集单位见字段名。

```text
Process count and top CPU / working set: {
  elapsedMs: 755,
  code: 0,
  timedOut: false,
  stdout: '12\r\n' +
    '"Name","Id","CPU","WorkingSet64"\r\n' +
    '"DeepSeek Harness","29444","87.78125","294617088"\r\n' +
    '"Taskmgr","22804","87.40625","232558592"\r\n' +
    '"DeepSeek Harness","10136","54.84375","137621504"\r\n' +
    '"wallpaper32","8612","52.984375","39337984"\r\n' +
    '"audiodg","2908","27.140625","21884928"\r\n' +
    '"msedgewebview2","18692","27.109375","19705856"\r\n' +
    '"ChatGPT","15368","25.9375","386347008"\r\n' +
    '"ChatGPT","24000","23.921875","123469824"\r\n' +
    '"StartMenuExperienceHost","11928","21.671875","119734272"\r\n' +
    '"DeepSeek Harness","22656","20.234375","338194432"',
  stderr: ''
}
Tasklist count: 343 top working sets: [
  { name: 'MsMpEng.exe', pid: 8388, workingSetKiB: 487624 },
  { name: 'ChatGPT.exe', pid: 15368, workingSetKiB: 377292 },
  { name: 'ChatGPT.exe', pid: 21392, workingSetKiB: 361696 },
  { name: 'DeepSeek Harness.exe', pid: 22656, workingSetKiB: 330280 },
  { name: 'DeepSeek Harness.exe', pid: 29444, workingSetKiB: 287712 },
  { name: 'explorer.exe', pid: 8948, workingSetKiB: 240192 },
  { name: 'Taskmgr.exe', pid: 22804, workingSetKiB: 227108 },
  { name: 'DeepSeek Harness.exe', pid: 24232, workingSetKiB: 179776 },
  { name: 'claude.exe', pid: 28156, workingSetKiB: 139684 },
  { name: 'codex.exe', pid: 23652, workingSetKiB: 138072 }
]
```
