#pragma once

// ============ 语音助手服务地址 ============
// 本机调试：电脑局域网 IP，例如 http://192.168.1.100:3000
// 云端部署：https://voice-agent.go.altare.global
#define SERVER_URL "http://192.168.1.100:3000"
#define ACCESS_CODE ""          // 与服务端 ACCESS_CODE 一致，留空表示未启用
#define ROBOT_NAME "Stellar"
#define RECORD_SECONDS 5        // 按住/点按后录音时长（秒）
#define SAMPLE_RATE 16000       // INMP441 采样率，Whisper 推荐 16kHz

// ============ 引脚（ESP32-S3-DevKitC-1） ============
// 麦克风 INMP441
#define PIN_MIC_SCK   4
#define PIN_MIC_WS    5
#define PIN_MIC_SD    8
// 功放 MAX98357A（与麦克风使用独立时钟脚，避免冲突）
#define PIN_AMP_BCLK  10
#define PIN_AMP_LRC   11
#define PIN_AMP_DIN   9
// 舵机 SG90（点头 / 摇头）
#define PIN_SERVO_NOD 12
#define PIN_SERVO_SHAKE 13
// WS2812B 表情灯带
#define PIN_NEOPIXEL  14
#define NUM_PIXELS    12
// 说话按键（按下开始录音，松开或到时自动发送；板载 BOOT 键也可复用）
#define PIN_BUTTON    15

// ============ 20 项设定同步到机器人 ============
// 随每次 /api/robot/turn 请求一起发送给服务端，与网页设置一致
#define ROBOT_SETTINGS_JSON \
  "{\"persona\":\"stellar\",\"tone\":\"sweet\",\"replyLength\":\"adaptive\"," \
  "\"temperature\":0.7,\"maxTokens\":1200,\"deepMode\":\"auto\",\"webSearch\":true," \
  "\"raceGraceMs\":800,\"routeTimeoutMs\":20000,\"historyLimit\":12," \
  "\"voicePref\":\"kokoro-xiaoxiao\",\"rate\":1.15,\"pitch\":1.1}"
