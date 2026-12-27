# 语音助手（Altare 语音对话智能体 · 并发竞速 0 成本版）

一个可直接部署在 Altare App Hosting 上的 AI 语音对话智能体：点一下麦克风说话，多个模型**同时生成候选回答**，按「质量优先 + 延迟阈值」选出胜者流式返回，并**逐句朗读**（首句生成完即开始播报，参考小智开源方案的流式思路）。零运行时依赖（只用 Node.js 内置模块），适合 4 GB 内存档位。

## 一、模型优先级规则（tier）

`LLM_ROUTES` 是 JSON 数组，每条线路用两个字段决定角色：

| 字段 | 含义 |
| --- | --- |
| `tier` | 质量档次，**数字越小档次越高**。T1 = 最高质量（GLM-5.3-Flash），T2 = 快而稍低（GLM-4.7-Flash），T3/T4 = 兜底 |
| `race` | `true` = 参与并发竞速（同时请求、抢首字）；`false` = 仅当竞速全部失败时按 tier 顺序兜底 |

不写 `tier` 时按数组顺序编号；不写 `race` 时前两条自动参与竞速。最多同时竞速 `RACE_MAX`（默认 3）条。

推荐配置（0 成本，按 2026-12-27 实测调整）：

| 角色 | 线路 / 模型 | tier | race | 实测 / 额度 |
| --- | --- | --- | --- | --- |
| 竞速 1（高质量） | 智谱 `glm-4.7-flash`（关闭思考） | 1 | true | 不限 token、并发 1；国内直连 |
| 竞速 2（快） | NVIDIA `nvidia/nemotron-3.5-super-vl-120b-a12b` | 2 | true | 实测响应头 463ms、首字 640ms，中文自然；40 RPM、约 10,000 次/天 |
| 竞速 3（快） | NVIDIA `qwen/qwen4-35b-a3b` | 2 | true | 实测首字 833ms，中文好 |
| 兜底 1 | NVIDIA `nvidia/nemotron-3.5-lightning-30b-a3b` | 3 | false | 实测首字 747ms，轻量 |
| 兜底 2 | Groq `openai/gpt-oss-120b` | 4 | false | 10 RPM / 100 次/天；`reasoning_effort` low / high |

> **NVIDIA 实测结论（2026-12-27）**：
> - `nvidia/nemotron-3.5-super-vl-120b-a12b`、`qwen/qwen4-35b-a3b`、`nvidia/nemotron-3.5-lightning-30b-a3b` 可用；**都必须加 `extraBody: {"chat_template_kwargs":{"enable_thinking":false}}`**，否则 200 token 全花在 `reasoning_content` 上、`content` 为空（应用会当空响应处理）。
> - `z-ai/glm-5.3-flash` 当前不可用：流式与非流式连续多次 25–40 秒无响应头，已从默认竞速中移除；恢复后把它加回 `tier: 1, race: true` 即可恢复「GLM-5.3 优先于 GLM-4.7」。
> - `nvidia/nemotron-3-ultra-550b-a55b` 返回 404（账号无权限）；`nvidia/nemotron-3.5-bolt-e4b`、`minimaxai/minimax-m3.1-flash`、`stepfun-ai/step-5-preview`、`moonshotai/kimi-k3.1-pro` 实测 35–40 秒无响应，均未采用。

## 二、延迟判定阈值与决策逻辑

**延迟指标 = TTFT（首字时间）**：从服务端发出请求到收到第一个 `delta.content` 的时间，不含 `reasoning_content`。因为回答逐句朗读，用户感知的响应速度主要由首字决定。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `RACE_GRACE_MS`（Δ） | **800 ms** | 质量等待窗口：快模型先出首字后，最多再等高质量模型多久。TTFT 差距 ≤ Δ 视为「延迟差距不大」→ 用高质量；> Δ 视为「差距明显」→ 用快模型；可在高级设置中 150–1500ms 实时调 |
| `RACE_TIMEOUT_MS` | 10000 ms | 所有竞速线路都未出首字的总超时，到点全部中止并转顺序兜底 |
| `ROUTE_TIMEOUT_MS` | 20000 ms | 单条线路等待响应头的超时；可在高级设置中 5–45s 实时调 |
| `MAX_TOKENS` | 1200 | 单次回答最大 token；可在高级设置中切 160 / 320 / 600 / 1200 |

**决策表（按优先级从上到下匹配）：**

| # | 条件 | 采用 | reason |
| --- | --- | --- | --- |
| 1 | 最高档线路（T1）最先出首字 | T1 | `quality_first` |
| 2 | 快模型先出首字，T1 在 Δ（默认 800ms）内也出首字（TTFT 差 ≤ Δ） | T1 | `quality_within_window` |
| 3 | 快模型先出首字，T1 超过 Δ 仍未出首字 | 先出首字的最快线路（T2） | `fast_gap_exceeded` |
| 4 | T1 报错 / 超时 / 空响应 | 当前已出首字的最好线路（T2） | `quality_unavailable` |
| 5 | 只剩一条线路可用 | 该线路 | `fast_only` |
| 6 | 竞速线路全部失败，或 10s 内全部无首字 | 按 tier 顺序尝试 `race:false` 线路 | `fallback` |
| 7 | 所有线路都失败 | HTTP 502 + 每条线路失败原因 | — |

**降级与切换细节：**

- 所有竞速线路的 token 在提交前都缓存在各自缓冲区；一旦提交，先回放胜者已缓冲的 token，再实时转发后续 token，**不丢字、不重复**
- 提交瞬间中止其余线路的 HTTP 请求（`AbortController`），避免浪费额度
- 流已经开始后不再切换线路；胜者中途断流则直接结束本次回答（已输出内容保留）
- 每次回答通过 SSE 返回 `voice_race` 元数据：`reason`、`winner`（模型、tier、ttftMs）、`gapMs`、`candidates`（每条线路的状态、TTFT、错误）
- 前端在回答气泡下方显示一行小字，例如：`NVIDIA GLM-5.3-Flash · 首字 0.62s · 比快模型慢 210ms（≤ 800ms，质量优先）`（debug 级别还会显示其他候选线路）

## 三、深度思考模式（手动开关＋自动识别）

请求体 `deepThink` 支持 `true`（始终开启）、`false`（始终关闭）、`'auto'`（默认：按关键词与问题长度自动识别复杂问题，如「为什么 / 怎么规划 / 对比 / 分析 / 建议」或长度 ≥ 45 字）。服务端按以下规则切换到推理模式：

| 项目 | 普通模式 | 深度思考模式 |
| --- | --- | --- |
| 线路范围 | 全部线路 | **只用配置了 `deepBody` 的线路**（没有则退回全部线路） |
| 请求参数 | `extraBody`（如 `thinking: disabled`、`enable_thinking: false`） | `deepBody` 叠加/覆盖 `extraBody`（如 `thinking: enabled`、`enable_thinking: true`、`reasoning_effort: high`） |
| 最大输出 | `MAX_TOKENS`（默认 1200） | `DEEP_MAX_TOKENS`（默认 1200，含推理 token） |
| 系统提示 | `SYSTEM_PROMPT` | `SYSTEM_PROMPT` + `DEEP_SYSTEM_HINT`（先充分推理，最终回答仍口语化、适合朗读） |
| 竞速/降级规则 | 不变（tier 优先 + Δ=800ms 窗口） | **完全相同的规则**，只是 TTFT 仍按第一个 `delta.content` 计，推理 token 不计入首字 |
| 推理内容展示 | 无 | `reasoning_content` / `reasoning` 单独以 `voice_reasoning_full`、`voice_reasoning` 事件下发；高级设置可选「可折叠卡片 / 不显示 / 只显示耗时 / 默认展开」，**不朗读推理过程**，只朗读最终回答 |
| 前端状态 | 「正在思考…」 | 「深度思考中…（先推理再回答，稍等几秒）」 |

说明：

- 推理内容在提交前按线路各自缓存，胜者确定后先补发胜者的完整推理，再实时转发后续推理与正文，不会混入失败线路的思考
- 若深度思考线路全部失败，仍会按 tier 顺序走 `deepBody` 兜底线路；全部失败返回 502
- 开关状态保存在浏览器 `localStorage`；若没有任何线路配置 `deepBody`，开关自动禁用并提示
- 建议给每条线路都配 `deepBody`：智谱 `{"thinking":{"type":"enabled"}}`、NVIDIA `{"chat_template_kwargs":{"enable_thinking":true}}`、Groq `{"reasoning_effort":"high"}`

## 四、20 项指标自由调节（高级设置面板）

界面「高级设置 · 20 项指标自由调节」中每一项都可实时修改并立即生效，保存在浏览器 `localStorage`（键 `voiceSettings`）；服务端 `/api/config` 返回 `defaults` 作为首次访问默认值，也可通过环境变量覆盖。点「恢复推荐默认」一键还原。

| # | 指标 | 推荐默认 | 可调范围 / 选项 |
| --- | --- | --- | --- |
| 1 | 性格预设 | `stellar` Stellar（温柔体贴 + 幽默风趣） | stellar / warm / brisk / witty / mentor |
| 2 | 语速 | 1.15 | 0.70–1.40 |
| 3 | 音调 | 1.10 | 0.80–1.25 |
| 4 | 音色 | `kokoro-xiaoxiao` 开源女声晓晓 | Kokoro 女声（晓晓/晓伊/晓妮）或男声（云希/云扬）· 浏览器系统音色 · 顶部一键女声/男声切换 |
| 5 | 回答长度 | 视问题而定 | 视问题而定 / 极简 1 句 / 简短 2–3 句 / 充分展开 |
| 6 | 口吻细节 | 甜一点、会撩但不越界 | 甜一点 / 自然口语＋温柔调侃 / 稳重体贴 / 活泼直爽 |
| 7 | 创造性 temperature | 0.70 | 0–1.20 |
| 8 | 最大 token | 1200 | 160 / 320 / 600 / 1200 |
| 9 | 深度思考模式 | 手动开关＋自动识别复杂问题 | auto / on / off |
| 10 | 推理过程展示 | 可折叠卡片 | 可折叠 / 不显示 / 只显示耗时 / 默认展开 |
| 11 | 竞速质量窗口 Δ | 800 ms | 150–1500 ms |
| 12 | 线路超时 | 20 s | 5–45 s |
| 13 | 语音识别方式 | 浏览器优先（两种都保留可手动切） | browser / server |
| 14 | 默认语言 | 固定中文 `zh-CN` | zh-CN / en-US |
| 15 | 朗读触发 | 逐句边生成边读 | 逐句 / 全文读 / 不自动读 / 仅深度思考全文读 |
| 16 | 允许打断朗读 | 开 | 开 / 关 |
| 17 | 历史条数 | 12 条 | 2–16 条 |
| 18 | 朗读音量 | 0.80 | 0–1.00 |
| 19 | 界面信息 | 状态＋线路＋耗时 | 标准 / 只显示状态 / 调试（含候选对比）/ 极简无提示 |
| 20 | 开场问候 | 甜俏皮开场 | 甜俏皮 / 简短利落 / 温柔体贴 / 不需要 |

其中 1、5、6、7、8、9、11、12、17 随每次 `/api/chat` 请求下发并被服务端校验应用；2、3、4、10、13、14、15、16、18、19、20 由浏览器端生效。

## 五、其他响应速度优化

| 优化 | 做法 |
| --- | --- |
| 逐句流式朗读 | 前端按句末标点（。！？!?；; 及英文句点）切句，第一句生成完立即开始 TTS，不等整段回答（参考小智的首句早播报） |
| 并发竞速降长尾 | 同时请求 T1/T2，T1 慢超 Δ（默认 800ms）就用 T2，避免被单家高峰队列拖到数秒 |
| 关闭思考模式 | 智谱线路 `extraBody: {"thinking":{"type":"disabled"}}`，避免推理 token 拖慢首字 |
| 缩短输入 | 只带最近 12 条历史（可调 2–16）、每条 ≤ 600 字；`max_tokens` 默认 1200（可调小）；系统提示词精简 |
| 流式上游 | 所有线路 `stream:true`，服务端解析 SSE 后以统一格式转发 |
| 连接复用 | Node 内置 fetch（undici）自动复用 TLS 连接 |

## 六、环境变量

完整示例见 `.env.example`：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `LLM_ROUTES` | 是 | JSON 数组，每项 `{name, baseUrl, apiKey, model, tier, race, extraBody?, deepBody?, headers?}` |
| `ACCESS_CODE` | 建议 | 访问码，防止公开链接被刷 |
| `RACE_GRACE_MS` / `RACE_TIMEOUT_MS` / `RACE_MAX` | 否 | 竞速阈值，默认 800 / 10000 / 3 |
| `ROUTE_TIMEOUT_MS` / `MAX_TOKENS` | 否 | 默认 20000 / 1200 |
| `DEEP_MAX_TOKENS` / `DEEP_SYSTEM_HINT` | 否 | 深度思考模式最大 token（默认 1200）与附加系统提示 |
| `TEMPERATURE` | 否 | 采样温度，默认 0.7 |
| `DEFAULT_PERSONA` | 否 | 默认性格：`stellar` Stellar（温柔体贴 + 幽默风趣） / `warm` / `brisk` / `witty` / `mentor`，默认 `stellar` |
| `STT_BASE_URL` / `STT_API_KEY` / `STT_MODEL` | 否 | 云端语音识别（如 Groq Whisper），不填用浏览器识别 |
| `ALTARE_API_KEY` | 否 | 仅用于 Aura 英文朗读 `/api/tts` |
| `SYSTEM_PROMPT` | 否 | 自定义人设与说话风格 |

## 七、自然音色与 ESP32 小机器人

- **开源 AI 语音（Kokoro-82M，Apache 2.0）**：`/api/tts` 默认本地离线运行 Kokoro-82M ONNX 模型，CPU 约 1 秒出一句，24kHz 自然中文；提供 3 款女声（晓晓/晓伊/晓妮）+ 2 款男声（云希/云扬），网页顶部「女声/男声」一键切换，也可在「④ 音色」细选并试听。首次运行需 `pip install kokoro-onnx soundfile "misaki[zh]"` 并把模型放到 `models/`（见 `tools/setup-kokoro.mjs`）；模型缺失时自动回退在线中文 TTS。
- **声音克隆（离线试听，F5-TTS 开源 MIT）**：网页「设置 → 声音克隆」可直接录音或上传 10–30 秒人声，填原文后生成试听（内置推荐朗读稿一键填入）；服务端使用 `clone_worker.py` 常驻进程只加载一次模型，Vocos 声码器共约 1.4GB（`node ../tools/setup-f5tts.mjs` 一键下载）。CPU 推理每句约 1–4 分钟，适合离线生成，实时对话仍用 Kokoro。也可命令行：`python clone_voice.py --ref 录音.wav --ref-text "录音原文" --text "要念的话" --out cloned.wav`。
- **ESP32 机器人接口**：`POST /api/robot/turn` 一次完成「录音转写 → 竞速对话 → 动作指令 → 语音合成」，返回 `{text, reply, action, audioUrl, ttsEngine, route}`；`GET /api/robot/audio/:id` 返回 MP3（5 分钟有效）。支持 `multipart/form-data` 音频或 `application/json` 的 `text` 字段，可带 `settings` 覆盖 20 项设定。访问码也支持 `?code=` 查询参数，方便 ESP32 播放库直接拉流。
- 完整采购清单、接线表、固件与烧录步骤见 `esp32/README.md`。

## 八、目录与接口

```
voice-agent/
├── server.js          # 静态页面 + 并发竞速 /api/chat + /api/search + /api/history + /api/robot + /health
├── robot.js           # ESP32 机器人回合接口与动作指令识别
├── tts.js             # Kokoro-82M 本地语音合成 + 在线回退
├── tts_worker.py      # Kokoro 常驻合成进程
├── search.js          # 联网检索与上下文格式化
├── history.js         # 历史对话持久化（data/history.json）
├── clone_voice.py     # F5-TTS 离线声音克隆
├── public/            # 声境交互页面（index.html / app.js / styles.css / favicon.svg）
├── esp32/             # ESP32-S3 固件（esp32_robot.ino / config.h / README.md）
├── package.json / Procfile / .env.example / README.md
```

- `GET /health` → `{"status":"ok","routes":4,"race":[...],"fallback":[...],"stt":false}`
- `GET /api/config` → 线路、tier、竞速阈值、21 项默认、自然音色列表、STT/TTS 可用性
- `POST /api/chat` → SSE：先发 `voice_route/voice_race`、`voice_search` 元数据，再发统一格式的 `choices[0].delta.content`，最后 `[DONE]`；传 `webSearch: true` 可注入联网结果
- `POST /api/search` → `{query, limit}` 返回联网检索结果
- `GET/POST /api/history`、`GET/DELETE /api/history/:id` → 历史对话列表、保存、读取、删除
- `GET /api/robot/info` → ESP32 配对地址、动作清单、固件下载入口
- `GET /esp32/esp32_robot.ino` / `config.h` / `README.md` → 固件与文档直接下载
- `POST /api/tts` → WAV/MP3，`{text, voice, rate, pitch}`
- `POST /api/robot/turn` / `GET /api/robot/audio/:id` → ESP32 一站式对话与音频
- 每个 IP 每分钟最多 60 次 API 请求

## 九、本地运行与部署

```bash
cd voice-agent
export ACCESS_CODE=1234
export LLM_ROUTES='[{"name":"高质量 · 智谱 GLM-4.7-Flash","baseUrl":"https://open.bigmodel.cn/api/paas/v4","apiKey":"...","model":"glm-4.7-flash","tier":1,"race":true,"extraBody":{"thinking":{"type":"disabled"}}},{"name":"快 · NVIDIA Nemotron 3.5 Super 120B","baseUrl":"https://integrate.api.nvidia.com/v1","apiKey":"nvapi-...","model":"nvidia/nemotron-3.5-super-vl-120b-a12b","tier":2,"race":true,"extraBody":{"chat_template_kwargs":{"enable_thinking":false}}}]'
node server.js
```

部署：推送到 GitHub → 控制台 **Apps → New app → GitHub repository** → 设置 `LLM_ROUTES`、`ACCESS_CODE` → 健康检查路径 `/health` → 之后每次 push 自动部署或 `altr deploy`。

本地策略自测（7 个场景：质量优先、超阈值降速、高质量故障、全断线兜底、高质量最快、慢 3 秒早切、全失败 502）：

```bash
node ../tools/race-test.mjs
```
