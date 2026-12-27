# 语音助手（Altare 语音对话智能体 · 三线路 0 成本版）

一个可直接部署在 Altare App Hosting 上的 AI 语音对话智能体：点一下麦克风说话，大模型流式回答，再自动朗读出来。零运行时依赖（只用 Node.js 内置模块），启动快、内存占用小，适合 4 GB 内存的免费档。

## 0 成本线路（主力 → 备用自动切换）

对话按顺序尝试，某条线路报错、超时（默认 20 秒）或额度用尽（429）时，自动切到下一条；前端角标会显示实际回答的线路，切换到备用时会提示。

| 顺序 | 线路 | 模型 | 免费额度 | 特点 |
| --- | --- | --- | --- | --- |
| 主力 | 智谱开放平台（国内直连） | `glm-4.7-flash` | 输入输出全免费、不限 token、并发 1 | 中文最好、无每日次数限制；已默认关闭深度思考以降低延迟 |
| 备用 1 | NVIDIA NIM（`integrate.api.nvidia.com`） | `z-ai/glm-5.3-flash` | 40 RPM、约 10,000 次/天（以账户面板为准） | 中文强、额度远大于 Groq/OpenRouter；共享队列高峰可能 15 秒超时，偶发 503 |
| 备用 2 | NVIDIA NIM | `nvidia/nemotron-3.5-lightning-30b-a3b` | 同上（与备用 1 共用账户限额） | 30B/3B 激活轻量模型，实测 0.3 秒返回；中文一般，只做快速兜底 |
| 备用 3 | Groq | `qwen/qwen3.8-27b` | 10 RPM / 100 次/天 / 8K TPM / 200K token/天 | LPU 硬件最快，适合短语音回复；每天 100 次 |
| 备用 4（可选） | OpenRouter | `z-ai/glm-5.3:free` | 20 RPM / 50 次/天（UTC 0 点重置） | 最后兜底，需另注册 OpenRouter |

> NVIDIA NIM 注意：免费 Key 需要 NVIDIA 开发者账号 + 手机短信验证（+86 号码有收不到验证码的反馈）；首次调用某模型可能要先在 build.nvidia.com 模型页点一次 “Try API” 激活；免费层条款仅限原型/评估，输入输出会被记录用于改进 NVIDIA 产品，不要发敏感内容；`deepseek-ai/deepseek-v4.1-flash` 和 `gpt-oss-120b` 的免费端点已下线，不要配置。

语音部分默认全部走浏览器自带能力（Web Speech 识别 + `speechSynthesis` 朗读），**同样 0 成本**。可选配置 Groq Whisper 做云端识别（免费 10 RPM / 100 次/天 / 约 2 小时音频/天）。

## 环境变量

在 Altare 控制台应用的 **Deployments → Settings → Variables** 里设置（或用 `altr env set`），完整示例见 `.env.example`：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `LLM_ROUTES` | 是 | JSON 数组，按「主力 → 备用」顺序排列，每项 `{name, baseUrl, apiKey, model, extraBody?}` |
| `ACCESS_CODE` | 建议 | 设置后访问页面需要输入访问码，防止公开链接被刷 |
| `STT_BASE_URL` / `STT_API_KEY` / `STT_MODEL` | 否 | 云端语音识别（OpenAI 兼容，如 Groq Whisper）；不填则用浏览器识别 |
| `SYSTEM_PROMPT` | 否 | 自定义人设与说话风格 |
| `MAX_TOKENS` | 否 | 单次回答最大 token，默认 400 |
| `ROUTE_TIMEOUT_MS` | 否 | 单条线路等待响应头的超时，默认 20000 |
| `ALTARE_API_KEY` | 否 | 仅用于 Aura 英文朗读（`/api/tts`），不配则英文也走浏览器朗读 |

`LLM_ROUTES` 示例（单行 JSON）：

```json
[{"name":"主力 · 智谱 GLM-4.7-Flash","baseUrl":"https://open.bigmodel.cn/api/paas/v4","apiKey":"智谱KEY","model":"glm-4.7-flash","extraBody":{"thinking":{"type":"disabled"}}},{"name":"备用1 · NVIDIA GLM-5.3-Flash","baseUrl":"https://integrate.api.nvidia.com/v1","apiKey":"nvapi-...","model":"z-ai/glm-5.3-flash"},{"name":"备用2 · NVIDIA Nemotron 3.5 Lightning","baseUrl":"https://integrate.api.nvidia.com/v1","apiKey":"nvapi-...","model":"nvidia/nemotron-3.5-lightning-30b-a3b"},{"name":"备用3 · Groq Qwen3.8-27B","baseUrl":"https://api.groq.com/openai/v1","apiKey":"gsk_...","model":"qwen/qwen3.8-27b"}]
```

## 目录

```
voice-agent/
├── server.js          # Node.js 服务：静态页面 + 多线路 /api/chat + /api/stt + /api/tts + /health
├── public/            # 前端页面（index.html / app.js / styles.css / favicon.svg）
├── package.json
├── Procfile           # web: node server.js
├── .env.example       # 三条线路的环境变量模板
└── README.md
```

## 工作方式

- `POST /api/chat`：校验请求 → 依次尝试 `LLM_ROUTES` 中的线路 → 第一条成功返回的线路以 SSE 流式转发给浏览器，并在流开头写入 `{"voice_route": "...", "voice_fallback": true/false}`；全部失败返回 502 与每条线路的失败原因
- 流已开始后不再切换线路（避免重复输出）；只有「响应头到达前」的失败才触发切换
- `GET /health`：`{"status":"ok","routes":3,"stt":false}`，可用作 Altare 健康检查路径
- 每个 IP 每分钟最多 40 次 API 请求；历史只保留最近 12 条，单条最长 4000 字符

## 本地运行

```bash
cd voice-agent
export ACCESS_CODE=1234
export LLM_ROUTES='[{"name":"主力 · 智谱","baseUrl":"https://open.bigmodel.cn/api/paas/v4","apiKey":"你的KEY","model":"glm-4.7-flash","extraBody":{"thinking":{"type":"disabled"}}}]'
node server.js
# 打开 http://localhost:3000
```

## 部署到 Altare

1. 把本目录推送到 GitHub 仓库
2. 控制台 **Apps → New app → GitHub repository** 选择该仓库，区域选离你近的（如 `nl-ams`、`us-lax`、`us-dal`）
3. 设置环境变量 `LLM_ROUTES` 与 `ACCESS_CODE`
4. 健康检查路径填 `/health`
5. 之后每次 `git push` 自动部署，或本地执行 `altr deploy`
