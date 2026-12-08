# 能力边界（SCOPE-BOUNDARIES）

本页是**硬事实**，不是建议。任务书里凡是踩到下列任一条的，必须显式写成"本机核验"或"已知不可核验"，不许含糊。

## 1. 运行环境硬上限（协作端实测）

| 维度 | 实际 | 工程后果 |
|---|---|---|
| 计算 | 2 vCPU，无 GPU | 只能 CPU 计算；不做训练、不做本地大模型推理、不做重型 3D/视频渲染、不做小时级编译 |
| 内存 | 总计 7.8 GiB，可用约 6.8 GiB | 单进程峰值压在 4 GB 以内，超了会被 OOM 杀掉 |
| 磁盘 | 可用约 19 GB | 原始资源 + 解压 + 中间产物 + 成品总计压进 15 GB |
| 系统 | Linux，非 root | 改不了系统目录、装不了系统级驱动、起不了跨会话常驻守护进程 |
| 网络 | 默认断网 | `pip install` / `npm install` / `git clone` / `curl` 默认不可用；开网要本机授权，且重启环境会中断后台进程（文件保留） |
| 预装 | Python 3.11.2、Node 18.20.4、Git 2.39.5、FFmpeg 5.1.9、LibreOffice 7.4.7.2、Poppler | 离线只能用这些 |

## 2. 输入体量

| 类型 | 硬上限 | 超了怎么办 |
|---|---|---|
| 单文件多模态直读（PDF/图片/音视频） | 100 MB | 脚本分页、抽帧、转写、按章节定位；本仓库装在包里按 90 MB 切 |
| 长 PDF / 高分辨率大图集 / 长音视频 | 不能一次性全塞 | 拆章、降采样、切段 |
| 结构数据（ZIP/TAR/CSV/XLSX/JSON/Parquet/SQLite） | 文本分页读 | 单次解压投入 ≤ 2–3 GB；单张需全量入内存的表 ≤ 1–2 GB，更大必须分块流式或转 SQLite/Parquet |
| 外部数据源 | 只到 Google 系（Drive/Docs/Sheets/Slides/Gmail/Calendar/Tasks/Keep）与公开网页 | 见下 |

## 3. 接不到的东西

- 本机硬盘、`localhost` 本地服务、内网数据库、私有 Git 仓库（除非你导出上传/共享到云，或由你接管登录）。
- 需要登录、2FA、验证码、支付的外部网页流程，必须由你介入接管。

## 4. 必须标成"不可核验"的项

| 项 | 谁能验 | 任务书怎么写 |
|---|---|---|
| Windows / macOS 原生桌面 GUI（Electron 窗口交互、签名、特定显卡渲染） | 本机（Linux 无桌面） | "本机肉眼验收" |
| 真实 API Key / 付费接口 / 生产库 | 只能按 Schema + Mock 做逻辑与单测 | "按 Mock 验收，真联调本机做" |
| 不可逆外部操作（发邮件、改日程、提交外部表单） | 需你确认 | 写清待确认项，不自行提交 |

禁止伪造通过结果；没实测就写"未实测"。

本仓库的近亲问题：`Socratopia.exe` 是 Windows 产物，发布树（`release/win-unpacked/`，由 staging 现场生成）也是 Windows 产物，协作端只能验到 `.js` 与打包逻辑，验不到双击启动、签名与 asar 完整性（`ELECTRONASAR` 是嵌进 EXE 资源的哈希）。

反例（**能验**，别当成不可核验项推掉）：网页类内容用脚本/无头渲染验收即可。

## 5. 本仓库特有的边界

- **没有源码树、没有构建管线**。`.next/**` 是编译产物，根 `main.js` 是 esbuild 产物。改的是生成代码，验收靠 `node --check` + `acorn` 定位 + 就地 smoke test。
- **`resources/rules/*` 除 `rules_zh_classroom_compact.md` 外不入库**，包里要带就得单点 `--include`。
- **`app.asar` 与 EXE 内嵌哈希**：改 Electron 层要重打包并重算 `ELECTRONASAR`，这条路在没有 Windows 运行时的环境里跑不通，只能验逻辑。
- **`资料/` 的行尾**：`.gitattributes` 对 `资料/**` 关掉了 `-text`，哈希按 LF 算，解压时别让它被转成 CRLF。
- **`resources/server/package.json` 的 `scripts/` 不可运行**（没有 `scripts/` 目录），只当依赖清单看。

## 6. 交付物白名单

可直接产出并校验：代码与补丁、PDF、DOCX、PPTX、XLSX、CSV、Markdown、LaTeX、静态/交互 HTML、Google 系文档、静态配图、短视频/GIF、语音。

不在此列的，先在任务书里问清楚再动手。
