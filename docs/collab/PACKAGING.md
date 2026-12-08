# 出包与瘦身（PACKAGING）

给协作端的包必须"瘦、全、可自检"。本页讲怎么做到这三点，以及什么时候该出哪一层。

## 1. 出包前先量

```bash
node tools/build-collab-pack.js --tier l0,l1 --id demo-01           # 预演：只列清单和体积
```

预演不写盘，只看门禁结论。任何一项超限都会红着停下，不会"将就出包"。

## 2. 只带这活需要的

| 任务类型 | 建议层 | 备注 |
|---|---|---|
| 看设计、写文档、审架构 | `l0` + 若干源码文件的 `--include` | 不必成层 |
| 改 `lib/` 逻辑、路由、bundle 补丁 | `l0,l1` | 默认组合 |
| 要真跑测试、要装依赖 | `l0,l2`（L2 自动带上 L1） | 750 MB 量级，含依赖 tar 切片 |
| 内容生产、标注、图片处理 | `l0,l3 <items>` | 不要带 L1 全层 |
| 复现某个打包/渲染问题 | `l0,l1` + 少量 `out/` 截图 | 附现象与复现步骤 |

**默认不带的东西**（写死在排除表里）：`node_modules`、`.git`、`outputs/`、`tmp/`、`win-unpacked/`（已删，排除规则留着）、`release*/`（含 `release/win-unpacked/`）、`_asar_extracted/`、各类 agent 配置目录。发布树要带走时**手工整包发**，不要指望打包器带——它是几百 MB 的二进制树，不是源码。

**默认要带的但已被剔掉的**：`resources/settings.json`、`resources/set.json` 含活密钥，换成 `settings.example.json` / `set.example.json`，密钥位写成 `<REDACTED>`。协作端照字段结构填自己的 key 即可。

## 3. 三条瘦身尺度

1. **不剔源码**。`lib/`、`tools/`、处理过的 `.next` 产物都要在；剔掉的是可再生产物（`node_modules`、缓存、构建输出）。
2. **剔生成物要成对剔**。`assets/*.map`、`.next/**/*.map`、`*.pyc`、`__pycache__` 一起剔；只剔一半会让 `node --check` 过的文件找不到来源。
3. **资源按"这一活要不要"剔**。41 张 2250×2250 角色图共 75 MB，做逻辑活时全带毫无意义；做角色相关活时按 `--include 角色/<名>` 单独带。

## 4. 依赖怎么前置声明

协作环境默认断网，`npm install` 大概率跑不起来。所以：

- 需要第三方包的活，**根 `package.json` 的 devDependencies 就是声明**，任务书开头必须原文列出（例：`acorn`，用于精确定位语法错误；`asar`，用于解包）。不写清楚就是等着返工。
- 能靠仓库已带的 `node_modules` 里的东西（`acorn` 就在根 `node_modules/acorn`）就不必声明，但要在任务书里指出路径。
- 纯标准库能做的，一律不引入依赖；打包器本身、`verify.js` 都是零依赖，照这个标准来。
- 真要装包，走"申请开网"：任务书写明包名、版本、用途，本机决定是开网还是改成交付静态分析。

## 5. 大数据要给 Schema 和口径

超过 500 MB 数据或超过 50 份文档集，包里必须附：

- `SCHEMA.md`：字段说明、单位、枚举值、空值语义；
- `INDEX.md`：目录索引或清单，带每条的一句话用途；
- 明确的**统计口径**：抽样还是全量，抽样比例与随机种子。

`agent-task-datasets/` 与 `资料/` 已有索引的沿用，缺的补。

## 6. 出包与收包

```bash
node tools/build-collab-pack.js --tier l0,l1 --id demo-01 --write    # 过门禁出包
node tools/build-collab-pack.js --verify tmp/collab-packs/demo-01    # 收包复验
```

包内固定生成 `HANDOFF.md`（协作端入口）、`MANIFEST.json`（逐文件哈希与体积）、`CHECKSUMS.sha256`、`BUILD-REPORT.md`（门禁结论与取舍）、`verify.js`（协作端自检）。

`MANIFEST.json` 里每个文件带 `sha256`；`verify.js` 会逐条比对，并扫描明文密钥、体积上限。

## 7. 清理

包在 `tmp/collab-packs/<id>/`，`tmp/` 已被 gitignore。交付后按 `EVIDENCE.md` 的清理节用 `node tools/trash.js` 收拾，不要 `Remove-Item`。
