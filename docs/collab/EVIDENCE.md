# 留痕与回收（EVIDENCE）

留痕的目的只有一个：**三个月后还能说清"这批文件是谁带的、动过什么、凭什么落地、怎么退回去"**。

## 1. 包本身自带留痕

`build-collab-pack.js` 每出一个包，自动写：

| 产物 | 内容 |
|---|---|
| `HANDOFF.md` | 协作端入口：边界、写域、验收、停止线 |
| `MANIFEST.json` | 包 id、分层、逐文件 `sha256` 与体积、体积合计、git 分支与 commit |
| `CHECKSUMS.sha256` | 同上，便于 `sha256sum -c` |
| `BUILD-REPORT.md` | 门禁结论、取舍与剔除理由 |
| `verify.js` | 协作端自检 |

叠加 `tmp/collab-packs/_build-log.jsonl` 一行一条：时间、id、分层、文件数、体积、是否过门禁。**这是包的台账，不要手改。**

## 2. 任务书留痕

任务书无论从模板起还是手写，都要带这几行头：

```
包 id：demo-01
写域：resources/server/lib/adaptive/
基线：分支 feat/ui-typography-p2 / commit b8cb0c6
协作方：<名称>
状态：拟定 | 已派 | 已收 | 已落地 | 已弃
```

状态要真实改，弃用也留着，不删记录。

## 3. 交付物留痕（协作端）

- 所有产出写进包的 `out/`，路径照写域镜像（`out/resources/server/lib/adaptive/x.js`），便于逐条比对。
- 附 `EVIDENCE.md`：每条验收命令 + 命令原文 + 输出尾部 + 退出码。
- 改了生成文件（`.next/**`、`main.js`），附行级 diff。
- 不实测的项明写"未实测 + 原因"，不编。

## 4. 收包落地留痕（本机）

在 `docs/reviews/<YYYY-MM-DD>-<主题>执行记录.md` 写：

1. 包 id 与 `--verify` 结论；
2. 逐条复跑结果（命令与输出）；
3. `git diff` 审查要点与发现；
4. 落地 / 部分落地 / 丢弃，逐项写理由；
5. 删掉的路径 + `node tools/trash.js --restore <batch>` 回滚命令；
6. 未决问题与下一步。

格式对齐既有 `docs/reviews/` 的执行记录，不另创体例。

## 5. 回收

```bash
node tools/trash.js tmp/collab-packs/demo-01          # 移进 tmp/.trash/<batch>/
node tools/trash.js --restore <batch>                 # 需要时整批退回
node tools/trash.js --purge --yes                     # 只在甲方发话时
```

- 包在 `tmp/` 下，已被 gitignore，不进版本库。
- 交付并落地后 24 小时内回收；`_build-log.jsonl` 保留，它是台账不是垃圾。
- `角色/`、`资料/` 这类源内容包，落地后仍需保留原件的，在记录里单独标注并说明存放位置。

## 6. 留痕红线

- 不删 `docs/reviews/` 里的既有记录。
- 不改别人写的执行记录（要补充就追加"补记"节）。
- `MANIFEST.json` 与实际内容不符时，以 `--verify` 结论为准，包作废重建，不手改清单。
