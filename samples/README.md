# samples/ — 脱敏极简数据样例

只保留字段形状，不含任何真实用户内容、密钥或教材原文。

| 文件 | 对应运行时文件 | 说明 |
|---|---|---|
| `chat.sample.json` | `chats/<conversationId>.json` | 一次会话：顶层元数据 + `messages[]`（`role` / `content` / `timestamp`）。真实文件还带 `turnEnvelope`、`reasoningContent`、`audioCachedAt` 等可选字段 |
| `progress-state.sample.json` | `textbooks/<textbookId>/progress_state.json` | 教学进度：窗口页码、已教/已加载游标、已完成概念 |

补充：

- 完整配置样例见 `resources/settings.example.json` 与 `resources/set.example.json`。
- 角色卡是 Markdown（`角色/<编号>-<名字>/模板.md`），不随本快照分发；其结构为「基本信息 / 角色速写 / 说话方式 / 教学风格 / 情绪表现 / 互动规则 / 对话示例」。
