# Stellar · ESP32-S3 自制语音机器人

把这套语音助手（含 20 项个性化设置、深度思考、多线路竞速、自然 neural 音色）装进一台会点头摇头、挥手、发光表情的小机器人。

## 一、推荐采购清单（约 ¥100–130）

| 部件 | 推荐型号 | 参考价 | 说明 |
| --- | --- | --- | --- |
| 主控 | **ESP32-S3-DevKitC-1 N16R8**（16MB Flash + 8MB PSRAM） | ¥45–60 | 必须选带 **PSRAM（R8）** 的版本，录音缓存和 MP3 解码需要 |
| 麦克风 | **INMP441** I2S 数字麦克风 | ¥8 | 比模拟麦克风抗干扰好，16kHz 直出 |
| 功放+喇叭 | **MAX98357A** I2S 功放 + 4Ω 3W 小喇叭 | ¥15 | 直接接 I2S，无需功放调试 |
| 舵机 | **SG90 9g × 2** | ¥10 | 一个点头、一个摇头 |
| 表情灯 | **WS2812B 灯环 / 灯带 12 颗** | ¥10 | 可编程 RGB 表情灯 |
| 按键 | 轻触开关 × 1（或直接用开发板 BOOT 键） | ¥2 | 按一下开始说话 |
| 供电 | **5V 2A 电源**（或 18650 + 5V 升压模块） | ¥15 | 舵机与功放必须 5V 独立供电，不要从 ESP32 3.3V 取电 |
| 结构 | 亚克力/3D 打印小机器人外壳 | ¥10–20 | 舵机固定头部，喇叭放胸腔 |

> 如果不想自己焊线，也可以买现成的「ESP32-S3 语音模块套件 + 舵机扩展板」，接线逻辑相同，只需按板子丝印改 `config.h` 引脚。

## 二、接线表（ESP32-S3-DevKitC-1）

| 模块 | 模块引脚 | ESP32-S3 引脚 | 备注 |
| --- | --- | --- | --- |
| INMP441 | VDD / GND | 3.3V / GND | 不要接 5V |
| INMP441 | SCK / WS / SD | GPIO 4 / 5 / 8 | 麦克风时钟与数据 |
| INMP441 | L/R | GND | 固定左声道 |
| MAX98357A | VIN / GND | 5V / GND | 与舵机共用 5V |
| MAX98357A | BCLK / LRC / DIN | GPIO 10 / 11 / 9 | 独立一组时钟，避免与麦克风冲突 |
| MAX98357A | SD | 3.3V | 高电平不静音 |
| SG90（点头） | 信号 / 5V / GND | GPIO 12 / 5V / GND | 必须与 ESP32 **共地** |
| SG90（摇头） | 信号 / 5V / GND | GPIO 13 / 5V / GND | 同上 |
| WS2812B | DIN / 5V / GND | GPIO 14（串 330Ω）/ 5V / GND | 数据脚串电阻防干扰 |
| 按键 | 一端 / 另一端 | GPIO 15 / GND | 内部上拉，按下触发 |

**供电警告**：舵机转动瞬间电流可达 500mA+，务必用独立 5V 2A 电源，并把 ESP32、舵机、功放的 GND 全部连在一起；否则会出现重启或杂音。

## 三、烧录步骤

1. Arduino IDE → 文件 → 首选项 → 附加开发板管理器网址：
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
2. 工具 → 开发板 → 开发板管理器 → 搜索 `esp32` → 安装 **esp32 by Espressif Systems 3.x**
3. 库管理器安装：`ESP32-audioI2S`、`Adafruit NeoPixel`、`ESP32Servo`、`ArduinoJson`
4. 选择开发板 `ESP32S3 Dev Module`，打开 **PSRAM: OPI PSRAM**（关键！），USB CDC On Boot 按需开启
5. 打开 `esp32_robot.ino`，先改 `config.h` 里的 `SERVER_URL`（电脑局域网 IP，如 `http://192.168.1.100:3000`）与 `ACCESS_CODE`
6. 编译上传，打开串口监视器（115200）

## 四、首次配网

上电后如果连不上已保存的 WiFi，会自动开一个配置热点：

- 手机连接 WiFi `XiaoAi-Setup`，密码 `12345678`
- 浏览器打开 `http://192.168.4.1`
- 填家庭 WiFi 名称/密码、服务地址（本机或 Altare 线上地址）、访问码 → 保存并重启

之后每次上电自动连家里 WiFi，按一下 GPIO15 按键即可说话（默认录音 5 秒）。

## 五、工作流程

```
按按键 → INMP441 录 5 秒 16kHz PCM → 封装 WAV 上传 POST /api/robot/turn
       → 服务端 Whisper 识别 → 与网页同一套竞速 / 深度思考 / Stellar 人设生成回复
       → 解析动作指令（点头/摇头/挥手/开心/跳舞/前进…）→ 舵机 + WS2812B 执行
       → Kokoro-82M 开源音色合成 WAV/MP3 → GET /api/robot/audio/:id 流式播放
```

动作由 `robot.js` 从用户指令和回复中识别，支持：`nod 点头`、`shake 摇头`、`wave 挥手`、`happy 开心`、`dance 跳舞`、`blink 眨眼`、`forward/back/left/right/stop`（移动底盘预留）、`led 换灯效`、`idle 待机陪聊`。

## 六、与网页 20 项设置保持一致

`config.h` 里的 `ROBOT_SETTINGS_JSON` 会随每次请求发给服务端，包含性格、口吻、长度、温度、竞速窗口、音色等；网页里改了偏好后，把对应字段同步到这里即可。语音默认用 **开源 Kokoro-82M 女声晓晓**（`kokoro-xiaoxiao`），可换成 `kokoro-xiaoyi`（活泼女声）、`kokoro-xiaoni`（轻柔女声）、`kokoro-yunxi` / `kokoro-yunyang`（男声）。机器人返回的是 WAV/MP3，ESP32-audioI2S 都能直接播放。

## 七、常见问题

- **HTTP 502 / 语音识别失败**：本机需配置 `STT_API_KEY`（Groq Whisper）或 `ALTARE_API_KEY`；本机直连 Groq 可能被 Cloudflare 拦截，部署到 Altare 海外服务器后正常。临时调试可 POST JSON `{"text":"Stellar 挥个手"}` 绕过识别。
- **声音机械**：确认 `/api/tts` 返回 `kokoro-82m` 引擎；若退回 `fallback-online`，说明服务端没下载 Kokoro 模型或没装依赖，运行 `node ../tools/setup-kokoro.mjs` 和 `pip install kokoro-onnx soundfile "misaki[zh]"`。
- **播放没声音**：检查 MAX98357A 的 SD 脚是否接 3.3V、音量 `audio.setVolume(18)`、喇叭是否 4Ω。
- **舵机抖动/ESP32 重启**：5V 电源功率不足或没共地，换 5V 2A 独立供电。
- **上传报 PSRAM 错误**：开发板必须选 `ESP32S3 Dev Module` 并开启 `PSRAM: OPI PSRAM`。

## 八、本地快速自测（不用买硬件）

```bash
curl -X POST http://127.0.0.1:3000/api/robot/turn \
  -H "content-type: application/json" \
  -d '{"text":"Stellar，跟我挥个手吧","settings":{"voicePref":"kokoro-xiaoxiao"}}'
```

返回 JSON 中包含 `reply`、`action.name=wave`、`audioUrl`，再 GET `audioUrl` 即可听到自然音色回复。
