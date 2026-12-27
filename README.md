# 语音助手（Altare 语音对话智能体）

一个可直接部署在 Altare App Hosting 上的 AI 语音对话智能体：点一下麦克风说话，大模型流式回答，再自动朗读出来。零运行时依赖（只用 Node.js 内置模块），启动快、内存占用小，适合 4 GB 内存的免费档。

## 功能

- **语音输入**：浏览器语音识别（Chrome / Edge，免费）或 Altare AI Platform 的 Whisper 云端转写
- **AI 对话**：服务端代理调用 Altare AI Platform（OpenAI 兼容接口），SSE 流式返回，支持多轮上下文（保留最近 12 条）
- **语音输出**：浏览器 `speechSynthesis` 朗读（支持中文），或 Aura 云端英文合成
- **兜底**：也可以直接打字提问；回答同时显示为文字气泡
- **访问控制**：可选 `ACCESS_CODE`，防止公开链接被陌生人刷额度
- **健康检查**：`GET /health` 返回 `{"status":"ok"}`，可用于 Altare 的健康检查路径

## 目录

```
voice-agent/
├── server.js          # Node.js 服务：静态页面 + /api/chat /api/stt /api/tts /health
├── public/            # 前端页面（index.html / app.js / styles.css / favicon.svg）
├── package.json
├── Procfile           # web: node server.js
└── README.md
```

## 环境变量

在 Altare 控制台应用的 **Deployments → Settings → Variables** 里设置（或用 `altr env set`）：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `ALTARE_API_KEY` | 是 | Altare AI Platform 密钥，`alt_inf_` 开头，在 platform.tryaltare.ai 创建 |
| `LLM_MODEL` | 否 | 对话模型，默认 `glm-5.3-flash`（便宜、快） |
| `SYSTEM_PROMPT` | 否 | 自定义人设与说话风格 |
| `ACCESS_CODE` | 否 | 设置后访问页面需要输入访问码 |
| `TTS_MODEL` / `TTS_VOICE` | 否 | 云端朗读模型与音色，默认 `aura-2-en` / `luna`（仅英文） |
| `STT_MODEL` | 否 | 云端转写模型，默认 `whisper-large-v3-turbo` |
| `MAX_TOKENS` | 否 | 单次回答最大 token，默认 400 |

## 费用说明

- 文本模型按 token 计费（例如 `glm-5.3-flash` 约 $0.08 / 百万输入 token、$0.30 / 百万输出 token），需要 Altare AI Platform 的 API 额度（最低 $5 起）或 Token Plan
- Whisper 转写约 $0.000513 / 分钟；Aura 朗读约 $0.03 / 千字符，均从 API 额度扣除
- 浏览器语音模式不消耗语音额度

## 本地运行

```bash
cd voice-agent
ALTARE_API_KEY=alt_inf_xxx node server.js
# 打开 http://localhost:3000
```

## 部署到 Altare

1. 把本目录推送到 GitHub 仓库
2. 控制台 **Apps → New app → GitHub repository** 选择该仓库，区域选离你近的（如 `nl-ams`、`us-lax`、`sg`）
3. 设置环境变量 `ALTARE_API_KEY`（建议同时设置 `ACCESS_CODE`）
4. 健康检查路径填 `/health`
5. 之后每次 `git push` 自动部署，或本地执行 `altr deploy`
