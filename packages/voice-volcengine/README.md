# @vico/voice-volcengine

火山引擎（豆包语音）语音实现，**HTTP 与 WS 两种模式都已实现**。

## 能力矩阵

| 能力 | 模式 | 接口 | 说明 |
|---|---|---|---|
| 合成 `synthesize` / `streamSynthesize` | http | `POST /api/v3/tts/unidirectional` | HTTP Chunked，JSON 行里 `data` 为 base64 音频 |
| 合成 `synthesize` / `streamSynthesize` | ws | `wss://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming-input` | Seed TTS 3.0，事件 `init` / `text` / `close` → `ready` / `audio` / `final` |
| 识别 `transcribe` | http | `POST /api/v3/auc/bigmodel/recognize/flash` | 同步返回，支持 wav / mp3 / ogg / m4a |
| 识别 `openAsrSession` | ws | `wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime` | JSON 事件，VAD 断句，喂 PCM |

默认 `ttsMode: 'http'`：一句话一次请求已经够快，协议面也小。要「一次连接连续合成、随时打断」再切 `'ws'`。

## 凭证怎么填

`model_configs.api_key` 一个字段承担两种含义，**不需要加数据库列**：

| 控制台 | 填法 | 实际发出的请求头 |
|---|---|---|
| 新版（API Key 管理） | `你的API Key` | `X-Api-Key` |
| 旧版（App ID + Access Token） | `AppID:AccessToken` | `X-Api-App-Id` + `X-Api-Access-Key` |

判定规则：值里含 `:` 且不是 `sk-` / `ak-` 开头时按旧版双头解析，否则当 API Key。想避免歧义可以显式传 `appId` / `accessToken` 覆盖项。

## 音色（voice_id）

火山合成必须指定音色，优先级：

1. Agent 配置页的 `voice_id`
2. 模型 `params.voice_id`
3. 包内兜底：`zh_female_vv_uranus_bigtts`（HTTP）/ 无兜底（WS，缺了直接报 `bad_request`）

## 资源 ID

新版控制台按模型版本计费，请求头 `X-Api-Resource-Id` 决定走哪个版本：

| 场景 | 默认值 | 覆盖方式 |
|---|---|---|
| TTS | `seed-tts-2.0` | `params.resource_id` 或 `resourceIds.tts` |
| ASR（极速版） | `volc.bigasr.auc_turbo` | `params.resource_id` 或 `resourceIds.asr` |

音频复刻音色要把 TTS 的资源 ID 换成 `seed-icl-2.0`。

## 已知限制（会明确报错，不会静默失败）

- **`webm` 不能走 HTTP 极速版识别**：火山只吃 wav / mp3 / ogg / m4a。Chrome 的 MediaRecorder 默认产出 `audio/webm;codecs=opus`，直接发会被拒（`bad_request`，提示改用 ogg 录制或换识别模型）。要彻底解决有两条路：前端把 `PREFERRED_MIME` 首选改成 `audio/ogg;codecs=opus`，或服务端接一路「webm → PCM → WS 实时识别」。
- **WS 实时识别要裸 PCM**：`openAsrSession` 的 `audio.format` 只认 `pcm` / `wav`，采样率按 16k 传最稳。
- **WS 合成只支持 3.0 音色**：2.0 / 1.0 音色在 `streaming-input` 上不可用，混用会报错。

## 自定义地址

内网代理或灰度环境可以覆盖：

```ts
createVolcengineVoice({
  endpoints: {ttsHttp: 'https://proxy/api/v3/tts/unidirectional', ttsWs: 'wss://proxy'},
  resourceIds: {tts: 'seed-icl-2.0'},
  ttsMode: 'http',
});
```

也可以把 `endpoint` / `resource_id` / `voice_id` 写进模型 `params`，按模型分别配置。
