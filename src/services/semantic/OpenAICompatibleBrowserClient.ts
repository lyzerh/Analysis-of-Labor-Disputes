import type {
  GeminiResultGenerateRequest,
  GeminiSemanticResultClient,
} from './GeminiSemanticResultResolver';
import { readLlmRuntimeSettings } from './LlmRuntimeSettings';
import { traceSemantic } from './SemanticTracing';

export const CONNECTION_TIMEOUT_MS = 10_000;

export type BaseConnectionStatus =
  | 'unknown'
  | 'testing'
  | 'available'
  | 'invalid_key'
  | 'permission'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'model_unavailable'
  | 'network_error'
  | 'timeout'
  | 'output_truncated'
  | 'unknown_error';

type ConnectionDiagnosticCode =
  | 'missing_api_key'
  | 'provider_not_configured'
  | 'client_not_initialized'
  | 'missing_runtime_dependency';

export interface OpenAICompatibleClientOptions {
  caseId?: string;
  modelName?: string;
}

interface OpenAIContentPart {
  text?: string;
}

export interface OpenAIChatCompletionPayload {
  model?: string;
  error?: { message?: string };
  choices?: Array<{
    finish_reason?: string;
    native_finish_reason?: string;
    message?: {
      content?: string | Array<string | OpenAIContentPart>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    reasoning_tokens?: number;
    completion_tokens_details?: {
      reasoning_tokens?: number;
    };
  };
}

export interface OpenAICompatibleProviderConfig {
  provider: string;
  expectedProvider?: string;
  displayName: string;
  apiKeyPrefix: string;
  endpointUrl: string;
  defaultModel: string;
  defaultErrorMessage: string;
  includeReasoningTokens?: boolean;
  extraTraceFields?: (payload: OpenAIChatCompletionPayload) => Record<string, unknown>;
  buildRequestBody: (request: GeminiResultGenerateRequest, modelName: string) => Record<string, unknown>;
  testRequestConfig?: {
    temperature?: number;
    maxOutputTokens?: number;
  };
}

export const traceConnection = (message: string, details?: Record<string, unknown>): void => {
  const hostname = typeof window !== 'undefined' ? window.location?.hostname : undefined;
  if (hostname && /^(localhost|127\.0\.0\.1)$/.test(hostname)) {
    console.info(`[testConnection] ${message}${details ? ` ${JSON.stringify(details)}` : ''}`);
  }
};

const providerError = (
  message: string,
  status?: number,
  code?: string,
): Error & { status?: number; code?: string } => {
  const error = new Error(message) as Error & { status?: number; code?: string };
  error.status = status;
  error.code = code;
  return error;
};

const extractResponseText = (payload: OpenAIChatCompletionPayload): string => {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('');
  }
  return '';
};

export const buildBaseChatMessages = (
  request: GeminiResultGenerateRequest,
): Array<{ role: 'system' | 'user'; content: string }> => [
  ...(request.config?.systemInstruction
    ? [{ role: 'system' as const, content: request.config.systemInstruction }]
    : []),
  { role: 'user' as const, content: request.contents },
];

export const createOpenAICompatibleBrowserClient = (
  config: OpenAICompatibleProviderConfig,
  apiKey: string,
  options: OpenAICompatibleClientOptions = {},
): GeminiSemanticResultClient => ({
  models: {
    generateContent: async (request) => {
      traceConnection('before fetch');
      const response = await fetch(config.endpointUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(config.buildRequestBody(request, options.modelName ?? config.defaultModel)),
        signal: request.config?.abortSignal,
      });
      // Consume the body exactly once so development tracing and parsing see
      // the same provider response without attempting to reuse a stream.
      const body = await response.text();
      let payload: OpenAIChatCompletionPayload;
      let jsonParseSuccess = false;
      try {
        payload = body ? (JSON.parse(body) as OpenAIChatCompletionPayload) : {};
        jsonParseSuccess = true;
      } catch {
        payload = {};
      }
      traceConnection('provider response', {
        status: response.status,
        ok: response.ok,
        contentType: response.headers.get('content-type'),
        bodyLength: body.length,
        preview: body.slice(0, 120).replace(/\s+/g, ' '),
        jsonParseSuccess,
      });
      if (!response.ok) {
        const message = typeof payload.error?.message === 'string'
          ? payload.error.message
          : config.defaultErrorMessage;
        throw providerError(message, response.status);
      }
      const choice = payload.choices?.[0];
      const text = extractResponseText(payload).trim();
      const finishReason = choice?.finish_reason;
      const nativeFinishReason = choice?.native_finish_reason;
      if (jsonParseSuccess) {
        const usage = payload.usage;
        traceSemantic('providerResponse', {
          caseId: options.caseId ?? null,
          httpStatus: response.status,
          provider: config.provider,
          model: typeof payload.model === 'string' ? payload.model : config.defaultModel,
          ...(config.extraTraceFields ? config.extraTraceFields(payload) : {}),
          finishReason: finishReason ?? null,
          nativeFinishReason: nativeFinishReason ?? null,
          contentPresent: text.length > 0,
          contentLength: text.length,
          promptTokens: typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : null,
          completionTokens: typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : null,
          ...(config.includeReasoningTokens
            ? {
              reasoningTokens: typeof usage?.reasoning_tokens === 'number'
                ? usage.reasoning_tokens
                : typeof usage?.completion_tokens_details?.reasoning_tokens === 'number'
                  ? usage.completion_tokens_details.reasoning_tokens
                  : null,
            }
            : {}),
        });
      }
      if (finishReason === 'length' || nativeFinishReason === 'length') {
        let completeJson = false;
        if (text) {
          try {
            JSON.parse(text);
            completeJson = true;
          } catch {
            completeJson = false;
          }
        }
        if (!completeJson) {
          throw providerError(
            text
              ? `${config.displayName} semantic JSON output was truncated before completion`
              : `${config.displayName} semantic output was truncated before JSON content was generated`,
            response.status,
            'output_truncated',
          );
        }
      }
      return { text };
    },
  },
});

export const classifyCommonHttpStatus = (
  status: number | undefined,
  message: string,
  name?: string,
  code?: string,
  options: { separatePermission?: boolean; supportOutputTruncated?: boolean } = {},
): Exclude<BaseConnectionStatus, 'unknown' | 'testing' | 'available'> => {
  const normalized = message.toLowerCase();
  if (options.supportOutputTruncated && code === 'output_truncated') return 'output_truncated';
  if (name === 'AbortError'
    || status === 408
    || status === 504
    || normalized.includes('timeout')
    || normalized.includes('aborted')
    || normalized.includes('deadline')) return 'timeout';
  if (options.separatePermission) {
    if (status === 401
      || normalized.includes('api key')
      || normalized.includes('authentication')) return 'invalid_key';
    if (status === 403 || normalized.includes('permission')) return 'permission';
  } else if (status === 401
    || status === 403
    || normalized.includes('api key')
    || normalized.includes('authentication')
    || normalized.includes('permission')) {
    return 'invalid_key';
  }
  if (status === 404) return 'model_unavailable';
  if (status === 429 || normalized.includes('rate limit') || normalized.includes('quota')) return 'rate_limited';
  if (status !== undefined && status >= 500) return 'provider_unavailable';
  if (normalized.includes('network') || normalized.includes('fetch')) return 'network_error';
  return 'unknown_error';
};

export const testOpenAICompatibleConnection = async <TStatus extends string>(
  config: OpenAICompatibleProviderConfig,
  createClient: (apiKey: string) => GeminiSemanticResultClient,
  classifyStatus: (status: number | undefined, message: string, name?: string, code?: string) => TStatus,
  apiKeyOverride?: string,
  options: { includeProviderErrorCodeInTrace?: boolean } = {},
): Promise<TStatus | 'available' | 'invalid_key' | 'network_error' | 'unknown_error'> => {
  const runtimeSettings = readLlmRuntimeSettings();
  const apiKey = apiKeyOverride ?? runtimeSettings.apiKey ?? '';
  const trimmedKey = apiKey.trim();
  traceConnection('entered');
  traceConnection(`runtime enabled=${runtimeSettings.enabled}`);
  traceConnection(`apiKey present=${Boolean(trimmedKey)}`);
  traceConnection(
    `apiKey prefix=${trimmedKey.startsWith(config.apiKeyPrefix) ? config.apiKeyPrefix : trimmedKey ? 'other' : 'none'}`,
  );
  traceConnection(`provider=${config.provider}`);
  if (!trimmedKey) {
    traceConnection('early return', { errorCode: 'missing_api_key' satisfies ConnectionDiagnosticCode });
    return 'invalid_key';
  }
  if (config.expectedProvider && config.provider !== config.expectedProvider) {
    traceConnection('provider mismatch', { errorCode: 'provider_not_configured' satisfies ConnectionDiagnosticCode });
    return 'unknown_error';
  }
  if (typeof fetch !== 'function' || typeof AbortController !== 'function') {
    traceConnection('runtime dependency unavailable', { errorCode: 'missing_runtime_dependency' satisfies ConnectionDiagnosticCode });
    return 'network_error';
  }

  let controller: AbortController;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let fetchStarted = false;
  try {
    controller = new AbortController();
    traceConnection('creating client');
    const client = createClient(trimmedKey);
    traceConnection('client created');
    traceConnection('calling client.testConnection');
    fetchStarted = true;
    const request = client.models.generateContent({
      model: config.defaultModel,
      contents: 'Return JSON only: {"ok":true}',
      config: {
        responseMimeType: 'application/json',
        ...config.testRequestConfig,
        abortSignal: controller.signal,
        httpOptions: { timeout: CONNECTION_TIMEOUT_MS },
      },
    });
    const response = await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(Object.assign(new Error(`${config.displayName} connection timeout`), { name: 'AbortError' }));
        }, CONNECTION_TIMEOUT_MS);
      }),
    ]);
    return response.text ? 'available' : 'unknown_error';
  } catch (error) {
    const candidate = error as { status?: number; message?: string; name?: string; stack?: string; code?: string };
    const status = classifyStatus(
      candidate.status,
      candidate.message || `${config.displayName} connection failed`,
      candidate.name,
      candidate.code,
    );
    traceConnection('request failed', {
      errorCode: fetchStarted ? status : 'client_not_initialized',
      status: candidate.status,
      ...(options.includeProviderErrorCodeInTrace ? { providerErrorCode: candidate.code } : {}),
      name: candidate.name,
      message: candidate.message,
      stack: candidate.stack,
    });
    return status;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};
