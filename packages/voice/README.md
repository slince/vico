# @vico/voice

语音能力的**契约层**：只有类型、错误、参数合并、注册表和几个音频小工具，不发请求、不碰数据库、零运行时依赖。

## 为什么单独一个包

厂商包（`@vico/voice-openai` / `@vico/voice-minimax` / `@vico/voice-volcengine`）彼此不 import，只依赖本包。删掉任意一个厂商包，其余包依然能编译。

## 主要导出

| 导出 | 用途 |
|---|---|
| `VoiceProvider` | 厂商实现要满足的接口：`transcribe` / `synthesize` / `streamSynthesize` / `openAsrSession`，全部可选 |
| `VoiceModelSpec` | 一次调用需要的模型信息（provider / model / baseUrl / apiKey / appId / params） |
| `VoiceCapabilityError` | 带 `code` 的错误：`unsupported_provider` / `unsupported_mode` / `bad_request` / `upstream_error` |
| `mergeVoiceParams` | 把 `model_configs.params` 与 Agent 覆盖项合并成一个扁平参数 |
| `createVoiceRegistry` | 按 provider 字符串查实现，查不到抛 `unsupported_provider` |
| `formatForMime` / `audioFilename` | 浏览器 MIME → 容器格式 / 上传文件名 |

## 错误码与 HTTP 状态码的约定

| code | 上层行为 |
|---|---|
| `unsupported_provider` | 501，提示去配置里换厂商 |
| `unsupported_mode` | 501，厂商支持语音但不支持这个模式 |
| `bad_request` | 400，参数或音频格式不对 |
| `upstream_error` | 502，厂商侧问题 |

## 新增一个厂商

```ts
import type {VoiceProvider} from '@vico/voice';

export function createFooVoice(): VoiceProvider {
  return {
    id: 'foo',
    modes: ['http'],
    async synthesize({model, params, text}) {
      // ...
      return {buffer, mime: 'audio/mpeg', durationMs: 0};
    },
  };
}
```

然后在 `@vico/server` 的 `voice/registry.ts` 里 `registry.register(createFooVoice())`。
