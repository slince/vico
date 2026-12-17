# @vico/voice-minimax

MiniMax T2A v2 语音合成。

## 和 OpenAI 形态的三点差异（也是单独成包的理由）

1. 音频在 JSON 的 `data.audio` 字段里，是 **hex 字符串**而不是二进制流；
2. 业务错误走 HTTP 200 + `base_resp.status_code`，只看状态码会把失败当成功；
3. 语速字段是 0.5–2 的倍率，但字段名与取值范围都与 OpenAI 不同。

## 用法

```ts
import {createMinimaxVoice} from '@vico/voice-minimax';

const provider = createMinimaxVoice({
  baseUrl: 'https://api.minimaxi.com/v1', // 不传则用 spec.baseUrl
  defaultVoice: 'female-shaonv',
});

const {buffer, mime} = await provider.synthesize!({
  model: {provider: 'minimax', model: 'speech-2.5-hd', baseUrl: 'https://api.minimaxi.com/v1', apiKey: '...'},
  params: {voice_id: 'female-shaonv', speed: 1.1, sample_rate: 32000},
  text: '你好，这是一段测试。',
});
```

## GroupId

部分账号的 URL 必须带 `?GroupId=`。两种填法，任选其一：

- 把 GroupId 拼在 `base_url` 里：`https://api.minimaxi.com/v1?GroupId=123456`
- 或写进模型 `params.group_id`，包会自动拼到 query 上。

## 流式

`streamSynthesize` 走 `stream: true`，解析 SSE 的 `data: {json}` 行，逐块解码 hex 后写给调用方。
