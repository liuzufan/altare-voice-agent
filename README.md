# 语音助手（Altare 语音对话智能体 · 并发竞速 0 成本版）

一个可直接部署在 Altare App Hosting 上的 AI 语音对话智能体：点一下麦克风说话，多个模型**同时生成候选回答**，按「质量优先 + 延迟阈值」选出胜者流式返回，并**逐句朗读**（首句生成完即开始播报，参考小智开源方案的流式思路）。零运行时依赖（只用 Node.js 内置模块），适合 4 GB 内存的免费档。

## 一、模型优先级规则（tier）

`LLM_ROUTES` 是 JSON 数组，每条线路用两个字段决定角色：

| 字段 | 含义 |
| --- | --- |
| `tier` | 质量档次，**数字越小档次越高**。T1 = 最高质量（GLM-5.3-Flash），T2 = 快而稍低（GLM-4.7-Flash），T3/T4 = 兜底 |
| `race` | `true` = 参与并发竞速（同时请求、抢首字）；`false` = 仅当竞速全部失败时按 tier 顺序兜底 |

不写 `tier` 时按数组顺序编号；不写 `race` 时前两条自动参与竞速。最多同时竞速 `RACE_MAX`（默认 3）条。

推荐配置（0 成本，按 2026-12-27 实测调整）：

| 角色 | 线路 / 模型 | tier | race | 实测 / 免费额度 |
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
| `RACE_GRACE_MS`（Δ） | **500 ms** | 质量等待窗口：快模型先出首字后，最多再等高质量模型多久。TTFT 差距 ≤ Δ 视为「延迟差距不大」→ 用高质量；> Δ 视为「差距明显」→ 用快模型 |
| `RACE_TIMEOUT_MS` | 10000 ms | 所有竞速线路都未出首字的总超时，到点全部中止并转顺序兜底 |
| `ROUTE_TIMEOUT_MS` | 20000 ms | 单条线路等待响应头的超时 |
| `MAX_TOKENS` | 320 | 语音回答够用即可，越短生成越快 |

**决策表（按优先级从上到下匹配）：**

| # | 条件 | 采用 | reason |
| --- | --- | --- | --- |
| 1 | 最高档线路（T1）最先出首字 | T1 | `quality_first` |
| 2 | 快模型先出首字，T1 在 Δ（500ms）内也出首字（TTFT 差 ≤ 500ms） | T1 | `quality_within_window` |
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
- 前端在回答气泡下方显示一行小字，例如：`NVIDIA GLM-5.3-Flash · 首字 0.62s · 比快模型慢 210ms（≤ 500ms，质量优先） · 其他：glm-4.7-flash 0.41s`

## 三、深度思考模式（界面开关「深度思考」）

开启后，请求体带 `deepThink: true`，服务端按以下规则切换到推理模式：

| 项目 | 普通模式 | 深度思考模式 |
| --- | --- | --- |
| 线路范围 | 全部线路 | **只用配置了 `deepBody` 的线路**（没有则退回全部线路） |
| 请求参数 | `extraBody`（如 `thinking: disabled`、`enable_thinking: false`） | `deepBody` 叠加/覆盖 `extraBody`（如 `thinking: enabled`、`enable_thinking: true`、`reasoning_effort: high`） |
| 最大输出 | `MAX_TOKENS`（默认 320） | `DEEP_MAX_TOKENS`（默认 1200，含推理 token） |
| 系统提示 | `SYSTEM_PROMPT` | `SYSTEM_PROMPT` + `DEEP_SYSTEM_HINT`（先充分推理，最终回答仍简短口语化） |
| 竞速/降级规则 | 不变（tier 优先 + Δ=500ms 窗口） | **完全相同的规则**，只是 TTFT 仍按第一个 `delta.content` 计，推理 token 不计入首字 |
| 推理内容展示 | 无 | `reasoning_content` / `reasoning` 单独以 `voice_reasoning_full`、`voice_reasoning` 事件下发；前端在回答上方显示可折叠的「深度思考过程 · X.Xs」，**不朗读推理过程**，只朗读最终回答 |
| 前端状态 | 「正在思考…」 | 「深度思考中…（先推理再回答，稍等几秒）」 |

说明：

- 推理内容在提交前按线路各自缓存，胜者确定后先补发胜者的完整推理，再实时转发后续推理与正文，不会混入失败线路的思考
- 若深度思考线路全部失败，仍会按 tier 顺序走 `deepBody` 兜底线路；全部失败返回 502
- 开关状态保存在浏览器 `localStorage`；若没有任何线路配置 `deepBody`，开关自动禁用并提示
- 建议给每条线路都配 `deepBody`：智谱 `{"thinking":{"type":"enabled"}}`、NVIDIA `{"chat_template_kwargs":{"enable_thinking":true}}`、Groq `{"reasoning_effort":"high"}`

## 四、声音与性格微调

| 可调项 | 位置 | 说明 |
| --- | --- | --- |
| 性格（人设） | 界面「性格」下拉 | `warm` 温柔体贴（默认，名字叫「小艾」）/ `brisk` 干脆利落 / `witty` 幽默风趣 / `mentor` 沉稳博学；请求体 `persona` 字段，服务端校验后追加到系统提示，非法值回退默认 |
| 采样温度 | 环境变量 `TEMPERATURE` | 默认 0.7；越高回答越活泼，越低越稳定 |
| 音色 | 界面「声音设置 → 音色」 | 列出浏览器全部 `speechSynthesis` 声音，按当前语言排序；选「自动」则按语言匹配 |
| 语速 | 界面「声音设置 → 语速」 | 0.70–1.40，默认 1.00 |
| 音调 | 界面「声音设置 → 音调」 | 0.80–1.25，默认 1.00 |

性格、音色、语速、音调、深度思考开关全部保存在浏览器 `localStorage`，刷新后保留；点「恢复默认」一键还原声音设置。

## 五、其他响应速度优化

| 优化 | 做法 |
| --- | --- |
| 逐句流式朗读 | 前端按句末标点（。！？!?；; 及英文句点）切句，第一句生成完立即开始 TTS，不等整段回答（参考小智的首句早播报） |
| 并发竞速降长尾 | 同时请求 T1/T2，T1 慢超 500ms 就用 T2，避免被单家高峰队列拖到数秒 |
| 关闭思考模式 | 智谱线路 `extraBody: {"thinking":{"type":"disabled"}}`，避免推理 token 拖慢首字 |
| 缩短输入 | 只带最近 8 条历史、每条 ≤ 600 字；`max_tokens=320`；系统提示词精简 |
| 流式上游 | 所有线路 `stream:true`，服务端解析 SSE 后以统一格式转发 |
| 连接复用 | Node 内置 fetch（undici）自动复用 TLS 连接 |

## 六、环境变量

完整示例见 `.env.example`：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `LLM_ROUTES` | 是 | JSON 数组，每项 `{name, baseUrl, apiKey, model, tier, race, extraBody?, deepBody?, headers?}` |
| `ACCESS_CODE` | 建议 | 访问码，防止公开链接被刷 |
| `RACE_GRACE_MS` / `RACE_TIMEOUT_MS` / `RACE_MAX` | 否 | 竞速阈值，默认 500 / 10000 / 3 |
| `ROUTE_TIMEOUT_MS` / `MAX_TOKENS` | 否 | 默认 20000 / 320 |
| `DEEP_MAX_TOKENS` / `DEEP_SYSTEM_HINT` | 否 | 深度思考模式最大 token（默认 1200）与附加系统提示 |
| `TEMPERATURE` | 否 | 采样温度，默认 0.7 |
| `DEFAULT_PERSONA` | 否 | 默认性格：`warm` 温柔体贴 / `brisk` 干脆利落 / `witty` 幽默风趣 / `mentor` 沉稳博学，默认 `warm` |
| `STT_BASE_URL` / `STT_API_KEY` / `STT_MODEL` | 否 | 云端语音识别（如 Groq Whisper），不填用浏览器识别 |
| `ALTARE_API_KEY` | 否 | 仅用于 Aura 英文朗读 `/api/tts` |
| `SYSTEM_PROMPT` | 否 | 自定义人设与说话风格 |

## 七、目录与接口

```
voice-agent/
├── server.js          # 静态页面 + 并发竞速 /api/chat + /api/stt + /api/tts + /health
├── public/            # 前端（index.html / app.js / styles.css / favicon.svg）
├── package.json / Procfile / .env.example / README.md
```

- `GET /health` → `{"status":"ok","routes":4,"race":[...],"fallback":[...],"stt":false}`
- `GET /api/config` → 线路、tier、竞速阈值、STT/TTS 可用性
- `POST /api/chat` → SSE：先发 `voice_route/voice_race` 元数据，再发统一格式的 `choices[0].delta.content`，最后 `[DONE]`
- 每个 IP 每分钟最多 60 次 API 请求

## 八、本地运行与部署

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
