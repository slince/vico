/**
 * 火山语音的凭证与请求头。
 *
 * 火山目前有两代控制台，鉴权方式不同，这里统一收敛：
 *   - 新版控制台：只有一个 API Key → `X-Api-Key`
 *   - 旧版控制台：App ID + Access Token → `X-Api-App-Id` + `X-Api-Access-Key`
 *
 * 为了不额外加数据库列，`api_key` 字段同时承担两种含义：
 *   - 填 `appid:token` → 按旧版双头鉴权解析
 *   - 填其它值 → 当作新版 API Key 单头鉴权
 *
 * 这个约定写在 README 里，配置的人一眼能看懂。
 */
import { VoiceCapabilityError, type VoiceModelSpec } from '@vico/voice';

export interface VolcCredentials {
  /** 新版控制台 API Key */
  apiKey?: string;
  /** 旧版控制台 App ID */
  appId?: string;
  /** 旧版控制台 Access Token */
  accessToken?: string;
}

export interface VolcCredentialOverrides {
  apiKey?: string;
  appId?: string;
  accessToken?: string;
}

/** 新版控制台的 API Key 一般以固定前缀开头，用来和 `appid:token` 区分 */
const API_KEY_PREFIXES = ['sk-', 'ak-'];

/**
 * 解析凭证。
 *
 * 优先级：显式覆盖 > spec 字段 > `api_key` 里的 `appid:token` 约定。
 *
 * @throws {VoiceCapabilityError} 完全没有可用凭证
 */
export function resolveCredentials(
  spec: VoiceModelSpec,
  overrides: VolcCredentialOverrides = {},
): VolcCredentials {
  const appId = overrides.appId ?? spec.appId;
  const accessToken = overrides.accessToken ?? spec.accessToken;
  if (appId && accessToken) return {appId, accessToken};

  const raw = (overrides.apiKey ?? spec.apiKey ?? '').trim();
  if (!raw) {
    throw new VoiceCapabilityError('火山语音缺少凭证：请填写 API Key，或 App ID:Access Token', 'bad_request');
  }

  // `appid:token` 形式（旧版控制台）
  const looksLikeApiKey = API_KEY_PREFIXES.some((prefix) => raw.startsWith(prefix));
  const separator = raw.indexOf(':');
  if (!looksLikeApiKey && separator > 0 && separator < raw.length - 1) {
    return {appId: raw.slice(0, separator), accessToken: raw.slice(separator + 1)};
  }

  return {apiKey: raw};
}

/**
 * 构造鉴权头。
 *
 * 新版有 API Key 就用单头；否则退回双头。两者都给时优先单头（新版控制台）。
 */
export function authHeaders(credentials: VolcCredentials): Record<string, string> {
  if (credentials.apiKey) return {'X-Api-Key': credentials.apiKey};
  if (credentials.appId && credentials.accessToken) {
    return {
      'X-Api-App-Id': credentials.appId,
      'X-Api-Access-Key': credentials.accessToken,
    };
  }
  throw new VoiceCapabilityError('火山语音凭证不完整', 'bad_request');
}

/** 从 spec.params 里取字符串参数（厂商级覆盖，如自定义 endpoint / resource_id） */
export function paramString(
  spec: VoiceModelSpec,
  key: string,
  fallback?: string,
): string | undefined {
  const value = spec.params?.[key];
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}
