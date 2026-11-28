import type { GeminiSemanticResultClient } from './GeminiSemanticResultResolver';
import {
  buildBaseChatMessages,
  classifyCommonHttpStatus,
  createOpenAICompatibleBrowserClient,
  testOpenAICompatibleConnection,
  type OpenAICompatibleClientOptions,
  type OpenAICompatibleProviderConfig,
} from './OpenAICompatibleBrowserClient';
import { DEEPSEEK_API_BASE_URL } from './SemanticPrompt';

// Historical adapter retained for archived experiments; formal runtime uses xAI.
const HISTORICAL_DEEPSEEK_PROVIDER = 'deepseek' as const;
const HISTORICAL_DEEPSEEK_MODEL = 'deepseek-flash' as const;

export type DeepSeekConnectionStatus =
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
  | 'unknown_error';

export type BrowserDeepSeekSemanticClientOptions = OpenAICompatibleClientOptions;

const DEEPSEEK_PROVIDER_CONFIG: OpenAICompatibleProviderConfig = {
  provider: HISTORICAL_DEEPSEEK_PROVIDER,
  displayName: 'DeepSeek',
  apiKeyPrefix: 'sk-',
  endpointUrl: `${DEEPSEEK_API_BASE_URL}/chat/completions`,
  defaultModel: HISTORICAL_DEEPSEEK_MODEL,
  defaultErrorMessage: 'DeepSeek 请求失败',
  includeReasoningTokens: true,
  extraTraceFields: () => ({ thinkingRequested: 'disabled' }),
  buildRequestBody: (request, modelName) => ({
    model: modelName,
    messages: buildBaseChatMessages(request),
    response_format: { type: 'json_object' },
    ...(request.config?.maxOutputTokens !== undefined ? { max_tokens: request.config.maxOutputTokens } : {}),
    // The task is structured extraction rather than free-form reasoning.
    thinking: { type: 'disabled' },
  }),
};

export const createBrowserDeepSeekSemanticClient = (
  apiKey: string,
  options: BrowserDeepSeekSemanticClientOptions = {},
): GeminiSemanticResultClient => createOpenAICompatibleBrowserClient(DEEPSEEK_PROVIDER_CONFIG, apiKey, options);

export const testDeepSeekConnection = (apiKeyOverride?: string): Promise<DeepSeekConnectionStatus> =>
  testOpenAICompatibleConnection(
    DEEPSEEK_PROVIDER_CONFIG,
    (key) => createBrowserDeepSeekSemanticClient(key),
    (status, message, name) =>
      classifyCommonHttpStatus(status, message, name, undefined, {
        separatePermission: true,
        supportOutputTruncated: false,
      }) as Exclude<DeepSeekConnectionStatus, 'unknown' | 'testing' | 'available'>,
    apiKeyOverride,
  );
