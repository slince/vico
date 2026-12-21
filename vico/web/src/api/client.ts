const BASE_URL = '/api/v1';

/** 带 HTTP 状态码的请求错误，供调用方按 4xx 语义分支（如 409 压缩进行中、501 未配置） */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** 带认证的 API 请求 — 通过 session cookie 自动携带凭据 */
export async function api<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> || {}),
  };
  // FormData 需要浏览器自动设置 Content-Type（含 boundary），不要覆盖
  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    if (res.status === 401) {
      console.warn('[api] 收到 401，会话可能失效，暂不跳转登录页', { path, url: res.url, status: res.status });
      throw new Error('Unauthorized');
    }
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.error || `API error: ${res.status}`, res.status);
  }

  return res.json();
}

