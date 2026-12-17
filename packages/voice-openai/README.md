# @vico/voice-openai

OpenAI 兼容形态的 ASR / TTS。

- 识别：`POST {base}/audio/transcriptions`（multipart 上传整段音频，同步返回 JSON）
- 合成：`POST {base}/audio/speech`（JSON 进，音频二进制出；支持分块转发给播放器）

## 适用对象

whisper-1、gpt-4o-transcribe、gpt-4o-mini-tts、tts-1，以及大量按同一形态提供服务的第三方网关。

## 用法

```ts
import {createOpenAiVoice} from '@vico/voice-openai';

const provider = createOpenAiVoice({
  asr: {path: '/audio/transcriptions'},
  tts: {defaultVoice: 'alloy', responseFormat: 'mp3'},
});

const {text} = await provider.transcribe!({
  model: {provider: 'openai', model: 'whisper-1', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-...'},
  params: {locale: 'zh'},
  audio: {buffer: bytes, mime: 'audio/webm;codecs=opus', filename: 'utterance.webm'},
});
```

`model` / `baseUrl` / `apiKey` 都来自 `model_configs` 那一行，包本身不读配置。

## 注意

- 识别只接受 webm / ogg / mp3 / m4a / wav；其它容器会抛 `bad_request`。
- 合成本质是「一句一次请求」，`streamSynthesize` 的收益在于首包更快，而不是边生成边改文本。
