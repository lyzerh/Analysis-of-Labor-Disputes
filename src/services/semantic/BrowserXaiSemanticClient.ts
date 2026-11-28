import type { GeminiSemanticResultClient } from './GeminiSemanticResultResolver';
import {
  buildBaseChatMessages,
  classifyCommonHttpStatus,
  createOpenAICompatibleBrowserClient,
  testOpenAICompatibleConnection,
  type OpenAICompatibleClientOptions,
  type OpenAICompatibleProviderConfig,
} from './OpenAICompatibleBrowserClient';
import {
  SEMANTIC_LLM_MODEL,
  SEMANTIC_LLM_PROVIDER,
  XAI_API_BASE_URL,
} from './SemanticPrompt';

export type XaiConnectionStatus =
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

export type BrowserXaiSemanticClientOptions = OpenAICompatibleClientOptions;

const CONNECTION_MAX_OUTPUT_TOKENS = 1_024;

const XAI_PROVIDER_CONFIG: OpenAICompatibleProviderConfig = {
  provider: SEMANTIC_LLM_PROVIDER,
  expectedProvider: 'xai',
  displayName: 'xAI',
  apiKeyPrefix: 'xai-',
  endpointUrl: `${XAI_API_BASE_URL}/chat/completions`,
  defaultModel: SEMANTIC_LLM_MODEL,
  defaultErrorMessage: 'xAI 请求失败',
  includeReasoningTokens: true,
  testRequestConfig: {
    maxOutputTokens: CONNECTION_MAX_OUTPUT_TOKENS,
  },
  buildRequestBody: (request, modelName) => ({
    model: modelName,
    messages: buildBaseChatMessages(request),
    response_format: request.config?.responseJsonSchema
      ? {
        type: 'json_schema',
        json_schema: {
          name: 'semantic_resolution_result',
          strict: true,
          schema: request.config.responseJsonSchema,
        },
      }
      : { type: 'json_object' },
    ...(request.config?.temperature !== undefined ? { temperature: request.config.temperature } : {}),
    ...(request.config?.maxOutputTokens !== undefined ? { max_tokens: request.config.maxOutputTokens } : {}),
    stream: false,
  }),
};

export const createBrowserXaiSemanticClient = (
  apiKey: string,
  options: BrowserXaiSemanticClientOptions = {},
): GeminiSemanticResultClient => createOpenAICompatibleBrowserClient(XAI_PROVIDER_CONFIG, apiKey, options);

export const testXaiConnection = (apiKeyOverride?: string): Promise<XaiConnectionStatus> =>
  testOpenAICompatibleConnection(
    XAI_PROVIDER_CONFIG,
    (key) => createBrowserXaiSemanticClient(key),
    (status, message, name, code) =>
      classifyCommonHttpStatus(status, message, name, code, {
        separatePermission: true,
        supportOutputTruncated: true,
      }),
    apiKeyOverride,
    { includeProviderErrorCodeInTrace: true },
  );
