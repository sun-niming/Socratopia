# 模型协作工作区（docs/collab）

本目录是**协作规则的唯一出处**。仓库以「打包 Windows 发布产物」为主，天生偏重，直接整包丢给协作方必然撞墙；这里定义的是怎么裁剪、怎么下任务书、怎么收交付、怎么留痕。

`AGENTS.md` / `CLAUDE.md` / `README.md` 只放摘要并指回本目录，不重复正文。

## 0. 先读哪份

| 你是 | 先读 | 再读 |
|---|---|---|
| 派活的一方（本机） | 本页 | `PACKAGING.md` → `TASK-BRIEF.template.md` → `EVIDENCE.md` |
| 接活的一方（协作端） | 本页 | `SCOPE-BOUNDARIES.md` → `ACCEPTANCE.md` → `DANGER-PROTOCOL.md` |
| 两边都要看 | `tiers.json`（分层定义，机器可读） | `DANGER-PROTOCOL.md`（遇到就停手） |

## 1. 分层：按「协作端能承载多少」切，不按「仓库里有什么」切

四层互不重叠，`tools/build-collab-pack.js` 按层出包。硬上限来自运行环境实测，单位按**协作端**的能力算。

| 层 | 内容 | 文件上限 | 体积上限 | 典型用途 |
|---|---|---|---|---|
| **L0 交接层** | 本目录全部、任务书、术语表、目录索引 | 40 | 3 MB | 永远随包，人和模型先看这个 |
| **L1 代码层** | `resources/server/{server.js,lib,.next,public}`、`resources/rules`、大部分 `tools/`、`docs/`、根 `main.js`/`preload.js` | 9 000 | 120 MB | 改服务端逻辑、路由、渲染层、补丁 |
| **L2 运行时层** | 上面两处的 `node_modules`，打成一个 `runtime.tar` 再按 90 MB 切片 | 40 000 | 900 MB | 真要跑起来、要跑测试、要复现依赖 |
| **L3 资源层**（可多选） | `ziliao` 世界设定资料 / `juese` 角色图 / `seed` 种子内容 / `avatars` / `t1` `t3` `t4` 数据集 | 12 000 | 400 MB | 内容生产、标注、图片与语料处理 |

单文件硬顶 **90 MB**（运行时读多模态单文件的上限是 100 MB，留 10 MB 余量）。超过就切片或换更小的源。

**只有 L1 是「改代码」必需的**；只要结论不要补丁的活，L0 + 相关源码子目录就够，别整层发。

## 2. 三条铁律

1. **子进程只往 `tmp/collab-packs/` 写**。`docs/`、`outputs/`、`tools/`、`resources/` 都挂着显式 Medium 完整性标签，而 `node`/`pwsh` 子进程的 token 是 Low IL，往这些目录写直接 `EPERM`；`tmp/` 继承 Low 才可写。要出到 `outputs/` 得 `--out` 指定并在完全权限会话里跑。**例外**：DSH 自带的 `write`/`edit` 文件工具不走子进程，能写 `docs/`，改文档直接用它。同理，删或改名一个 Medium 目录必须提权（`icacls /setintegritylevel Low` 也改不动，实测 2026-12-08）；`win-unpacked/` 原本也是这类目录，已于 2026-12-08 移入回收站。
2. **打包器只读仓库、只写新目录**。它从不 move、不删、不改既有文件，所以随时可跑、可重跑（`--force` 覆盖同名 id）。
3. **协作端不回写仓库**。补丁、报告一律落包里或 `out/`，由本机审过再落地，避免并发写坏同一棵树。

## 3. 一次协作的完整流程

```
盘点 → 建包（预演 → 过门禁 → --write）→ 写任务书 → 协作端 verify.js . → 干活 → out/ 交物 + EVIDENCE
                                                                     ↓
本机 --verify 收包 → 复跑验收 → 人工审 diff → 落地 → 执行记录（docs/reviews/）
```

对应命令：

```bash
node tools/build-collab-pack.js --tier l0,l1 --id <id>                  # 预演，只出清单
node tools/build-collab-pack.js --tier l0,l1 --id <id> --write          # 过门禁后出包
node tools/build-collab-pack.js --l3 ziliao,t3 --id <id> --write        # 追加资源层
node tools/build-collab-pack.js --verify tmp/collab-packs/<id>          # 收包复验
node tools/build-collab-pack.js --list                                  # 历史包一览
```

## 4. 并发

允许并发，但**按「互不重叠的写域」并发**，不按「人多力量大」并发。

- 同时开工的活，写域必须在文件维度不重叠（例：一个改 `lib/adaptive/`，一个改 `lib/classroom/`，可以并行；两个都改 `kb-progress.js`，串行）。
- 同一份 `docs/` 章节、同一组 smoke test、同一个 bundle 文件，一次只给一方。
- 每一方独立出包、独立交 `out/`，本机合并时按包来源分别审，不合并成一个大 diff 再猜谁改的。
- 并行超过 3 方时，先写一张写域分配表进任务书，作为收敛依据。

## 5. 收包时本机必做的四件事

1. `--verify` 过一遍（哈希、体积、明文密钥）。
2. 复跑协作端声称"通过"的每一条验收命令，不看截图看输出。
3. `git diff` 全量读一遍，重点看有没有越界写、有没有改生成文件格式。
4. 写 `docs/reviews/` 执行记录，记下包 id、验收结果、落地/丢弃决定与 `tmp/` 清理命令。

## 6. 边界与留痕

- 硬边界、无法核验项：`SCOPE-BOUNDARIES.md`
- 验收标准怎么拆、怎么防"假通过"：`ACCEPTANCE.md`
- 什么算危险操作、遇到怎么停手上报：`DANGER-PROTOCOL.md`
- 留痕格式与回收：`EVIDENCE.md`
- 任务书模板：`TASK-BRIEF.template.md`
