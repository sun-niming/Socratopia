# <任务标题：动词 + 对象>

```
包 id：<id>
分层：l0,l1[+l3 items]
写域：<仓库相对路径，精确到目录>
基线：分支 <branch> / commit <short-sha>
协作方：<名称>
状态：拟定
```

## 1. 背景

三到五行：这块是干什么的、为什么要改、现在的问题是什么。只写协作端需要知道的，不写本机八卦。

## 2. 目标与非目标

**目标**（做完即止）：

- …

**非目标**（明确不碰，避免扩散）：

- …

## 3. 依赖前置声明

- 需要的第三方包与版本：`acorn@x.y.z`（根 `node_modules/acorn` 已带，无需安装）
- 需要联网：是 / 否
- 需要的预装命令：`node --check`、`node`、`ffmpeg`（按实际）

## 4. 边界（先读 docs/collab/SCOPE-BOUNDARIES.md）

- 环境：2 vCPU 无 GPU、单进程 < 4 GB、断网
- 不可核验项（交付时明写"未实测"）：Windows 原生 GUI 启动、真实 Key 联调
- 数据口径：<全量 / 抽样 N%，随机种子>

## 5. 允许改的路径

```
resources/server/lib/adaptive/xxx.js
resources/server/lib/adaptive/xxx-smoke-test.js
out/
```

## 6. 禁止改的路径

```
resources/server/.next/**        （除非任务要求，改了要贴行级 diff）
resources/settings.json / set.json
resources/server/node_modules/**
docs/ 既有文件
```

## 7. 协作端必须跑通的自动化验收

```
node --check resources/server/lib/adaptive/xxx.js          → exit 0
node resources/server/lib/adaptive/xxx-smoke-test.js       → exit 0，输出含 ok（exit 2 = 跳过，算过）
```

## 8. 本机手工验收（协作端不负责）

- 双击 `Socratopia.exe` 进课堂，确认 …
- 填真实 key 跑一轮，确认 …

## 9. 交付物

- `out/<镜像路径>`：改后的文件
- `out/EVIDENCE.md`：每条验收的命令原文、完整输出尾部、退出码
- 生成文件改动附行级 diff

## 10. 停止线

遇到以下情况停手并在 `out/EVIDENCE.md` 记一条，等回复：删/移动既有文件、需要联网装包、需要改 `package.json`、验收命令在本环境跑不起来、发现任务书与代码不一致。

## 11. 收包核对（本机填）

- [ ] `--verify` 通过
- [ ] 复跑验收全绿
- [ ] `git diff` 全量已读，无越界写
- [ ] 执行记录已写：`docs/reviews/<date>-<主题>执行记录.md`
