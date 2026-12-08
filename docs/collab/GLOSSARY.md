# 术语表（GLOSSARY）

协作文档与任务书里出现的项目专有词。每条三段，用 `|` 分隔：**背景**（为什么存在）| **可做**（能拿它干什么）| **作用**（搞错会怎样）。

按仓库既有约定（CLAUDE.md「术语注解且可悬浮」），网页版把这表当数据源，正文不内联解释。

## A. 打包与分层

- **包（pack）** | 协作的最小投递单位，一个目录 | 只能整包投放、整包校验、整包回收 | 手工拆包会让哈希与清单对不上
- **L0/L1/L2/L3** | 按协作端承载能力分的四层 | 按任务只带必要的层 | 带多了撞体积上限，带少了跑不起来
- **门禁（gate）** | 出包前的体积/文件数/单文件检查 | 它红了就不许出包 | 硬出会得到协作端读不动的包
- **MANIFEST.json** | 逐文件哈希与体积清单 | `verify.js` 靠它判完整性 | 手改它等于让自检失效
- **切片（volume）** | 超过 90 MB 的单个 tar 被切成 `runtime.tar.part01…` | 解压前先 `cat` 合并 | 少一片就解不出运行时
- **<REDACTED>** | 密钥被替换后的占位 | 协作端照字段填自己的 key | 误当真实值会 401

## B. 仓库结构

- **`.next/`** | Next.js 的编译产物，是主运行面不是缓存 | 可以直接改里面的 bundle 与 route | 当缓存删了应用就起不来
- **bundle** | `resources/server/.next/static/chunks/**` 里的压缩前端代码 | 前端改动就在这里做 | 字符串转义写错会报隔很远的语法错
- **chunk** | `.next/server/chunks/**` 里的服务端压缩模块 | 服务端共享逻辑在这里 | 里面不能 `require("fs")`，要用 `global.__FS__`
- **ASAR** | Electron 的 `app.asar` 归档，装着 Electron 层 | 改 Electron 层要解包/重打包 | 重打包后不重算 EXE 内嵌哈希会启动失败
- **`ELECTRONASAR`** | EXE 里内嵌的 asar 头哈希资源 | `tools/patch-asar-integrity.js` 负责配平 | 与 asar 不同步等于砖
- **runtime manifest** | `release-runtime-manifest.json`，双重哈希钉住 | 动 `node_modules`/`deps.zip` 就要重生成 | 源和被钉值不一致时启动校验拒绝

## C. 全局注入

- **`global.__X__`** | 编译代码读不到模块，只能从全局拿 | 新模块要在 `server.js` 的注入表加一行 | 忘了加，chunk 里取到 undefined
- **`__SOCRATOPIA_SETTINGS__` / `__SOCRATOPIA_SET__`** | 端点与密钥、角色到模型的映射 | 只读它们，别在 chunk 里直读文件 | 直读文件在打包态路径不对
- **`__MODEL_ROUTER__`** | 任务到档位（weak/kb/strong/premium）的解析器 | 加模型能力时改它 | 绕过它会让计费档位失控

## D. 教学链路

- **L2 window** | 自适应模型的授课窗口构造器 | 决定讲哪页、窗口多长 | 弄错会让模型回讲旧页
- **anchor / `lastTaughtPage`** | 当前讲授页锚点与已验证进度 | 锚点只许前进 | 锚点回退就是"重讲事故"
- **laggingCard** | 概念卡首页落后于锚点超过一页 | 触发降级为纯页码模式 | 不降级模型会服从冻结的游标
- **closing question / 收束问题** | 回复结尾必须点名当前概念的提问 | 概念检测靠它成立 | 结尾写成别的，队列悄无声息地不推进
- **marker / TURN_STATE** | 回复里标记页码与概念完成的注释 | 推进链靠它记进度 | 缺失走派生标记，语义更保守
- **派生标记（derivedMarker）** | 无标记回复按引用页推出的保守标记 | 只在窗口内、且不回退时生效 | 误用时页码会走回头路
- **question rail** | 模型没点名概念时，SSE 尾部补的问句 | 兜住检测 | 不该补时补了会重复问
- **reply backstop** | 1500 字的隐形长度only测量 | 只记日志不改文本 | 当截断用会误删内容
- **citation normalizer** | 引文的唯一解析器，按块工作 | 引文格式问题都改它 | 按行解析会把标题块劈开

## E. 资源与内容

- **asset://** | 生成图落的本地锚 | 前端用 `<img>` 渲染 | 破图会降级成 `[图片: …]` 占位
- **interactive://** | 交互图落的锚，自包含 HTML | 前端在 sandbox iframe 里跑 | 少了 sandbox 就拿到同源
- **`figureOrderGuide`** | 每轮注入的"何时出图"唯一出处 | 改出图时机改它 | `rules/*.md` 只是指针，改那儿无效
- **资料/** | 世界设定的证据档案（原始 HTML + 抽取文本 + 索引） | 运行时读派生卡，不读这些页 | 行尾被转成 CRLF 会让哈希全红
- **种子内容（bundled-content）** | 随包只读的初始世界 | 只读，不是用户数据 | 往里写会在升级时被覆盖
- **role / 角色** | 人设与立绘源 | 角色相关任务的输入 | `agent-task-datasets` 里的 `角色/` 是逐字节重复副本

## F. 测试

- **smoke test** | 模块旁的 `*-smoke-test.js`，独立跑 | 改哪个模块就跑哪个 | 不跑等于没改完
- **exit 2** | smoke test 的"此处跳过" | 门禁按 SKIP 记，不算失败 | 当失败会误判环境问题
- **smoke matrix / gate** | 全量矩阵与 `.next/`+`tools/` 门禁 | 门禁自己跑那两棵树 | 矩阵不覆盖 `.next/`，别以为绿了就全覆盖
- **`node --check` / acorn** | 语法检查与精确错误定位 | 一切 `.js` 改动先过 | `node --check` 的报错位置常偏离真因

## G. 协作动作

- **写域** | 一方有权改的路径集合 | 并发时写域必须不重叠 | 重叠就互相覆盖
- **`out/`** | 协作端交付目录，镜像写域路径 | 逐条比对用 | 写到别处收包时查不到
- **EVIDENCE.md** | 验收命令与输出留痕 | 判真假靠它 | 只写"已通过"等于没验
- **trash.js** | 移进 `tmp/.trash/<batch>/` 的可恢复删除 | 一切删除走它 | 直接 `Remove-Item` 进了回收站也找不回
- **Low IL / Medium 标签** | 沙箱 token 是 Low 完整性，`docs` `outputs` `tools` `resources` 被显式打了 Medium 标签（`win-unpacked` 曾有同样标签，2026-12-08 已删） | 子进程只往 `tmp/` 写，改文档用文件工具；要删/改名 Medium 目录必须提权 `danger-full-access`（`icacls /setintegritylevel` 也改不动） | 当成 ACL 问题反复重试只会浪费时间（是完整性标签）
