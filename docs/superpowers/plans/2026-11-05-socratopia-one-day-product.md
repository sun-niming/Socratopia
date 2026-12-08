# Socratopia One-Day Classroom-First Product Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 12 小时时间盒内，把现有 Electron + React 工程收敛为课堂核心、二次元伙伴吸睛、四入口轻量操作的可运行 Windows 产品，并同步完成四迭代文档、测试证据、TAPD 回读与结课交付。

**Architecture:** 以 `outputs/socratopia-reproduction-react/app/` 为唯一实施主线，复用 typed preload IPC、Zod/JSON Repository、137 条既有测试与历史交付材料，不重写根目录打包运行时。渲染层只消费视图模型和 `window.socratopia`；主进程新增课堂、笔记、语音与导出适配器，密钥和本地语音参数不进入渲染层。四迭代按“需求与骨架 → 课堂与伙伴 → 学习闭环 → 测试与交付”顺序落代码和回填证据。

**Tech Stack:** Electron 33.3.1、React 18.3.1、TypeScript 5.7.2、Vite 5、Zustand、Zod、Vitest、Testing Library、Playwright、Electron Builder、现有 GPT-SoVITS 语音目录、TAPD Open API。

## Global Constraints

- 课堂是唯一核心，默认路由保持 `/classroom`；一级入口只能显示“课堂、复习、伙伴、我的”。
- 采用 C-2 暖白纸感；课堂单栏、无常驻右栏、无大立绘、无剧情推进、无游戏化数值；课堂头像固定 32 px，完整形象只在伙伴页。
- 课堂唯一主动作是“发送”；追问示例只填入草稿，不直接发送；Enter 发送、Shift+Enter 换行，中文输入法组合期间不发送。
- 课堂、笔记和闪卡共用“教材 → 日期 → 课堂记录”的 `ContextIndex`，不得实现三套树。
- 笔记固定包含回顾、核心概念、论证链、未决问题、教材/课堂定位、用户表达、关联闪卡和下次继续；内容只能来自真实课堂，不得补写未发生的对话。
- 闪卡一屏一张，未翻面不显示评价；四档为“忘记、模糊、记得、熟练”，支持空格和数字键 1–4，已提交评价持久化。
- 伙伴页提供形象、定位、选为引导者、声音试听、停止与三档语速；语音失败不影响文字课堂。
- 所有文件、网络、语音与 PDF 能力经主进程 IPC；渲染层不得读取密钥、模型权重、参考音频路径或任意文件路径。
- 界面不得出现 SSE、HTTP、Token、seq、timeout、接口地址、状态码、模型名或堆栈；保留安全 Markdown 边界，不引入原始 HTML 注入。
- 新增或变更持久字段必须同步 `domain.ts`、`entities.ts`、迁移和 `schema-contract.test.ts`；数据版本从 2 升至 3，旧数据只增补字段，不覆盖正文。
- 不还原用户现有未提交改动，不顺手格式化打包 bundle，不修改 `resources/settings.json`、`resources/set.json` 或真实用户数据。
- 开发数据固定放入工作区 `tmp/one-day-data/`；测试使用 fixture/mock。真实 LLM 调用可能计费，先报单价、调用次数和预估总额并取得确认；未确认前只做本地 mock 验收。
- TTS 真机先合成 1 条固定短句，确认服务、声音和成本后再做 3 条小样；不得自动扩大批次。
- 不新增第五迭代、不建移动端原生应用、不做云同步、不做无关重构、不新增运行时依赖。
- 12 小时砍项线：第 8 小时冻结功能；P0 主链优先于 PDF 美化、次要统计、群聊和高级情绪。未实测的能力必须写“未验证”，不得写“已通过”。
- 当前基线（2026-11-05 实测）：`npm run typecheck` 退出码 0；21 个 Vitest 文件、137 条测试通过。该结果只覆盖旧功能。

## One-Day Timebox and Release Gates

| 相对时间 | 迭代 | 任务 | 可验收增量 |
|---|---|---|---|
| T+00:00–00:30 | 基线 | Task 0 | 隔离数据、基线日志、范围冻结 |
| T+00:30–02:00 | 迭代一 | Task 1–2 | 四入口、暖白令牌、共用课程目录 |
| T+02:00–05:00 | 迭代二 | Task 3–4 | 真实课堂回复链、伙伴选择与 TTS |
| T+05:00–08:00 | 迭代三 | Task 5–7 | 结构化笔记、单卡复习、三步建课与导出 |
| T+08:00–09:30 | 迭代四 | Task 8 | 全门禁、E2E、布局与可访问性 |
| T+09:30–10:30 | 迭代四 | Task 9–10 | 四迭代文档、完整开发文档、TAPD 回读 |
| T+10:30–12:00 | 迭代四 | Task 11 | Windows 包、源码包、PPT、演示与交付清单 |

发布分两级：

1. **可运行评审版**：mock/fixture 下全部功能与门禁通过，安装包可启动；真实 LLM/TTS 未配置或未验收时，发布说明必须采用此名称。
2. **完整验收版**：在评审版基础上，经用户确认成本后完成 1 轮真实课堂回复、1 次笔记生成和 1 条真实 TTS 试听，结果与限制写入证据。

## File Structure

- `app/src/renderer/src/app/`：四入口路由与应用外壳；保留旧路由深链但不显示为一级按钮。
- `app/src/renderer/src/features/course-index/`：教材/课堂分组、搜索和共用索引。
- `app/src/renderer/src/features/classroom/`：课堂视图、草稿、发送与重试；不直接访问网络。
- `app/src/renderer/src/features/notes/`：笔记视图模型、章节和课堂回跳。
- `app/src/renderer/src/features/review/`：单卡复习与四档调度。
- `app/src/renderer/src/features/companions/`：伙伴卡、选择、声音试听与停止。
- `app/src/main/services/`：OpenAI 兼容课堂/笔记适配器、GPT-SoVITS 适配器、Markdown/PDF 导出。
- `app/src/shared/contracts/ipc.ts`：渲染层与主进程唯一接口。
- `app/src/shared/types/domain.ts`、`app/src/shared/schemas/entities.ts`：v3 领域类型、持久化校验与迁移。
- `app/tests/unit/`、`app/tests/e2e/`：白盒、组件和黑盒证据。
- `outputs/socratopia-reproduction-react/iteration-1-tapd/` 至 `iteration-4-tapd/`：在原文件上更新，不创建“迭代五”。
- `outputs/socratopia-reproduction-react/交付包/`：更新五类结课交付物与真实证据。

---

### Task 0: 冻结基线并隔离一天开发数据

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/docs/evidence/one-day/baseline.txt`
- Create: `tmp/one-day-data/.gitkeep`
- Modify: `outputs/socratopia-reproduction-react/app/scripts/run-gate-logs.mjs:16`

**Interfaces:**
- Consumes: 现有 `npm run typecheck`、`npm test`。
- Produces: 后续所有门禁写入 `app/docs/evidence/one-day/gate-logs/`；运行数据只写 `tmp/one-day-data/`。

- [ ] **Step 1: 记录已核实的基线，不复制历史结论**

Run: `cd outputs/socratopia-reproduction-react/app && mkdir -p docs/evidence/one-day && npm run typecheck && npm test -- --run | tee docs/evidence/one-day/baseline.txt`
Expected: 类型检查退出码 0；`Test Files 21 passed`、`Tests 137 passed` 或随后明确记录的新基线。

- [ ] **Step 2: 把证据目录改为本次发布目录**

```js
const outDir = path.join(process.cwd(), 'docs', 'evidence', 'one-day', 'gate-logs');
```

- [ ] **Step 3: 验证隔离启动，不接触真实用户数据**

Run: `cd outputs/socratopia-reproduction-react/app && SOCRATOPIA_REPRO_DATA_DIR="$PWD/../../../tmp/one-day-data" SOCRATOPIA_FIXTURE=db.normal.json npm run build`
Expected: 构建退出码 0；运行测试与截图时继续使用同一隔离目录。不要在此步骤留下 dev server。

- [ ] **Step 4: 提交基线变更**

```bash
git add -f outputs/socratopia-reproduction-react/app/scripts/run-gate-logs.mjs outputs/socratopia-reproduction-react/app/docs/evidence/one-day/baseline.txt
git commit -m "Record one-day product baseline"
```

### Task 1: 迭代一——暖白设计系统与四个一级入口

**Files:**
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/shared/styles/tokens.css`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/shared/styles/global.css`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/app/routes-table.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/app/ConversationSidebar.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/app/App.tsx`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/routes/ReviewPage.tsx`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/app-shell.test.tsx`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/routes-table.test.ts`

**Interfaces:**
- Consumes: `ALL_ROUTES`、`DEFAULT_ROUTE`。
- Produces: `PRIMARY_ROUTES: readonly RouteEntry[]`，严格为 `/classroom`、`/review`、`/companions`、`/account`；旧 `ALL_ROUTES` 仍供深链与命令面板使用。

- [ ] **Step 1: 写四入口与主题令牌的失败测试**

```tsx
it('一级导航只有课堂、复习、伙伴、我的', async () => {
  renderShell('/classroom');
  const nav = await screen.findByTestId('primary-nav');
  expect(within(nav).getAllByRole('link')).toHaveLength(4);
  expect(within(nav).getAllByRole('link').map((node) => node.textContent))
    .toEqual(['课堂', '复习', '伙伴', '我的']);
});
```

```ts
it('主入口顺序固定，旧路由仍可深链', () => {
  expect(PRIMARY_ROUTES.map((route) => route.path))
    .toEqual(['/classroom', '/review', '/companions', '/account']);
  expect(ALL_ROUTES.some((route) => route.path === '/textbooks')).toBe(true);
});
```

- [ ] **Step 2: 运行测试确认旧导航不满足新契约**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/app-shell.test.tsx tests/unit/routes-table.test.ts`
Expected: FAIL，旧导航渲染 14 个链接且不存在 `/review`。

- [ ] **Step 3: 实现主路由子集与复习路由**

```ts
export const PRIMARY_ROUTES: readonly RouteEntry[] = [
  findRoute('/classroom')!,
  findRoute('/review')!,
  findRoute('/companions')!,
  findRoute('/account')!,
];
```

`routes-table.ts` 将复习条目的 `label` 和 `title` 设为“复习”、`section` 设为 `study`；`ConversationSidebar.tsx` 只遍历 `PRIMARY_ROUTES`，每项直接是 `NavLink`，不再渲染分区子链接；`App.tsx` 增加 `<Route path="/review" element={<ReviewPage />} />`。侧栏页脚删除“学习工作台”。

- [ ] **Step 4: 写入已评审的 C-2 令牌和响应式尺寸**

```css
:root {
  --surface-canvas: #FAF8F3;
  --surface-sidebar: #F5F1EA;
  --surface-panel: #FFFDFA;
  --surface-sunken: #F0E9DF;
  --text-primary: #38332E;
  --text-secondary: #82776B;
  --border: #E5DDD2;
  --accent: #66584D;
  --accent-soft: #E9E1D6;
  --color-danger: #9A5048;
  --color-success: #4F705D;
  --sidebar-width: 152px;
  --sidebar-width-collapsed: 64px;
  --page-max-width: 880px;
}
@media (max-width: 767px) {
  .app-shell__nav { position: fixed; inset: auto 0 0; display: grid; grid-template-columns: repeat(4, 1fr); }
  .app-shell__main { padding: 16px 16px calc(80px + env(safe-area-inset-bottom)); }
}
```

同步更新旧别名 `--color-*`，避免其他页面回退到 navy/gold；普通卡片只用细边框，阴影只用于抽屉和弹窗。

- [ ] **Step 5: 运行组件测试和文案检查**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/app-shell.test.tsx tests/unit/routes-table.test.ts && npm run check:copy`
Expected: 两个测试文件 PASS；文案扫描退出码 0。

- [ ] **Step 6: 提交迭代一骨架**

```bash
git add -f outputs/socratopia-reproduction-react/app/src/renderer/src/app outputs/socratopia-reproduction-react/app/src/renderer/src/shared/styles outputs/socratopia-reproduction-react/app/src/renderer/src/routes/ReviewPage.tsx outputs/socratopia-reproduction-react/app/tests/unit/app-shell.test.tsx outputs/socratopia-reproduction-react/app/tests/unit/routes-table.test.ts
git commit -m "Simplify navigation around classroom and review"
```

### Task 2: 迭代一——教材、日期、课堂记录共用索引

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/course-index/build-context-index.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/course-index/ContextIndex.tsx`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/course-index/course-index.css`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/classroom/ClassroomSessionList.tsx`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/context-index.test.tsx`

**Interfaces:**
- Consumes: `ConversationSession[]`、`Textbook[]`。
- Produces: `buildContextIndex(sessions, textbooks): CourseBookGroup[]`；`ContextIndex({ groups, selectedId, onSelect, onOpenAll })`。

```ts
export interface CourseIndexItem { sessionId: string; title: string; dateLabel: string; }
export interface CourseBookGroup { textbookId: string; title: string; items: CourseIndexItem[]; }
```

- [ ] **Step 1: 写分组、排序、教材缺失与搜索测试**

```ts
const groups = buildContextIndex([SESSION_LATER, SESSION_EARLIER], [TEXTBOOK]);
expect(groups[0]?.title).toBe('《斐多篇》');
expect(groups[0]?.items.map((item) => item.sessionId)).toEqual(['ses-new', 'ses-old']);
expect(buildContextIndex([ORPHAN_SESSION], [])[0]?.title).toBe('未指定教材');
```

组件测试固定搜索“没有结果”，断言“没有找到相关课程，换个教材名或伙伴名试试。”，并断言当前项带 `aria-current="true"` 和 3 px 左标识线类名。

- [ ] **Step 2: 运行测试确认模块尚不存在**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/context-index.test.tsx`
Expected: FAIL，无法解析 `build-context-index`。

- [ ] **Step 3: 实现纯分组函数**

```ts
export function buildContextIndex(
  sessions: ConversationSession[],
  textbooks: Textbook[],
): CourseBookGroup[] {
  const titles = new Map(textbooks.map((book) => [book.id, book.title]));
  const groups = new Map<string, CourseBookGroup>();
  for (const session of [...sessions].sort((a, b) => b.startedAt.localeCompare(a.startedAt))) {
    const group = groups.get(session.textbookId) ?? {
      textbookId: session.textbookId,
      title: titles.has(session.textbookId) ? `《${titles.get(session.textbookId)}》` : '未指定教材',
      items: [],
    };
    group.items.push({
      sessionId: session.id,
      title: session.title,
      dateLabel: session.startedAt.slice(0, 10),
    });
    groups.set(session.textbookId, group);
  }
  return [...groups.values()];
}
```

- [ ] **Step 4: 实现可访问的树形索引**

`ContextIndex` 使用 `<nav aria-label="课程目录">`、教材 `<button aria-expanded>`、记录 `<button aria-current>`；默认仅展开含 `selectedId` 的教材，其他教材折叠，每教材先显示 5 条。搜索同时匹配教材名、课程标题；`onOpenAll` 进入“我的 → 内容管理”，不暴露 ID。进行中课堂默认收起索引，历史/笔记/闪卡默认展开；小于 1024 px 时用 `Drawer`。

- [ ] **Step 5: 在课堂替换平铺列表并回归**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/context-index.test.tsx tests/unit/classroom-messages.test.tsx`
Expected: 新索引测试 PASS；既有消息测试无回归，旧“接入中”断言在 Task 3 才更新。

- [ ] **Step 6: 提交共用索引**

```bash
git add -f outputs/socratopia-reproduction-react/app/src/renderer/src/features/course-index outputs/socratopia-reproduction-react/app/src/renderer/src/features/classroom/ClassroomSessionList.tsx outputs/socratopia-reproduction-react/app/tests/unit/context-index.test.tsx
git commit -m "Add shared textbook and lesson index"
```

### Task 3: 迭代二——单栏课堂与真实伙伴回复适配器

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/src/main/services/tutor-service.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/classroom/useTutor.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/classroom/MessageTurn.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/contracts/ipc.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/preload/index.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/main/ipc/handlers.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/routes/ClassroomPage.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/classroom/ClassroomChat.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/types/domain.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/schemas/entities.ts`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/tutor-service.test.ts`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/classroom-messages.test.tsx`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/mock-bridge.ts`

**Interfaces:**
- Consumes: 当前会话、教材、伙伴快照、`sendMessage()`。
- Produces:

```ts
export interface TutorRequest {
  clientTurnId: string;
  sessionId: string;
  textbook: { title: string; fileRef: string };
  companion: { id: string; name: string; personaMarkdown: string };
  history: Array<{ role: 'user' | 'companion'; content: string }>;
}
export interface TutorReply { clientTurnId: string; content: string; }
replyToLesson(request: TutorRequest): Promise<IpcResult<TutorReply>>;
cancelTutorReply(request: { clientTurnId: string }): Promise<IpcResult<{ cancelled: boolean }>>;
```

`ClassroomMessage` 增加可选 `clientTurnId: string`；schema 同步允许该字段。生产只向 `${SOCRATOPIA_LLM_BASE_URL}/chat/completions` 发请求，`SOCRATOPIA_LLM_BASE_URL` 已包含 `/v1`；密钥只读 `SOCRATOPIA_LLM_API_KEY`，模型只读 `SOCRATOPIA_LLM_MODEL`。

- [ ] **Step 1: 写提示词、错误脱敏与空响应失败测试**

```ts
const request = buildChatCompletionBody(TUTOR_REQUEST);
expect(request.messages[0].content).toContain('苏格拉底式追问');
expect(request.messages[0].content).toContain('不得编造教材原文');
expect(request.messages.at(-1)).toEqual({ role: 'user', content: '什么是美德？' });
expect(() => parseChatCompletion({ choices: [{ message: { content: '' } }] }, 'turn-1'))
  .toThrow('伙伴没有返回内容');
expect(publicTutorError(new Error('HTTP 401 https://secret.example token=abc')))
  .toBe('课堂服务暂时没有准备好，请稍后重试。');
```

组件测试 mock `replyToLesson` 返回“我们先检查你说的美德指什么。”，断言用户消息和伙伴消息各写入一次；重复 `clientTurnId` 不重复写伙伴消息。

- [ ] **Step 2: 运行测试确认真实回复接口不存在**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/tutor-service.test.ts tests/unit/classroom-messages.test.tsx`
Expected: FAIL，`replyToLesson` 不在桥接契约中。

- [ ] **Step 3: 实现主进程请求构造与响应解析**

```ts
export function buildChatCompletionBody(input: TutorRequest) {
  return {
    model: process.env.SOCRATOPIA_LLM_MODEL,
    stream: false,
    messages: [
      { role: 'system', content: `你是${input.companion.name}，采用苏格拉底式追问。依据给定教材与课堂内容，不得编造教材原文；每次最多提出一个关键问题。\n伙伴设定：${input.companion.personaMarkdown}\n教材：${input.textbook.title}` },
      ...input.history.slice(-16).map((message) => ({
        role: message.role === 'companion' ? 'assistant' : 'user',
        content: message.content,
      })),
    ],
  };
}
export function parseChatCompletion(value: unknown, clientTurnId: string): TutorReply {
  const content = (value as { choices?: Array<{ message?: { content?: unknown } }> })
    .choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('伙伴没有返回内容');
  return { clientTurnId, content: content.trim() };
}
export function publicTutorError(_error: unknown): string {
  return '课堂服务暂时没有准备好，请稍后重试。';
}
```

网络实现使用 `fetch`、30 秒总超时和统一 `IpcResult`；主进程以 `Map<clientTurnId, AbortController>` 登记请求，`cancelTutorReply()` 调用对应 controller 的 `abort()` 并删除登记。原始错误只写主进程日志且不包含请求正文或 Authorization。未配置三项环境变量时返回 `IO_FAILED` 和用户可读消息，不生成假回答。

- [ ] **Step 4: 接通 IPC 与课堂发送顺序**

`useTutor.ask()` 严格按“保存用户消息 → 请求回复 → 保存伙伴消息”执行；伙伴消息携带同一 `clientTurnId`。写伙伴回复前调用 `inScope()` 检查该标识是否已存在，存在则直接返回。请求失败保留用户消息和已显示正文，输入区显示“重试”，不自动反复请求。等待期间显示次按钮“停止”，点击调用 `cancelTutorReply()`；取消后不写伙伴消息、不清空用户消息，并恢复可发送状态。

- [ ] **Step 5: 收敛课堂为单栏并保护中文输入**

`ClassroomPage` 删除 Hero、双按钮和“伙伴回复正在接入中”；`ClassroomChat` 删除占位伙伴气泡。`MessageTurn` 对伙伴发言渲染 32 px 头像与名字，用户消息无头像；追问 chips 固定为“换个例子、我没听懂、继续追问”，点击只调用 `onDraftChange()`。发送按钮在 `sending || !draft.trim()` 时禁用。

```tsx
onKeyDown={(event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
    event.preventDefault();
    onSend();
  }
}}
```

- [ ] **Step 6: 跑课堂白盒与组件回归**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/tutor-service.test.ts tests/unit/classroom-messages.test.tsx tests/unit/schema-contract.test.ts && npm run typecheck`
Expected: 全部 PASS；无真实网络请求发生。

- [ ] **Step 7: 提交课堂主链**

```bash
git add -f outputs/socratopia-reproduction-react/app/src/main/services/tutor-service.ts outputs/socratopia-reproduction-react/app/src/main/ipc/handlers.ts outputs/socratopia-reproduction-react/app/src/preload/index.ts outputs/socratopia-reproduction-react/app/src/shared outputs/socratopia-reproduction-react/app/src/renderer/src/features/classroom outputs/socratopia-reproduction-react/app/src/renderer/src/routes/ClassroomPage.tsx outputs/socratopia-reproduction-react/app/tests/unit/tutor-service.test.ts outputs/socratopia-reproduction-react/app/tests/unit/classroom-messages.test.tsx outputs/socratopia-reproduction-react/app/tests/unit/mock-bridge.ts
git commit -m "Connect classroom replies through a typed tutor adapter"
```

### Task 4: 迭代二——二次元伙伴、选择、TTS 试听与取消

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/src/main/services/voice-service.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/companions/CompanionCard.tsx`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/companions/VoicePreview.tsx`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/companions/useVoicePreview.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/companions/companion-assets.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/public/companions/`（从 `outputs/socratopia-frontend-pack/resources/mock/portraits/` 复制并保留来源说明）
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/routes/CompanionsPage.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/types/domain.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/schemas/entities.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/contracts/ipc.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/preload/index.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/main/ipc/handlers.ts`
- Modify: `outputs/socratopia-reproduction-react/app/package.json`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/voice-preview.test.tsx`

**Interfaces:**
- Consumes: `WorldCompanion.avatarAssetId`、`voiceRate`，现有 `resources/server/public/voice-catalog.json`。
- Produces:

```ts
export interface VoicePreviewRequest { requestId: string; text: string; voiceId: string; speed: 1 | 1.2 | 1.4; }
export interface VoicePreviewResult { requestId: string; mime: 'audio/wav'; wavBase64: string; }
previewVoice(request: VoicePreviewRequest): Promise<IpcResult<VoicePreviewResult>>;
cancelVoicePreview(request: { requestId: string }): Promise<IpcResult<{ cancelled: boolean }>>;
```

`WorldCompanion` 增加可选 `voiceId`；`CompanionCard` 只发选择事件，`VoicePreview` 独占一个 `HTMLAudioElement` 和一个 `AbortController`。

- [ ] **Step 1: 写单任务、停止与失败降级测试**

```tsx
it('试听后可停止，切换伙伴会停止旧音频', async () => {
  const user = userEvent.setup();
  renderVoicePreview();
  await user.click(screen.getByRole('button', { name: '试听' }));
  expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '停止' }));
  expect(mockAudioPause).toHaveBeenCalledTimes(1);
});
```

另测 `previewVoice` 失败时显示“暂时无法朗读，文字学习不受影响。”，且“选为引导者”仍可点击；请求体断言传参不含 `ref_audio_path`、`gpt_model_name`、`sovits_model_name`。

- [ ] **Step 2: 运行测试确认语音接口不存在**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/voice-preview.test.tsx`
Expected: FAIL，`previewVoice` 与 `VoicePreview` 尚不存在。

- [ ] **Step 3: 实现主进程语音白名单与合成**

主进程从打包资源或开发环境 `SOCRATOPIA_VOICE_CATALOG` 读取同一份 `voice-catalog.json`，仅接受目录内 `voiceId`。服务层解析默认参考并构造现有 GPT-SoVITS 请求体，POST 到 `SOCRATOPIA_TTS_URL`（默认 `http://127.0.0.1:8000/tts`），限制 `text.trim()` 为 1–160 字、`speed` 只能为 1/1.2/1.4。响应必须 `Content-Type` 包含 `audio/`，大小不超过 8 MiB；渲染层只收到 base64 WAV。

```ts
const body = {
  version: voice.version,
  gpt_model_name: voice.gptModelName,
  sovits_model_name: voice.sovitsModelName,
  ref_audio_path: reference.audioPath,
  prompt_text: reference.promptText,
  prompt_text_lang: reference.promptLanguage || '中文',
  text: request.text.trim(),
  text_lang: '中英混合',
  speed_facter: request.speed,
  media_type: 'wav',
};
```

上述字段只能存在于 `voice-service.ts`。原始路径、端点和错误不返回渲染层。主进程以 `Map<requestId, AbortController>` 登记合成请求，`cancelVoicePreview()` 中断对应 fetch；同一伙伴发起新 requestId 前先取消旧 requestId。`package.json` 的 `extraResources` 增加由 `resources/server/public/voice-catalog.json` 复制来的 `voice-catalog.json`，构建脚本只复制、不手改目录内容。

- [ ] **Step 4: 实现伙伴卡与立即选择**

伙伴页默认显示当前世界的实例卡，技术性的模板管理收进“管理人物”次级入口。卡面只显示形象、名字、一句定位和“查看伙伴”；详情主按钮调用 `onSelect(companion.id)`，把 `socratopia.ui.guideId` 写入 localStorage，并更新新建课堂默认值。已选择显示“当前引导者”，无额外保存按钮。头像映射以 `avatarAssetId` 为键，缺图显示名字首字，课堂仍只使用 32 px 小图。

- [ ] **Step 5: 实现播放取消与三档语速**

```ts
const stop = useCallback(() => {
  const requestId = requestIdRef.current;
  if (requestId) void window.socratopia.cancelVoicePreview({ requestId });
  controllerRef.current?.abort();
  audioRef.current?.pause();
  if (audioRef.current) audioRef.current.currentTime = 0;
  setPlaying(false);
}, []);
useEffect(() => stop, [companionId, stop]);
```

按钮在“试听/停止”间切换；语速只显示“慢一点、标准、快一点”，映射 `1/1.2/1.4` 并通过既有伙伴更新方法持久化 `voiceRate`。试听文本固定为“我们先说说，你今天最想弄明白的一个问题是什么？”。

- [ ] **Step 6: 跑伙伴与契约测试**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/voice-preview.test.tsx tests/unit/companions-page.test.tsx tests/unit/schema-contract.test.ts && npm run typecheck`
Expected: 全部 PASS；测试只使用 mock WAV，不启动 GPT-SoVITS。

- [ ] **Step 7: 提交伙伴与语音**

```bash
git add -f outputs/socratopia-reproduction-react/app/src/main/services/voice-service.ts outputs/socratopia-reproduction-react/app/src/renderer/src/features/companions outputs/socratopia-reproduction-react/app/src/renderer/src/routes/CompanionsPage.tsx outputs/socratopia-reproduction-react/app/src/renderer/public/companions outputs/socratopia-reproduction-react/app/src/shared outputs/socratopia-reproduction-react/app/src/preload/index.ts outputs/socratopia-reproduction-react/app/src/main/ipc/handlers.ts outputs/socratopia-reproduction-react/app/package.json outputs/socratopia-reproduction-react/app/tests/unit/voice-preview.test.tsx
git commit -m "Unify companion selection and voice preview"
```

### Task 5: 迭代三——结构化课后笔记、真实生成与双格式导出

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/src/main/services/notes-service.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/main/services/export-service.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/notes/NoteSection.tsx`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/notes/useLessonNotes.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/types/domain.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/schemas/entities.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/main/repositories/json-repository.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/contracts/ipc.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/preload/index.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/main/ipc/handlers.ts`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/lesson-notes.test.ts`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/json-repository.test.ts`

**Interfaces:**
- Consumes: `TutorRequest` 同一 LLM 配置、当前课堂消息。
- Produces:

```ts
export type NoteSectionKind = 'recall' | 'quickReview' | 'concepts' | 'argument' | 'openQuestions' | 'citations' | 'learnerWords' | 'flashcards' | 'next';
export interface LessonNote extends EntityMeta { sessionId: string; title: string; sections: Array<{ id: string; kind: NoteSectionKind; heading: string; body: string; messageIds: string[] }>; annotation: string; }
generateLessonNotes(request: { sessionId: string }): Promise<IpcResult<LessonNote>>;
exportLessonNote(request: { sessionId: string; format: 'markdown' | 'pdf' }): Promise<IpcResult<{ filePath: string }>>;
```

新增 `lessonNotes` 集合；`SCHEMA_VERSION = 3`。笔记正文的每个 `messageIds` 必须存在于本课堂，防止生成内容脱离记录。

- [ ] **Step 1: 写结构校验、迁移与引用拒绝测试**

```ts
expect(() => parseLessonNotePayload(VALID_PAYLOAD, ['msg-1'], 'ses-1')).not.toThrow();
expect(() => parseLessonNotePayload({ ...VALID_PAYLOAD, sections: [
  { id: 's1', kind: 'recall', heading: '回顾', body: '未发生的讨论', messageIds: ['msg-other'] },
] }, ['msg-1'], 'ses-1')).toThrow('引用了其他课堂的消息');
```

迁移测试加载 v2 fixture，断言原消息正文逐字不变、`lessonNotes=[]`、闪卡获得 `dueAt/lastRating/reviewCount` 默认值、版本为 3。

- [ ] **Step 2: 运行测试确认 v3 和笔记服务不存在**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/lesson-notes.test.ts tests/unit/json-repository.test.ts`
Expected: FAIL，`lessonNotes` 不在集合中且解析函数不存在。

- [ ] **Step 3: 实现结构化解析与课堂归属校验**

```ts
export function parseLessonNotePayload(
  value: unknown,
  allowedMessageIds: string[],
  sessionId: string,
): Omit<LessonNote, keyof EntityMeta> {
  const candidate = value as Omit<LessonNote, keyof EntityMeta>;
  const allowed = new Set(allowedMessageIds);
  const required: NoteSectionKind[] = ['recall', 'quickReview', 'concepts', 'argument', 'openQuestions', 'citations', 'learnerWords', 'flashcards', 'next'];
  for (const kind of required) {
    if (!candidate.sections?.some((section) => section.kind === kind && section.body.trim())) {
      throw new Error(`笔记缺少章节：${kind}`);
    }
  }
  for (const section of candidate.sections) {
    if (section.messageIds.some((id) => !allowed.has(id))) throw new Error('引用了其他课堂的消息');
  }
  return { ...candidate, sessionId };
}
```

实际实现用 Zod 限制每章正文不超过 12000 字、`messageIds` 不超过 100 个；LLM 请求 `response_format: { type: 'json_object' }`，输入只含当前会话及教材/伙伴上下文。生成失败时保留旧笔记，不清空页面。

- [ ] **Step 4: 实现无模型时的诚实本地整理**

未配置 LLM 时，不伪造概念总结：以“本课课堂记录整理”为标题，`learnerWords` 摘录真实用户消息，`openQuestions` 标为“尚未生成概念总结，可配置课堂服务后重新整理”，其他章节仅引用真实消息。UI 明确显示“课堂记录整理”，不得显示“智能笔记已完成”。

- [ ] **Step 5: 实现章节化笔记与导出**

笔记首屏顺序为一句话回顾、3–5 条三十秒要点、核心概念、论证链、仍有断口、教材/课堂引文、你的表达、关联闪卡、下次继续。点击引文跳 `/classroom?session=<id>&message=<messageId>` 并高亮对应 `data-testid="message-<sequence>"`；“复习这一课”跳 `/review?session=<id>&mode=cards`。

Markdown 由主进程用固定标题顺序拼接；PDF 使用 Electron `webContents.printToPDF({ printBackground: true })`，输出目录由系统保存对话框决定，渲染层不传任意路径。导出包含标题、日期、教材和用户批注，不含内部 ID。

- [ ] **Step 6: 运行笔记、迁移与类型测试**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/lesson-notes.test.ts tests/unit/json-repository.test.ts tests/unit/schema-contract.test.ts && npm run typecheck`
Expected: 全部 PASS；v2 数据保留正文，未知更高版本仍拒绝写入。

- [ ] **Step 7: 提交笔记闭环**

```bash
git add -f outputs/socratopia-reproduction-react/app/src/main/services/notes-service.ts outputs/socratopia-reproduction-react/app/src/main/services/export-service.ts outputs/socratopia-reproduction-react/app/src/main/repositories/json-repository.ts outputs/socratopia-reproduction-react/app/src/main/ipc/handlers.ts outputs/socratopia-reproduction-react/app/src/preload/index.ts outputs/socratopia-reproduction-react/app/src/shared outputs/socratopia-reproduction-react/app/src/renderer/src/features/notes outputs/socratopia-reproduction-react/app/tests/unit/lesson-notes.test.ts outputs/socratopia-reproduction-react/app/tests/unit/json-repository.test.ts
git commit -m "Add grounded lesson notes and export"
```

### Task 6: 迭代三——复习聚合页、单卡与四档持久化调度

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/review/next-review.ts`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/review/ReviewSession.tsx`
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/review/useReviewQueue.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/routes/ReviewPage.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/routes/FlashcardsPage.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/flashcards/useFlashcards.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/types/domain.ts`
- Modify: `outputs/socratopia-reproduction-react/app/src/shared/schemas/entities.ts`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/review-session.test.tsx`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/flashcards-mastery.test.tsx`

**Interfaces:**
- Consumes: `Flashcard`、`ContextIndex`、`LessonNote`。
- Produces:

```ts
export type ReviewRating = 'forgot' | 'vague' | 'remembered' | 'mastered';
export function nextReview(card: Flashcard, rating: ReviewRating, now: Date): Flashcard;
rateCard(card: Flashcard, rating: ReviewRating): Promise<boolean>;
```

`Flashcard` 新增 `dueAt: string`、`lastRating?: ReviewRating`、`reviewCount: number`。间隔固定为忘记 10 分钟、模糊 1 天、记得 3 天、熟练 7 天；掌握度映射依次 `learning/learning/mastered/mastered`。

- [ ] **Step 1: 写四档间隔、单卡和键盘失败测试**

```ts
const rated = nextReview(CARD, 'remembered', new Date('2026-11-05T00:00:00.000Z'));
expect(rated.dueAt).toBe('2026-11-08T00:00:00.000Z');
expect(rated.mastery).toBe('mastered');
expect(rated.reviewCount).toBe(CARD.reviewCount + 1);
```

组件测试：初始只出现一张正面且无“忘记/模糊/记得/熟练”；按空格显示答案；按 `2` 写入 `vague` 并进入下一张；从 `?session=ses-0001&mode=cards` 进入时其他课堂卡片不出现。

- [ ] **Step 2: 运行测试确认旧两档交互不满足契约**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/review-session.test.tsx tests/unit/flashcards-mastery.test.tsx`
Expected: FAIL，旧页面同时渲染多张卡且只有推进/回落。

- [ ] **Step 3: 实现纯调度函数**

```ts
const MINUTES: Record<ReviewRating, number> = { forgot: 10, vague: 1440, remembered: 4320, mastered: 10080 };
export function nextReview(card: Flashcard, rating: ReviewRating, now: Date): Flashcard {
  return {
    ...card,
    mastery: rating === 'remembered' || rating === 'mastered' ? 'mastered' : 'learning',
    dueAt: new Date(now.getTime() + MINUTES[rating] * 60_000).toISOString(),
    lastRating: rating,
    reviewCount: card.reviewCount + 1,
    updatedAt: now.toISOString(),
  };
}
```

`rateCard()` 调用同一 `write()` 保留 id/front/back/tags/sessionId；只有写成功才推进当前索引。中途退出不撤销已写评价，未评价卡片保留在队列。

- [ ] **Step 4: 实现复习页两种场景**

`ReviewPage` 顶部页内 Tabs 为“课后笔记、闪卡复习”，不属于一级导航。笔记场景复用 `ContextIndex`；`mode=cards&session=<id>` 只过滤该课堂，`mode=cards` 无 session 时选择 `dueAt <= now` 的今日队列。单卡组件显示“本次复习 当前/总数”，翻面后显示四档，结果页只显示完成数、需再看数量、“再看一遍难点/回到课堂”和“查看笔记”。

- [ ] **Step 5: 保留旧闪卡管理深链但移除一级曝光**

`/flashcards` 继续用于新增、删除和牌组管理，页面内主复习按钮跳 `/review?mode=cards`；不再把所有卡同时作为复习首屏。旧两档测试更新为验证管理功能，四档行为由新测试覆盖。

- [ ] **Step 6: 运行复习回归**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/review-session.test.tsx tests/unit/flashcards-mastery.test.tsx tests/unit/context-index.test.tsx`
Expected: 全部 PASS；未翻面评价按钮数量为 0，单课过滤准确。

- [ ] **Step 7: 提交复习闭环**

```bash
git add -f outputs/socratopia-reproduction-react/app/src/renderer/src/features/review outputs/socratopia-reproduction-react/app/src/renderer/src/routes/ReviewPage.tsx outputs/socratopia-reproduction-react/app/src/renderer/src/routes/FlashcardsPage.tsx outputs/socratopia-reproduction-react/app/src/renderer/src/features/flashcards/useFlashcards.ts outputs/socratopia-reproduction-react/app/src/shared outputs/socratopia-reproduction-react/app/tests/unit/review-session.test.tsx outputs/socratopia-reproduction-react/app/tests/unit/flashcards-mastery.test.tsx
git commit -m "Add resumable single-card lesson review"
```

### Task 7: 迭代三——三步建课与“我的”内容归并

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/src/renderer/src/features/new-class/NewClassWizard.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/routes/NewClassPage.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/routes/AccountPage.tsx`
- Modify: `outputs/socratopia-reproduction-react/app/src/renderer/src/app/routes-table.ts`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/new-class-session.test.tsx`
- Test: `outputs/socratopia-reproduction-react/app/tests/unit/account-page.test.tsx`

**Interfaces:**
- Consumes: `useNewClass()` 既有会话与快照写入、Task 4 的 `socratopia.ui.guideId`。
- Produces: `NewClassWizard` 的 `step: 1 | 2 | 3`；完成仍调用原有建课方法，不另写第二套会话逻辑。

- [ ] **Step 1: 写三步、默认值与返回不丢选择测试**

```tsx
expect(screen.getByRole('button', { name: '下一步' })).toBeInTheDocument();
await user.click(screen.getByRole('button', { name: '下一步' }));
await user.click(screen.getByRole('button', { name: '上一步' }));
expect(screen.getByRole('radio', { name: /斐多篇/ })).toBeChecked();
```

最终步只有主按钮“开始上课”；无教材时仍显示既有空态且不产生会话。测试默认伙伴等于 localStorage 的 guideId。

- [ ] **Step 2: 运行测试确认旧建课表单不是三步**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/new-class-session.test.tsx`
Expected: FAIL，不存在步骤语义或默认引导者选择。

- [ ] **Step 3: 实现向导但复用既有提交**

第一步教材 radio、第二步伙伴 radio、第三步摘要；步骤状态只包在 `NewClassWizard`。最终调用 `useNewClass().create()` 的原签名，保留会话与人物快照原子语义及原校验。成功后跳 `/classroom?session=<newId>`，不增加庆祝页。

- [ ] **Step 4: 把辅助功能收进“我的”**

`AccountPage` 使用页内入口链接到 `/worlds`、`/textbooks`、`/library`、`/stats`、`/nuwa`、`/diary`、`/group-chat`、`/practice` 和既有设置浮层。它们保留深链与命令面板可访问，但不在四入口侧栏出现；不删除既有 CRUD。

- [ ] **Step 5: 跑建课与账户回归**

Run: `cd outputs/socratopia-reproduction-react/app && npx vitest run tests/unit/new-class-session.test.tsx tests/unit/account-page.test.tsx tests/unit/companions-isolation.test.tsx`
Expected: 全部 PASS；模板/实例/快照隔离不变量仍成立。

- [ ] **Step 6: 提交建课与信息架构收口**

```bash
git add -f outputs/socratopia-reproduction-react/app/src/renderer/src/features/new-class/NewClassWizard.tsx outputs/socratopia-reproduction-react/app/src/renderer/src/routes/NewClassPage.tsx outputs/socratopia-reproduction-react/app/src/renderer/src/routes/AccountPage.tsx outputs/socratopia-reproduction-react/app/src/renderer/src/app/routes-table.ts outputs/socratopia-reproduction-react/app/tests/unit/new-class-session.test.tsx outputs/socratopia-reproduction-react/app/tests/unit/account-page.test.tsx
git commit -m "Streamline class creation and secondary content"
```

### Task 8: 迭代四——白盒、黑盒、响应式、可访问性与全门禁

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/tests/e2e/classroom-first.spec.ts`
- Modify: `outputs/socratopia-reproduction-react/app/tests/e2e/navigation.spec.ts`
- Modify: `outputs/socratopia-reproduction-react/app/scripts/check-user-facing-copy.mjs`
- Create: `outputs/socratopia-reproduction-react/app/docs/evidence/one-day/keyboard-checklist.md`
- Create: `outputs/socratopia-reproduction-react/iteration-4-tapd/03-测试组织与用例设计/02-测试用例表.csv`
- Create: `outputs/socratopia-reproduction-react/iteration-4-tapd/03-测试组织与用例设计/04-本次执行结果分析.md`

**Interfaces:**
- Consumes: 全部 P0 页面和 mock 桥。
- Produces: 至少 3 条白盒与 3 条黑盒的实际执行记录；四视口无横向溢出证据；全门禁日志。

- [ ] **Step 1: 先写主链黑盒测试**

```ts
test('课堂到笔记再到单课复习', async ({ page }) => {
  await page.goto('#/classroom');
  await expect(page.getByTestId('primary-nav').getByRole('link')).toHaveCount(4);
  await page.getByLabel('给伙伴的提问').fill('什么是美德？');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByTestId('message-list')).toContainText('我们先检查');
  await page.getByRole('link', { name: '查看课后笔记' }).click();
  await page.getByRole('button', { name: '复习这一课' }).click();
  await expect(page.getByTestId('review-session')).toHaveAttribute('data-session-id', 'ses-0001');
});
```

E2E 启动环境设置 mock tutor/voice fixture，不发真实网络请求。另写中文输入法、重试不重复、TTS 停止、无到期卡、旧路由深链五条。

- [ ] **Step 2: 写四视口和键盘验收**

在 1280×720、1440×900、1920×1080、390×844 逐一访问 `/classroom`、`/review`、`/companions`、`/account`，断言 `document.documentElement.scrollWidth <= clientWidth + 1`。键盘清单实际走查：继续课堂、发送、笔记回跳、空格翻卡、1–4 评价、选择伙伴、停止试听；关闭抽屉后焦点返回触发按钮。

- [ ] **Step 3: 扩充技术文案拦截**

```js
const FORBIDDEN = [/SSE/i, /HTTP/i, /Token/i, /\bseq\b/i, /timeout/i, /4\d\d|5\d\d/, /gpt_model_name/, /ref_audio_path/];
```

只扫描用户可见字符串，豁免测试名、内部日志和接口源码；报错必须给文件与原文，不能简单全局忽略。

- [ ] **Step 4: 运行全部门禁并保存原始日志**

Run: `cd outputs/socratopia-reproduction-react/app && npm run verify && npm run e2e:smoke && npm run check:copy && node scripts/run-gate-logs.mjs`
Expected: 所有命令退出码 0；E2E 全绿；`docs/evidence/one-day/gate-logs/summary.json` 的 `failed=0`。若失败，先修 P0 再重跑，旧日志不得覆盖成假通过。

- [ ] **Step 5: 回填测试用例与结果分析**

CSV 至少列明白盒：消息 clientTurnId 幂等、v2→v3 迁移、笔记 messageIds 归属、四档间隔；黑盒：建课、课堂发送/重试、笔记回跳、单课复习、伙伴选择与试听停止。每行填写真实命令、退出码、日志路径和通过/失败；失败写原因、修复提交与复跑结果。

- [ ] **Step 6: 提交质量证据**

```bash
git add -f outputs/socratopia-reproduction-react/app/tests outputs/socratopia-reproduction-react/app/scripts/check-user-facing-copy.mjs outputs/socratopia-reproduction-react/app/docs/evidence/one-day outputs/socratopia-reproduction-react/iteration-4-tapd/03-测试组织与用例设计
git commit -m "Verify classroom-first product flows"
```

### Task 9: 迭代四——按真实实现更新四迭代与完整开发文档

**Files:**
- Modify: `outputs/socratopia-reproduction-react/iteration-1-tapd/01-迭代一方案.md`
- Modify: `outputs/socratopia-reproduction-react/iteration-1-tapd/02-竞品调研与差异化需求.md`
- Modify: `outputs/socratopia-reproduction-react/iteration-1-tapd/03-需求清单与优先级.csv`
- Modify: `outputs/socratopia-reproduction-react/iteration-2-tapd/01-迭代二方案.md`
- Modify: `outputs/socratopia-reproduction-react/iteration-2-tapd/03-设计描述/drawio/01-软件体系结构图.drawio`
- Modify: `outputs/socratopia-reproduction-react/iteration-2-tapd/03-设计描述/drawio/02-领域类图.drawio`
- Modify: `outputs/socratopia-reproduction-react/iteration-2-tapd/03-设计描述/drawio/03-人物链时序图.drawio`
- Modify: `outputs/socratopia-reproduction-react/iteration-3-tapd/01-迭代三方案.md`
- Modify: `outputs/socratopia-reproduction-react/iteration-3-tapd/03-关键构件详细设计/01-类详细设计.md`
- Modify: `outputs/socratopia-reproduction-react/iteration-3-tapd/03-关键构件详细设计/02-关键算法.md`
- Modify: `outputs/socratopia-reproduction-react/iteration-3-tapd/03-关键构件详细设计/03-部署图.drawio`
- Modify: `outputs/socratopia-reproduction-react/iteration-4-tapd/01-迭代四方案.md`
- Modify: `outputs/socratopia-reproduction-react/交付包/02-项目开发文档完整版/项目开发文档完整版.md`
- Modify: `outputs/socratopia-reproduction-react/交付包/README-交付清单.md`

**Interfaces:**
- Consumes: Task 0–8 代码和日志、已确认前端规范 `docs/superpowers/specs/2026-11-05-socratopia-frontend-design.md`。
- Produces: 四迭代“计划—实现—证据”一致的可复核文档；图与代码同版。

- [ ] **Step 1: 更新迭代一需求基线**

保留约 3 个竞品和至少 2 个差异化需求，新增差异化为“课堂优先的四入口轻量学习闭环”和“角色吸引与教材专注的边界”。思维导图、需求优先级、负责人、完成标准和组内规范同步到四入口；不得把后来的实测结果倒写成早期计划已达成。

- [ ] **Step 2: 更新迭代二体系结构、静态与动态模型**

体系结构图增加 `tutor-service`、`voice-service` 与 typed IPC；静态模型增加 `clientTurnId`、`voiceId` 和引导者选择；时序图画“保存用户消息 → 主进程请求 → 保存伙伴消息 → 失败保留正文”。更新后重渲染 PNG，文档不保留 14 个一级入口的旧表述。

- [ ] **Step 3: 更新迭代三类设计、算法与部署**

详细列出 `LessonNote`、`ReviewRating`、`nextReview()`、`parseLessonNotePayload()` 和导出接口；算法写清消息幂等、笔记归属校验、四档间隔、TTS 单任务取消；部署图标出 OpenAI 兼容服务与仅回环的 GPT-SoVITS，密钥不进入渲染层。

- [ ] **Step 4: 更新迭代四与完整开发文档**

迭代四补充上一轮回顾、实际任务完成标准、测试组织与执行分析。完整开发文档把“14 个一级页面”改为“4 个一级入口 + 保留的管理深链”，把“伙伴回复未接入”改为真实适配器状态；137 条旧测试数替换为本次实际输出。未跑真实服务时，在摘要、测试章节和发布说明三处统一写“mock 主链已通过，真实模型/语音未验证”。

- [ ] **Step 5: 做文档事实扫描**

Run: `cd outputs/socratopia-reproduction-react/app && node scripts/check-user-facing-copy.mjs`
Run: `cd outputs/socratopia-reproduction-react && python -c "from pathlib import Path; p=Path('交付包/02-项目开发文档完整版/项目开发文档完整版.md'); s=p.read_text(encoding='utf-8'); assert '14 个一级页面' not in s; assert '伙伴回复正在接入中' not in s"`
Expected: 两条命令退出码 0；文档计数、路径、接口名与代码一致。

- [ ] **Step 6: 提交文档更新**

```bash
git add -f outputs/socratopia-reproduction-react/iteration-1-tapd outputs/socratopia-reproduction-react/iteration-2-tapd outputs/socratopia-reproduction-react/iteration-3-tapd outputs/socratopia-reproduction-react/iteration-4-tapd outputs/socratopia-reproduction-react/交付包/02-项目开发文档完整版 outputs/socratopia-reproduction-react/交付包/README-交付清单.md
git commit -m "Align iteration documents with shipped product"
```

### Task 10: 迭代四——审计并更新既有 TAPD，不创建第五迭代

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/scripts/tapd-one-day-sync.mjs`
- Create: `outputs/socratopia-reproduction-react/app/docs/evidence/one-day/tapd-before.json`
- Create: `outputs/socratopia-reproduction-react/app/docs/evidence/one-day/tapd-after.json`
- Modify: `outputs/socratopia-reproduction-react/iteration-1-tapd/04-TAPD任务录入表.csv`
- Modify: `outputs/socratopia-reproduction-react/iteration-2-tapd/04-TAPD任务录入表.csv`
- Modify: `outputs/socratopia-reproduction-react/iteration-3-tapd/04-TAPD任务录入表.csv`
- Modify: `outputs/socratopia-reproduction-react/iteration-4-tapd/04-TAPD任务录入表.csv`

**Interfaces:**
- Consumes: `TAPD_API_TOKEN` 环境变量、workspace `48769425`、既有 I1/I2/I3/I4 任务编号。
- Produces: 四迭代任务描述、实际工时、状态与证据链接的更新前后回读；不新建迭代，不删除任务，不覆盖负责人。

- [ ] **Step 1: 实现默认只读的全量审计**

```js
const workspaceId = '48769425';
const apply = process.argv.includes('--apply');
const token = process.env.TAPD_API_TOKEN;
if (!token) throw new Error('缺少 TAPD_API_TOKEN');
const result = await api('GET', '/tasks', {
  workspace_id: workspaceId,
  limit: 200,
});
const tasks = (result.data ?? []).map((row) => row.Task).filter((task) => /^【I[1-4]-\d\d】/.test(task.name));
writeFileSync('docs/evidence/one-day/tapd-before.json', JSON.stringify(tasks, null, 2));
```

`api()` 使用 Bearer token，非 2xx 直接失败并保存状态；分页直到取完。先按任务编号建立映射，任何 CSV 编号未匹配都停止写入。

- [ ] **Step 2: 默认 dry-run 并人工核对变更集**

Run: `cd outputs/socratopia-reproduction-react/app && node scripts/tapd-one-day-sync.mjs`
Expected: 只生成 before 与 planned-changes，不发送 POST/PUT；输出每个迭代的任务数、变更字段和未匹配编号。历史 56 任务只作为参考，以本次远程返回为准。

- [ ] **Step 3: 仅更新白名单字段并逐条回读**

允许更新 `description`、`status`、`effort`、`due`；禁止更新 `name`、`owner`、`iteration_id`。描述追加本次前端完成标准和实际证据路径，历史计划描述保留。`--apply` 每条 PUT 后立即 GET 同 id 并比对字段；任一不一致停止后续写入。

- [ ] **Step 4: 执行更新与二次全量审计**

Run: `cd outputs/socratopia-reproduction-react/app && node scripts/tapd-one-day-sync.mjs --apply && node scripts/tapd-one-day-sync.mjs`
Expected: 四次迭代均有回读；无新迭代；无负责人变化；`tapd-after.json` 与计划状态一致。若凭据不可用，保留 dry-run 证据并在交付清单写“TAPD 未同步”，不得伪造上传结果。

- [ ] **Step 5: 提交 TAPD 脚本和脱敏证据**

```bash
git add -f outputs/socratopia-reproduction-react/app/scripts/tapd-one-day-sync.mjs outputs/socratopia-reproduction-react/app/docs/evidence/one-day/tapd-before.json outputs/socratopia-reproduction-react/app/docs/evidence/one-day/tapd-after.json outputs/socratopia-reproduction-react/iteration-1-tapd/04-TAPD任务录入表.csv outputs/socratopia-reproduction-react/iteration-2-tapd/04-TAPD任务录入表.csv outputs/socratopia-reproduction-react/iteration-3-tapd/04-TAPD任务录入表.csv outputs/socratopia-reproduction-react/iteration-4-tapd/04-TAPD任务录入表.csv
git commit -m "Audit and synchronize existing TAPD iterations"
```

### Task 11: 迭代四——真实小样、Windows 打包与五类结课交付

**Files:**
- Create: `outputs/socratopia-reproduction-react/app/docs/evidence/one-day/live-smoke.md`
- Create: `outputs/socratopia-reproduction-react/app/docs/evidence/one-day/release-sha256.txt`
- Modify: `outputs/socratopia-reproduction-react/交付包/03-源代码包/readme.txt`
- Modify: `outputs/socratopia-reproduction-react/交付包/04-项目汇报PPT/Socratopia-项目汇报PPT.pptx`
- Modify: `outputs/socratopia-reproduction-react/交付包/05-项目总汇报演示视频/Socratopia-项目总汇报演示视频.mp4`
- Modify: `outputs/socratopia-reproduction-react/交付包/README-交付清单.md`

**Interfaces:**
- Consumes: Task 8 全绿门禁、Task 9 文档、Task 10 回读、用户已确认的计费预算。
- Produces: 可启动 Windows 包、完整源码包、更新 PPT、可播放演示、真实限制明确的发布说明。

- [ ] **Step 1: 在计费确认后做最小真实小样**

真实课堂仅发送 1 条固定问题“请用一个追问帮助我理解‘美德即知识’”，真实笔记生成 1 次，TTS 仅合成固定试听句 1 次。调用前在日志写明模型、单价来源日期、预计输入/输出量、次数与总预算；未获确认则跳过真实调用并将版本定级为“可运行评审版”。

`live-smoke.md` 记录请求时间、是否收到非空回复、笔记章节数、WAV 字节数、实际费用（以平台账单为准）；不得记录密钥、完整语音参考路径或付费接口 Authorization。

- [ ] **Step 2: 重跑发布门禁并构建免安装包**

Run: `cd outputs/socratopia-reproduction-react/app && npm run verify && npm run e2e:smoke && npm run package:win`
Expected: 全部退出码 0；生成 `release/win-unpacked/Socratopia Reproduction.exe`。启动后走“建课 → 发送 → 笔记 → 复习 → 伙伴试听/降级”，随后关闭所有 Electron、Node、Vite 进程。

- [ ] **Step 3: 计算产物哈希并写运行说明**

Run: `cd outputs/socratopia-reproduction-react/app && sha256sum "release/win-unpacked/Socratopia Reproduction.exe" | tee docs/evidence/one-day/release-sha256.txt`
Expected: 输出 64 位哈希和准确文件名。`readme.txt` 写明 Node/npm 版本、`npm ci`、`npm run verify`、`npm run dev`、`npm run package:win`、三个 LLM 环境变量、TTS 目录/端点环境变量、隔离数据目录、未签名提示与已知限制。

- [ ] **Step 4: 更新结课 PPT 和演示视频**

编辑现有 PPT 时先按客户端路由检查是否存在对应 PPTD 工作副本；有则只改 PPTD 并请求客户端 fold-back，无则使用 `pptx-surgical` 只改受影响的页面。汇报顺序固定为：竞品与差异、四迭代演进、C-2 四入口、课堂主链、笔记闪卡、伙伴 TTS、体系结构、测试数据、TAPD、限制与下一步。不得把 mock 截图标为真实服务实测。

使用现有 `scripts/capture-demo-video.mjs` 重录“继续课堂 → 提问 → 笔记 → 单卡复习 → 伙伴选择/试听 → 我的”，视频保留失败降级一幕；用媒体读取工具抽帧检查无技术错误上屏、无大头立绘、无横向溢出，并验证文件可解码。

- [ ] **Step 5: 重建五类交付目录并核对**

五类必须同时存在且内容来自本次版本：四迭代更新文档、项目开发文档完整版、源代码包与 `readme.txt`、完整汇报 PPT、演示视频。源码包排除 `node_modules/`、`release/`、真实数据、密钥与 `tmp/`；`README-交付清单.md` 填实际文件数、哈希、测试数、TAPD 状态和真实服务验收级别。

- [ ] **Step 6: 做最终发布自检**

Run: `cd outputs/socratopia-reproduction-react && python -c "from pathlib import Path; required=['交付包/01-迭代一至四文档','交付包/02-项目开发文档完整版','交付包/03-源代码包/readme.txt','交付包/04-项目汇报PPT/Socratopia-项目汇报PPT.pptx','交付包/05-项目总汇报演示视频/Socratopia-项目总汇报演示视频.mp4']; missing=[p for p in required if not Path(p).exists()]; assert not missing, missing; print('五类交付物齐全')"`
Expected: 输出“五类交付物齐全”；人工复核发布级别、证据和文档声明一致。

- [ ] **Step 7: 提交发布证据，不提交大体积二进制**

```bash
git add -f outputs/socratopia-reproduction-react/app/docs/evidence/one-day outputs/socratopia-reproduction-react/交付包/03-源代码包/readme.txt outputs/socratopia-reproduction-react/交付包/README-交付清单.md
git commit -m "Record classroom-first release evidence"
```

## Final Acceptance Matrix

| 产品项 | 必须观察到的结果 | 证据任务 |
|---|---|---|
| 四入口 | 所有页面一级导航严格为课堂、复习、伙伴、我的；旧深链可用 | Task 1、8 |
| 课程目录 | 教材分组、日期记录、默认当前展开、搜索、移动抽屉 | Task 2、8 |
| 课堂 | 单栏、小头像、一个发送主按钮、IME 安全、真实适配或明确未配置错误、重试不重复 | Task 3、8、11 |
| 伙伴/TTS | 完整形象仅在伙伴页；立即选择；三档语速；试听可停；失败不伤文字课堂 | Task 4、8、11 |
| 笔记 | 章节完整、引用属于本课堂、可回跳、可导出、旧笔记失败时保留 | Task 5、8 |
| 闪卡 | 单卡、翻面后四档、键盘、调度持久化、单课过滤、中途恢复 | Task 6、8 |
| 建课/我的 | 三步建课复用快照逻辑；辅助功能归入我的但不失联 | Task 7、8 |
| 视觉/可访问性 | 四视口无溢出；键盘主链；减少动态效果；无技术文案 | Task 8 |
| 四迭代材料 | 需求、模型、类/算法/部署、测试和实际结果一致 | Task 9 |
| TAPD | 只更新既有四轮，前后回读，无负责人漂移和第五迭代 | Task 10 |
| 结课交付 | Windows 可运行、五类文件齐全、哈希与限制真实 | Task 11 |

## Deliberate One-Day Deferrals

以下不属于本次“完整主链”的阻断项，但必须写进发布说明，不能暗中省略：流式逐字回复（本次为完整回复等待态）、原生移动应用、云端同步、高级情绪编辑、群聊玩法深化、复杂学习分析、PDF 高级排版。响应式 Web 桌面窗口、PDF 基本导出、文字课堂、结构化笔记、单卡复习和 TTS 降级不在延期范围内。
