# Socratopia（苏格拉底托邦）· 源码快照

Socratopia 是一款 Windows 桌面端「苏格拉底式教学」应用（Electron + Next.js）：以一本教材为纲，由一位 NPC 教师逐轮追问，带学习者把概念推到自己能说清。

本仓库是从打包产物仓库中抽取的**纯源码快照**：只保留手写服务端、Electron 主进程工作副本、课堂规则、文档与运维脚本；编译产物、运行时依赖、数据集、素材与密钥全部剔除（规则与清单见 [`docs/CLEAN-REPO-MANIFEST.md`](docs/CLEAN-REPO-MANIFEST.md)）。

> **它不是可直接启动的发行版。** 完整运行还需要 `.next/` 编译产物、`node_modules/`、`app.asar` 与发行版 EXE，这些不在本快照内；本仓库面向阅读、检索与二次开发准备。

## 核心功能

- **教材驱动的苏格拉底课堂**：导入教材后按页加载、逐轮追问，回答落在当前页范围内，并以「下课」收束。
- **自适应教学与推进**：概念游标、教学窗口、进度状态与课后笔记由服务端状态机维护。
- **多模态课堂**：数学公式朗读、TTS 语音、教材插图资产、OCR 与引文归一化，均由 `resources/server/lib/` 下的手写子系统提供。

## 目录结构

```
Socratopia-clean/
├─ main.js, preload.js            Electron 主进程 / 预加载脚本（工作副本）
├─ package.json                   仅声明 acorn（精确定位语法错误）
├─ docs/                          总文档、项目史料、评审记录
│  ├─ MASTER.md                   文档总入口（形态、命令卡、专题索引）
│  ├─ project-reconstruction/     项目地图、时间线、BUG 台账、技术债
│  ├─ collab/                     跨模型协作规则（分层、任务书、验收、危险操作）
│  ├─ reviews/                    月度回顾与执行记录
│  ├─ selection-dock-teaching-pace/
│  ├─ superpowers/                规划与设计稿
│  └─ external/
├─ resources/
│  ├─ server/
│  │  ├─ server.js                服务端入口（1508 行，手写）
│  │  ├─ lib/                     手写子系统（366 个文件）
│  │  ├─ public/                  渲染层注入脚本与目录 JSON
│  │  ├─ smoke-test-utils.js
│  │  └─ package.json             依赖清单（无可用 scripts）
│  ├─ rules/                      课堂提示词规则（中/英）
│  └─ bundled-content/            世界种子内容（仅 Markdown）
├─ tools/                         冒烟矩阵、ASAR 完整性、发布暂存等脚本
├─ PROJECT_MATH_SPEECH_DOSSIER/   数学公式语义化项目档案
├─ samples/                       脱敏极简数据样例
└─ *.md                           根目录技术报告（27 份）
```

## 入口与运行

| 层 | 入口 | 说明 |
|---|---|---|
| Electron 主进程 | `main.js` / `preload.js` | 拉起服务端子进程，持有原生能力，经 `window.electronAPI` 暴露给渲染层 |
| Next.js 服务端 | `resources/server/server.js` | 在 `127.0.0.1:<动态端口>` 监听，启动前向 `global.*` 注入配置与模块 |
| 手写子系统 | `resources/server/lib/**` | 教学、练习、知识源、插图、语音、OCR 等 |

完整应用启动需要发行版（`Socratopia.exe` + `resources/app.asar` + `.next/` + `node_modules/`），本快照不含。能在本快照内直接执行的是静态检查与部分纯 Node 冒烟测试：

```powershell
node --check main.js                                   # 语法检查
node --check resources/server/server.js
node resources/server/lib/csp-smoke-test.js            # 不依赖 .next 的冒烟测试
node tools/run-smoke-matrix.js                         # 全量冒烟（需依赖，缺依赖会报错/跳过）
```

- `*-smoke-test.js` 与被测模块同目录；退出码 `2` 表示「本机跳过」。
- 依赖 `.next/node_modules` 的测试在纯源码快照里无法通过，这是预期结果，不是代码损坏。

## 配置

`resources/settings.json`（端点与 API Key）和 `resources/set.json`（角色→模型）不入库。首次运行前从样例复制并填入自己的配置：

```powershell
copy resources\settings.example.json resources\settings.json
copy resources\set.example.json resources\set.json
```

两者已被 `.gitignore` 忽略；**不要提交真实密钥**。样例中的模型 ID 与端点均为占位符。

## 数据样例

`samples/` 下是最小化脱敏样例，只用于让读者/AI 理解数据结构：

- `samples/chat.sample.json` — 会话文件（`chats/*.json`）的顶层元数据与 `messages[]` 结构。
- `samples/progress-state.sample.json` — 教学进度（`textbooks/<id>/progress_state.json`）的窗口与游标字段。

## 文档导航

- [`docs/MASTER.md`](docs/MASTER.md) — 仓库形态、命令卡、功能专题索引、文档地图。
- [`docs/project-reconstruction/README.md`](docs/project-reconstruction/README.md) — 项目全貌、22 个 BUG 台账、技术债与重构路线。
- [`CLAUDE.md`](CLAUDE.md) / [`AGENTS.md`](AGENTS.md) — 给 AI 协作方的工程契约：三层架构、`global.*` 注入、编辑约束与验证命令。
- [`docs/CLEAN-REPO-MANIFEST.md`](docs/CLEAN-REPO-MANIFEST.md) — 本快照的抽取规则、排除清单、安全扫描与体积校验结果。

> `docs/` 中少量链接指向未随快照保留的路径（协作包、数据集、素材档案），阅读时以本目录实际文件为准。

## 来源

- 上游源码仓库（macOS）：`socralab-app/v2`
- 本快照抽取自：`https://github.com/sun-niming/Socratopia`（打包产物仓库）
