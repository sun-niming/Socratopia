# 验收标准（ACCEPTANCE）

验收分两栏写，**不许混在一句里**。"你在我这边能跑通"和"我回本机验"是两种东西，混了就等于没验。

## 1. 两栏法

任务书必须有两个独立小节：

```md
## 协作端必须跑通的自动化验收
- node --check resources/server/lib/xxx.js
- node resources/server/lib/xxx-smoke-test.js   → 期望 exit 0，输出含 "ok"
- node tools/yyy-smoke-test.js                  → 期望 exit 0

## 本机手工验收（协作端不负责）
- 双击 Socratopia.exe，进入课堂，观察 ZZZ 是否…
- 填真实 API key，跑一轮对话，看 WWW 是否…
```

第一栏每条都要能让协作端**自己判真假**：命令 + 期望输出 + 期望退出码。写"跑一下测试"不算验收条目。

## 2. 验收条目要满足

- **可复现**：给命令，不给描述；给输入，不给"造点数据"。
- **可判真假**：期望值是 `exit 0` / 输出含某串 / 文件存在且非空 / 哈希相等。禁止"看起来对"。
- **就近**：优先用仓库已有的 smoke test，其次新写 `*-smoke-test.js` 放在被测模块旁边。
- **退出码 2 的含义**：smoke test 的 exit 2 是"此处跳过"（缺夹具、环境不支持起 mock server），不是失败。布尔判据要写明"0 通过、2 跳过算过、其他算失败"。

## 3. 本仓库的既有验收资产

| 资产 | 用法 |
|---|---|
| `node --check <file>` | 一切 `.js` 改动的底线 |
| `node -e "require('acorn').parse(...)"` | 压缩代码里的语法错误定位，比 `node --check` 报得准 |
| `*-smoke-test.js` | 模块级真正验收，跑 `node <path>` |
| `node tools/run-smoke-matrix.js` | 全量 smoke 矩阵（只走 `resources/server/`，不含 `.next/`） |
| `node tools/smoke-matrix-gate.js` | `.next/` 与 `tools/` 两棵树的门禁，失败即停 |

`.next/` 下的 39 个测试和 `tools/` 下的 9 个**不在** `run-smoke-matrix.js` 覆盖里，任务书要按需点名手跑。

## 4. 防假通过

- 要求协作端贴**命令原文 + 完整输出尾部**，不贴截图、不贴"已通过"。
- 验收命令必须能在协作端环境真跑（断网时不能写需要 `npm i` 才能跑的测试）。
- 涉及生成文件（`.next/**`、`main.js`）的改动，要求贴改前改后的**行级 diff**。
- 声称"修好了"必须先有复现失败的证据，再通过。

## 5. 本机复验（收包后）

1. `node tools/build-collab-pack.js --verify <包>`。
2. 逐条复跑协作端声称通过的验收，跑不过就地退回。
3. 全量读 `git diff`，查越界写、格式破坏、生成文件被重排。
4. 只有在第 1–3 步全绿后才落地；落地后按 `EVIDENCE.md` 记执行记录。

## 6. 什么情况直接退回

- 验收条目是描述不是命令。
- 交付里出现未声明的依赖。
- 改了写域之外的文件且没在交付说明里解释。
- 用「已验证」代替输出。
