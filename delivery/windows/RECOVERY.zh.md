# PCS 备份、升级和回退

[English](RECOVERY.md) · [使用手册](README.zh.md)

以下命令在 Windows 命令提示符中运行。每个步骤结束后查看退出码和输出，遇到非零退出或状态异常就停下。程序目录、数据目录、备份、恢复副本和项目文件夹必须分开。路径为示例，请使用独立的新名称。不要用真实项目演练故障。

## 备份前

- 在工作区记下主会话、计划修订、任务、交付文件摘要、记忆来源和收件箱未决事项。检查是否仍有运行中的任务或待核对的副作用。保留旧程序的完整目录及其可信清单摘要。
- 在所有使用同一数据目录的终端停止 PCS，等待正常退出。确保目标磁盘可同时容纳快照和两个独立恢复副本。备份包含会话、附件、项目、工作区和本机记忆，可能含有私密文字。将它保存在受保护的本机位置。
- 备份不会带走项目工作目录、应用配置、凭据存储和外部服务。单独保存项目文件与对应版本。不要在旧版工作目录上试新程序。工作区记录可能仍指向原路径，首次打开恢复副本前先核对所选目录，只用可丢弃的工作区演练写入。
- 旧备份可缺少记忆复习、整合、共享或影子观察附表。若预演拒绝附表或归属不符，保留原件，不要手动删表。始终用升级前的程序和快照回退。下载的统计文件与人工评测表需单独保管。

## 用旧程序创建快照

在旧程序目录中指定原数据目录。以下示例中的数据目录已存在，快照目标尚不存在。

```bat
set "PCS_HOME=%LOCALAPPDATA%\PCS-Lab-01"
pcs --data check-install
pcs --data inspect
pcs --data backup "%USERPROFILE%\PCS-Snapshot-01"
pcs --data verify "%USERPROFILE%\PCS-Snapshot-01"
```

比较 `files`、`sessions`、`bytes` 和 `digest`。有差异就保留所有目录，停止升级。快照格式 2 还要求 `snapshotBuild` 与创建它的程序 `manifestSha256` 一致。格式 1 只有发行版本约束，需另行确认来源。旧程序没有安装自检命令时，核对之前保存的完整发行清单。

## 在新程序中只读预演

在独立的新程序目录执行。不要把 `PCS_HOME` 指向快照或其中的 `data`。预演不会启动模型、写会话、执行项目代码或发布迁移后的新一代会话。

```bat
pcs --data check-install
pcs --data preflight "%USERPROFILE%\PCS-Snapshot-01"
```

`current` 是已采用当前格式的会话数，`migrate` 是可在内存中转换的数量，`predecessors` 是保留的旧代文件数。最新一代无法识别时不会回读旧代。`unsupported` 或 `unreadable` 非零、项目记录异常、混合压缩或清单变化时停止。对照原项目核对 `storage` 里的计数。`facts` 和 `excerpts` 应一致。缺少引用、SQLite 布局不兼容或工作区归属冲突时停止升级。恢复后再次核对记忆。

预演默认使用 Web 的存储方式，不读取个人设置。已保存的主会话目录与登记的工作区不符时停止。先把项目文件夹恢复到原位置，再打开副本。不要改写会话头或移动版本文件。

若 `generations.compression` 为 `none`，默认预演会报告 `session-encoding`。仅在整个备份的会话都未压缩时使用下面的预演命令。出现其他错误时停止。此时需把下文每次启动的 `pcs web` 换成 `pcs web --patch examples/session-jsonl.yml`，重启时同样如此。两种压缩方式使用不同的数据目录。

```bat
pcs --data preflight "%USERPROFILE%\PCS-Snapshot-01" --session-compression none
```

## 用副本升级

回到创建快照的旧程序目录，恢复到全新位置。恢复目标不能是当前的 `PCS_HOME`。格式 2 即使版本号相同也要用原构建。

```bat
pcs --data restore "%USERPROFILE%\PCS-Snapshot-01" "%LOCALAPPDATA%\PCS-Upgrade-01"
```

比较恢复结果和快照摘要。再到新程序目录，指定恢复副本，先盘点再打开。

```bat
set "PCS_HOME=%LOCALAPPDATA%\PCS-Upgrade-01"
pcs --data inspect
```

摘要相同后运行 `pcs web`。按需重新配置已授权的模型。依次核对历史会话、主会话和任务的关联、产物各版本与出处、记忆及暂停状态、用量、审计和待核对操作。仅在隔离工作区完成新写入和重启演练。只读预演成功不表示写入、重启或回退已经成功。

## 失败时回退

1. 立即停止新程序和受影响的写入。保留失败副本、诊断和新产生的工作，另存尚未合入旧版的文件，禁止覆盖原目录或直接让旧程序读升级后的数据。
2. 进入旧程序目录，重验安装与旧快照。不要复用失败的目标目录。
3. 用原构建恢复第二个新副本，核对输出摘要，再切换当前窗口的数据目录。

```bat
pcs --data verify "%USERPROFILE%\PCS-Snapshot-01"
pcs --data restore "%USERPROFILE%\PCS-Snapshot-01" "%LOCALAPPDATA%\PCS-Rollback-01"
set "PCS_HOME=%LOCALAPPDATA%\PCS-Rollback-01"
pcs --data inspect
```

4. 结果与旧快照一致后，用旧程序运行 `pcs web`。逐项核对备份前的记录、关联和文件。升级后新增的工作需要单独确认和迁回。结果未知的任务保持阻塞，不能重复执行。

## 排障与保留

关闭主机后运行 `pcs --data diagnose "%USERPROFILE%\PCS-Diagnosis-01.json"`。目标文件必须是新文件。诊断只给出版本、计数、有限的历史故障类别和恢复建议，不能推断从未落盘的故障。不要外发会话、快照、浏览器地址、设置或原始日志。

- `busy` 时核对仍在使用数据目录的终端或未完成写入。不要手工移除锁或日志。
- `interrupted` 或 `snapshot-home` 时保持该目录关闭，重新核验原快照，另选新位置恢复。不要手工清除完成标记。
- `damaged`、`project-version`、`session-incompatible` 或 `release-mismatch` 时保留现场，使用匹配的旧程序和另一份已验证快照。
- 备份独立于项目删除和遗忘。至少保留最近一次确认可读的旧程序和配套快照，直到升级和回退都核实，且不再需要旧数据。按项目的数据保留要求单独复核过期副本。PCS 不会自动清理这些目录。
