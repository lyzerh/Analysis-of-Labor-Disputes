import type { GeminiSemanticResultClient } from './GeminiSemanticResultResolver';
import {
  buildBaseChatMessages,
  classifyCommonHttpStatus,
  createOpenAICompatibleBrowserClient,
  testOpenAICompatibleConnection,
  type OpenAICompatibleClientOptions,
  type OpenAICompatibleProviderConfig,
} from './OpenAICompatibleBrowserClient';
import { SEMANTIC_OPENROUTER_MODEL, SEMANTIC_OPENROUTER_PROVIDER } from './SemanticPrompt';

export type OpenRouterConnectionStatus =
  | 'unknown'
  | 'testing'
  | 'available'
  | 'invalid_key'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'model_unavailable'
  | 'network_error'
  | 'timeout'
  | 'unknown_error';

export type BrowserOpenRouterSemanticClientOptions = OpenAICompatibleClientOptions;

const OPENROUTER_PROVIDER_CONFIG: OpenAICompatibleProviderConfig = {
  provider: SEMANTIC_OPENROUTER_PROVIDER,
  expectedProvider: 'openrouter',
  displayName: 'OpenRouter',
  apiKeyPrefix: 'sk-or-',
  endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
  defaultModel: SEMANTIC_OPENROUTER_MODEL,
  defaultErrorMessage: 'OpenRouter 请求失败',
  testRequestConfig: {
    temperature: 0,
  },
  buildRequestBody: (request, modelName) => ({
    model: modelName,
    messages: buildBaseChatMessages(request),
    ...(request.config?.temperature !== undefined ? { temperature: request.config.temperature } : {}),
    ...(request.config?.maxOutputTokens !== undefined ? { max_tokens: request.config.maxOutputTokens } : {}),
  }),
};

export const createBrowserOpenRouterSemanticClient = (
  apiKey: string,
  options: BrowserOpenRouterSemanticClientOptions = {},
): GeminiSemanticResultClient => createOpenAICompatibleBrowserClient(OPENROUTER_PROVIDER_CONFIG, apiKey, options);

export const testOpenRouterConnection = (apiKeyOverride?: string): Promise<OpenRouterConnectionStatus> =>
  testOpenAICompatibleConnection(
    OPENROUTER_PROVIDER_CONFIG,
    (key) => createBrowserOpenRouterSemanticClient(key),
    (status, message, name) =>
      classifyCommonHttpStatus(status, message, name, undefined, {
        separatePermission: false,
        supportOutputTruncated: false,
      }) as Exclude<OpenRouterConnectionStatus, 'unknown' | 'testing' | 'available'>,
    apiKeyOverride,
  );
