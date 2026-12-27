/*
 * Stellar · ESP32-S3 自制语音机器人固件
 * ------------------------------------------------------------
 * 配套服务端：voice-agent（/api/robot/turn + /api/robot/audio/:id）
 * 开发环境：Arduino IDE + Arduino-ESP32 3.x + 库：
 *   ESP32-audioI2S / Adafruit NeoPixel / ESP32Servo / ArduinoJson
 * 详细接线与采购清单见同目录 README.md
 */
#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <ESP_I2S.h>
#include <Audio.h>
#include <ESP32Servo.h>
#include <Adafruit_NeoPixel.h>
#include <ArduinoJson.h>
#include "config.h"

// ---------------- 音频 / 舵机 / 灯带 ----------------
I2SClass micI2S;
Audio audio;
Servo servoNod;
Servo servoShake;
Adafruit_NeoPixel strip(NUM_PIXELS, PIN_NEOPIXEL, NEO_GRB + NEO_KHZ800);
Preferences prefs;
WebServer web(80);

String g_ssid = "";
String g_pass = "";
String g_server = SERVER_URL;
String g_code = ACCESS_CODE;

volatile bool btnPressed = false;
bool isRecording = false;
bool isSpeaking = false;
unsigned long lastBtnMs = 0;
unsigned long recordStartMs = 0;
uint8_t *pcmBuf = nullptr;
size_t pcmBytes = 0;

// ---------------- 状态灯 ----------------
void ledAll(uint8_t r, uint8_t g, uint8_t b) {
  for (int i = 0; i < NUM_PIXELS; i++) strip.setPixelColor(i, strip.Color(r, g, b));
  strip.show();
}
void ledBreath(uint8_t r, uint8_t g, uint8_t b, uint8_t base = 40) {
  static unsigned long t = 0;
  if (millis() - t < 45) return;
  t = millis();
  uint8_t v = base + (uint8_t)((sin(t / 380.0) + 1) * 55);
  ledAll(r * v / 255, g * v / 255, b * v / 255);
}
void ledRainbow() {
  static unsigned long t = 0;
  if (millis() - t < 40) return;
  t = millis();
  for (int i = 0; i < NUM_PIXELS; i++) {
    uint32_t c = strip.ColorHSV((uint16_t)((t * 4 + i * 6500) % 65536), 180, 130);
    strip.setPixelColor(i, c);
  }
  strip.show();
}
void ledByTheme(const String &theme) {
  if (theme == "warm-gold") ledAll(255, 170, 60);
  else if (theme == "soft-pink" || theme == "rainbow") ledRainbow();
  else if (theme == "soft-blue" || theme == "blue" || theme == "cyan") ledAll(60, 170, 255);
  else if (theme == "green") ledAll(60, 230, 120);
  else if (theme == "red") ledAll(255, 70, 70);
  else ledAll(255, 120, 180);
}

// ---------------- 舵机动作 ----------------
void servoMove(int nodDeg, int shakeDeg, int delayMs = 260) {
  servoNod.write(nodDeg);
  servoShake.write(shakeDeg);
  delay(delayMs);
}
void doAction(const String &name, const String &led) {
  ledByTheme(led);
  if (name == "nod") {
    servoMove(95, 90); servoMove(65, 90, 180); servoMove(95, 90);
  } else if (name == "shake") {
    servoMove(95, 60); servoMove(95, 120, 180); servoMove(95, 90);
  } else if (name == "wave") {
    for (int i = 0; i < 4; i++) { servoMove(95, 55, 140); servoMove(95, 125, 140); }
    servoMove(95, 90, 120);
  } else if (name == "happy" || name == "dance") {
    for (int i = 0; i < 3; i++) { servoMove(70, 65, 160); servoMove(110, 115, 160); }
    servoMove(95, 90, 120);
  } else if (name == "blink") {
    servoMove(75, 90, 120); servoMove(95, 90, 120);
  } else if (name == "forward" || name == "back" || name == "left" || name == "right") {
    servoMove(80, 90, 150); servoMove(95, 90, 150);
  } else if (name == "stop") {
    servoMove(95, 90, 120);
  }
}

// ---------------- 配网门户 ----------------
void handleRoot() {
  String html = "<!doctype html><meta charset='utf-8'><title>Stellar 配网</title>"
    "<h2>Stellar · 家庭 WiFi 配网</h2>"
    "<form action='/save' method='post'>"
    "WiFi 名称：<input name='s' value='" + g_ssid + "'><br>"
    "WiFi 密码：<input name='p' type='password'><br>"
    "服务地址：<input name='u' value='" + g_server + "'><br>"
    "访问码（无则留空）：<input name='c' value='" + g_code + "'><br>"
    "<button type='submit'>保存并重启</button></form>";
  web.send(200, "text/html; charset=utf-8", html);
}
void handleSave() {
  g_ssid = web.arg("s");
  g_pass = web.arg("p");
  g_server = web.arg("u");
  g_code = web.arg("c");
  prefs.putString("ssid", g_ssid);
  prefs.putString("pass", g_pass);
  prefs.putString("server", g_server);
  prefs.putString("code", g_code);
  web.send(200, "text/html; charset=utf-8", "<h3>已保存，正在重启连接…</h3>");
  delay(500);
  ESP.restart();
}
void startConfigPortal() {
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP("XiaoAi-Setup", "12345678");
  web.on("/", handleRoot);
  web.on("/save", handleSave);
  web.begin();
  Serial.println("配置页：连接 WiFi XiaoAi-Setup (密码 12345678)，打开 http://192.168.4.1");
}

// ---------------- 录音 ----------------
void startRecording() {
  micI2S.end();
  micI2S.setPins(PIN_MIC_SCK, PIN_MIC_WS, PIN_MIC_SD);
  if (!micI2S.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_16BIT,
                    I2S_SLOT_MODE_MONO, I2S_STD_SLOT_LEFT)) {
    Serial.println("I2S mic init failed");
    return;
  }
  pcmBytes = SAMPLE_RATE * 2 * RECORD_SECONDS;
  if (!pcmBuf) {
    pcmBuf = (uint8_t *)heap_caps_malloc(pcmBytes, MALLOC_CAP_SPIRAM);
    if (!pcmBuf) pcmBuf = (uint8_t *)malloc(pcmBytes);
  }
  if (!pcmBuf) {
    Serial.println("No memory for PCM buffer");
    micI2S.end();
    return;
  }
  size_t got = 0;
  while (got < pcmBytes) {
    int r = micI2S.read(pcmBuf + got, min((size_t)1024, pcmBytes - got));
    if (r > 0) got += r;
    else delay(1);
    if (millis() - recordStartMs > (RECORD_SECONDS + 3) * 1000) break;
  }
  pcmBytes = got;  // 实际录到的字节数
  micI2S.end();
  Serial.printf("recorded %u bytes\n", (unsigned)pcmBytes);
}

void writeWavHeader(uint8_t *out, size_t dataBytes) {
  uint32_t byteRate = SAMPLE_RATE * 1 * 2;
  memcpy(out, "RIFF", 4);
  uint32_t riffSize = 36 + dataBytes;
  memcpy(out + 4, &riffSize, 4);
  memcpy(out + 8, "WAVEfmt ", 8);
  uint32_t sub1 = 16; memcpy(out + 16, &sub1, 4);
  uint16_t fmt = 1, ch = 1, bits = 16;
  memcpy(out + 20, &fmt, 2);
  memcpy(out + 22, &ch, 2);
  uint32_t sr = SAMPLE_RATE; memcpy(out + 24, &sr, 4);
  memcpy(out + 28, &byteRate, 4);
  uint16_t blockAlign = 2; memcpy(out + 32, &blockAlign, 2);
  memcpy(out + 34, &bits, 2);
  memcpy(out + 36, "data", 4);
  uint32_t dataSize = dataBytes; memcpy(out + 40, &dataSize, 4);
}

// ---------------- 一次请求：识别 → 对话 → 动作 → 朗读 ----------------
void sendToRobot() {
  if (WiFi.status() != WL_CONNECTED || !pcmBuf || pcmBytes < 1000) {
    Serial.println("WiFi or audio not ready");
    return;
  }
  const char *boundary = "----XiaoAiBoundary";
  String url = g_server + "/api/robot/turn";
  HTTPClient http;
  http.begin(url);
  http.setTimeout(45000);
  http.addHeader("Content-Type", String("multipart/form-data; boundary=") + boundary);
  if (g_code.length()) http.addHeader("x-access-code", g_code);

  String head = "--" + String(boundary) + "\r\n"
    "Content-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n"
    "Content-Type: audio/wav\r\n\r\n";
  String tail = "\r\n--" + String(boundary) + "--\r\n";
  size_t total = head.length() + 44 + pcmBytes + tail.length();
  uint8_t *body = (uint8_t *)heap_caps_malloc(total, MALLOC_CAP_SPIRAM);
  if (!body) { Serial.println("No memory for HTTP body"); http.end(); return; }
  size_t pos = 0;
  memcpy(body + pos, head.c_str(), head.length()); pos += head.length();
  writeWavHeader(body + pos, pcmBytes); pos += 44;
  memcpy(body + pos, pcmBuf, pcmBytes); pos += pcmBytes;
  memcpy(body + pos, tail.c_str(), tail.length()); pos += tail.length();

  int code = http.POST(body, pos);
  free(body);
  if (code != 200) {
    Serial.printf("robot turn HTTP %d: %s\n", code, http.getString().c_str());
    http.end();
    ledAll(255, 60, 60); delay(600);
    return;
  }
  String resp = http.getString();
  http.end();

  DynamicJsonDocument doc(4096);
  if (deserializeJson(doc, resp)) {
    Serial.println("bad JSON: " + resp);
    return;
  }
  String reply = doc["reply"] | "";
  String action = doc["action"]["name"] | "idle";
  String led = doc["action"]["led"] | "breath";
  String audioUrl = doc["audioUrl"] | "";
  Serial.println("Stellar：" + reply + " | action=" + action);

  doAction(action, led);
  if (audioUrl.length()) {
    String full = g_server + audioUrl;
    if (g_code.length()) full += "?code=" + g_code;
    isSpeaking = true;
    audio.connecttohost(full.c_str());
  }
}

// ---------------- 播放回调 ----------------
void audio_info(const char *info) { Serial.print("audio: "); Serial.println(info); }
void audio_eof_stream(const char *info) {
  isSpeaking = false;
  Serial.println("playback finished");
}

// ---------------- 按键中断 ----------------
void IRAM_ATTR onButton() {
  unsigned long now = millis();
  if (now - lastBtnMs > 350) {
    lastBtnMs = now;
    btnPressed = true;
  }
}

void setup() {
  Serial.begin(115200);
  prefs.begin("xiaoai", false);
  g_ssid = prefs.getString("ssid", "");
  g_pass = prefs.getString("pass", "");
  g_server = prefs.getString("server", SERVER_URL);
  g_code = prefs.getString("code", ACCESS_CODE);

  strip.begin();
  ledAll(255, 120, 180);
  servoNod.attach(PIN_SERVO_NOD, 500, 2400);
  servoShake.attach(PIN_SERVO_SHAKE, 500, 2400);
  servoMove(95, 90, 100);

  audio.setPinOut(PIN_AMP_BCLK, PIN_AMP_LRC, PIN_AMP_DIN);
  audio.setVolume(18);
  audio.oninfo(audio_info);
  audio.oneofstream(audio_eof_stream);

  pinMode(PIN_BUTTON, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_BUTTON), onButton, FALLING);

  if (g_ssid.length()) {
    WiFi.begin(g_ssid.c_str(), g_pass.c_str());
    for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) {
      delay(250);
      ledBreath(80, 160, 255);
    }
  }
  if (WiFi.status() != WL_CONNECTED) startConfigPortal();
  else Serial.println("WiFi OK, IP=" + WiFi.localIP().toString());
}

void loop() {
  if (web.status()) web.handleClient();
  audio.loop();

  if (isSpeaking) { ledBreath(255, 130, 190, 70); return; }
  if (isRecording) { ledBreath(90, 200, 255, 60); return; }

  ledBreath(255, 120, 180, 30);

  if (btnPressed) {
    btnPressed = false;
    isRecording = true;
    recordStartMs = millis();
    Serial.println("listening...");
    startRecording();
    isRecording = false;
    if (pcmBytes > 1000) sendToRobot();
  }
}
