# 危险操作协议（DANGER-PROTOCOL）

原则一句话：**遇到不确定能不能回滚的操作，先停手，上报，等明确答复。** 不许先做了再报告。

## 1. 判定表：这些必须先报

| 类别 | 典型动作 | 为什么危险 |
|---|---|---|
| **删** | `Remove-Item`、`fs.unlinkSync`、`git clean -fd`、`rm -rf` | 本机回收站不可用（`SHFileOperation` 与 `SendToRecycleBin` 都退化成永久删除，2026-12-06 实测），删了就没有 |
| **改名 / 移动** | `Move-Item`、`git mv`、批量重命名 | 打断 git 跟踪，也打断别处的引用 |
| **覆盖** | 覆盖非本次会话创建的既有文件、覆盖 `settings.json`/`set.json`、`git checkout --`、`git reset --hard`、`git restore` | 本地未提交改动会丢 |
| **重写历史** | `git rebase`、`git commit --amend`、`git push --force` | 远端已公开，改写影响他人 |
| **生成物重打包** | `asar pack`、`tools/patch-asar-integrity.js`、`tools/generate-release-runtime-manifest.js` | 哈希成对约束，一次没配平就启动失败 |
| **大范围同步** | `release/win-unpacked/` 整树镜像、`stage-clean-win-release.js stage` | 会成批改写整棵发布树（`win-unpacked/` 不在仓库里了，2026-12-08 起） |
| **配置** | 改 `.gitignore`、`.gitattributes`、`package.json`、`.codex/config.toml`、任何 `*.config.*` | 影响面比看上去大 |
| **提权** | 切 `danger-full-access`、改完整性标签、改 ACL | 本轮沙箱就是 Low IL，切权限会改变可写范围 |
| **联网装包** | 申请开网、`pip install`、`npm install` | 可能重启环境、中断后台进程 |
| **花钱** | 任何按量计费的生成调用（视频/语音/图片/批量 LLM） | 见 CLAUDE.md 成本护栏，先算价再确认 |

## 2. 上报格式（一句话三要素）

```text
要做：<动作 + 精确绝对路径>
因为：<为什么必须动它>
备选：<不动它的办法 / 回滚手段>
```

例：

```text
要做：删除 E:\huanjing\sogeladi\Socratopia\tmp\collab-packs\smoke-01（约 22 MB）
因为：冒烟包已完成验证，留着占 tmp
备选：留着不删没有任何风险，可从 build-collab-pack.js 重建
```

## 3. 可以自己决定、不必上报

- 在 `tmp/` 或 `outputs/` 新建**新路径**的文件与目录（前提：`tmp/` 可写，`outputs/` 当前不可写）。
- 用 `node --check`、`acorn` 解析、读文件、`git status` / `git diff` / `git log` 这类只读检查。
- 跑 smoke test（无外部副作用、不联网）。
- 改本任务自己刚建的文件。
- 删本任务自己刚建的临时文件——但**仍走 `node tools/trash.js`**。

## 4. 交付后清理

- 一律 `node tools/trash.js <path…>`，它把东西移进 gitignored `tmp/.trash/<batch>/` 并写清单，`node tools/trash.js --restore <batch>` 可回滚。
- 默认不 `--purge`；`--purge --yes` 只在你发话时执行。
- 回收站接不住的路径（工作区外）单独问你，不静默删。
- 每份交付记录都列出删掉的路径与对应的 restore 命令。

## 5. 停手之后

停手不是终止。把已知信息写进交付物（不是聊天框）：现象、已排除的假设、下一步待批的选项。你答复"动/不动"之后立刻续上。
