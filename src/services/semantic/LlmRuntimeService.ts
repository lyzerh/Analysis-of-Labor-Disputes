import type { AnalysisCaseRecord, RawDocument } from '../../types';
import { LaborInfoParserAdapter } from '../parser/LaborInfoParserAdapter';
import { createBrowserXaiSemanticClient } from './BrowserXaiSemanticClient';
import { GeminiSemanticResultResolver } from './GeminiSemanticResultResolver';
import { readLlmRuntimeSettings, isLlmAvailable, type LlmRuntimeSettings } from './LlmRuntimeSettings';
import {
  enqueueSemanticReviewItem,
  createSemanticReviewItemFromAudit,
  type SemanticReviewItem,
} from './SemanticReviewQueue';
import {
  appendSemanticTechnicalFailure,
  failureStageForCode,
  type SemanticTechnicalFailure,
} from './SemanticTechnicalFailureStorage';
import {
  resolveUnresolvedSemanticTaskWithAudit,
} from './SemanticResolutionOrchestrator';
import type {
  SemanticJudgmentItem,
  SemanticParty,
  SemanticTaskClaim,
  UnresolvedSemanticTask,
} from './SemanticResult';
import {
  SEMANTIC_LLM_MODEL,
  SEMANTIC_LLM_PROVIDER,
  SEMANTIC_LLM_TIMEOUT_MS,
  SEMANTIC_MAX_OUTPUT_TOKENS,
  SEMANTIC_RESULT_PROMPT_VERSION,
} from './SemanticPrompt';
import {
  saveAcceptedSemanticEntry,
  type AcceptedSemanticEntry,
} from './SemanticAcceptedStorage';
import type { SemanticLocalAuditResult } from './SemanticResultAudit';
import type { SemanticResolutionResult } from './SemanticResult';
import { executableUnresolvedReferences, hasExecutableSemanticTask } from './SemanticTaskEligibility';
import { traceSemantic } from './SemanticTracing';
import { TECHNICAL_RESOLVER_ERROR_CODES } from './SemanticWorkflowState';
import { buildClaimIdentity } from '../gold/ClaimIdentity';

export type SingleCaseSemanticRunStatus = 'safe' | 'review' | 'technical_failure' | 'awaiting_llm' | 'blocked';

export interface SingleCaseSemanticRunResult {
  status: SingleCaseSemanticRunStatus;
  message: string;
  auditReasonCodes?: string[];
  technicalFailure?: SemanticTechnicalFailure;
  reviewItem?: SemanticReviewItem;
  semanticResult?: SemanticResolutionResult;
  audit?: SemanticLocalAuditResult;
}

/**
 * Runs the current production semantic resolver without applying workflow
 * side effects.  Gold benchmark and other read-only experiments use this
 * boundary so they still share the active provider, prompt, schema, contract
 * validation, and audit path without creating review items or technical
 * failure records.
 */
export const resolveSemanticTaskForBenchmark = async (
  task: UnresolvedSemanticTask,
  settings: LlmRuntimeSettings = readLlmRuntimeSettings(),
): Promise<Awaited<ReturnType<typeof resolveUnresolvedSemanticTaskWithAudit>>> => {
  if (!isLlmAvailable(settings)) {
    throw new Error('当前 AI 服务 API Key 未配置或 AI 未启用');
  }
  const apiKey = settings.apiKey!;
  const resolver = new GeminiSemanticResultResolver({
    apiKey,
    provider: SEMANTIC_LLM_PROVIDER,
    modelName: SEMANTIC_LLM_MODEL,
    promptVersion: SEMANTIC_RESULT_PROMPT_VERSION,
    timeoutMs: SEMANTIC_LLM_TIMEOUT_MS,
    maxOutputTokens: SEMANTIC_MAX_OUTPUT_TOKENS,
    client: createBrowserXaiSemanticClient(apiKey),
  });
  return resolveUnresolvedSemanticTaskWithAudit(task, resolver);
};

/**
 * Projects only the semantic workflow state of a case after a single run.
 * Parser facts, outcomes, provenance, and analysis-set membership remain
 * untouched; this closes the gap between the AI job result and the pipeline
 * stage cards shown in Case Analysis.
 */
export const applySingleCaseSemanticRunState = (
  record: AnalysisCaseRecord,
  result: SingleCaseSemanticRunResult,
): AnalysisCaseRecord => {
  if (result.status === 'technical_failure' && result.technicalFailure) {
    return {
      ...record,
      semanticResolutionStatus: 'technical_failure',
      semanticResolutionErrorCode: result.technicalFailure.failureCode,
    };
  }
  if (result.status === 'review') {
    return {
      ...record,
      semanticResolutionStatus: 'needs_review',
      semanticResolutionErrorCode: undefined,
    };
  }
  if (result.status === 'safe') {
    return {
      ...record,
      semanticResolutionStatus: 'resolved',
      semanticResolutionErrorCode: undefined,
    };
  }
  return record;
};

/** Rehydrates a persisted audit-passing LLM semantic result for a freshly loaded case list. */
export const applyPersistedAcceptedSemanticState = (
  record: AnalysisCaseRecord,
  entry: AcceptedSemanticEntry,
): AnalysisCaseRecord => {
  if (entry.audit.decision !== 'pass' || record.semanticResolutionStatus === 'needs_review') {
    return record;
  }
  return {
    ...record,
    semanticResolutionStatus: 'resolved',
    semanticResolutionErrorCode: undefined,
  };
};

/** Rehydrates a persisted technical failure for a freshly loaded case list. */
export const applyPersistedSemanticTechnicalFailure = (
  record: AnalysisCaseRecord,
  failure: SemanticTechnicalFailure,
): AnalysisCaseRecord => {
  // A later semantic review/result is authoritative; an old failure record
  // must not regress it back to a retryable technical stage.
  if (record.semanticResolutionStatus === 'resolved' || record.semanticResolutionStatus === 'needs_review') {
    return record;
  }
  return {
    ...record,
    semanticResolutionStatus: 'technical_failure',
    semanticResolutionErrorCode: failure.failureCode,
  };
};

const claimIdOf = (claim: AnalysisCaseRecord['claims'][number], index: number): string =>
  claim.id || `${claim.claimName || 'claim'}-${index + 1}`;

const partyIdForClaim = (
  claim: AnalysisCaseRecord['claims'][number],
  parties: SemanticParty[],
): string[] => {
  if (claim.claimantPartyId) return [claim.claimantPartyId];
  return parties
    .filter((party) => party.laborRole === (claim.claimantRole || claim.claimant))
    .map((party) => party.id);
};

const normalizeDispositionText = (text: string): string => text.replace(/\s+/g, '').replace(/[。；;，,]+$/g, '');

const collectKnownJudgmentItems = (
  record: AnalysisCaseRecord,
  judgmentDispositionText?: string,
): SemanticJudgmentItem[] => {
  const caseItems = (record.judgmentItems && record.judgmentItems.length > 0)
    ? record.judgmentItems
    : (judgmentDispositionText ? LaborInfoParserAdapter.extractCaseDispositionItems(judgmentDispositionText) : []);

  const result: SemanticJudgmentItem[] = [];
  const seenIds = new Set<string>();
  const seenTexts: string[] = [];
  let nextNeutralIndex = 1;

  const nextNeutralId = (): string => {
    while (seenIds.has(`disp_${nextNeutralIndex}`)) {
      nextNeutralIndex += 1;
    }
    const id = `disp_${nextNeutralIndex}`;
    nextNeutralIndex += 1;
    return id;
  };

  const nonDispositiveBoilerplate = /加倍支付迟延履行期间的债务利息|^(?:如(?:当事人)?未按本判决|如果(?:当事人)?未按本判决|如不服本判决|如不服本裁决|本判决为终审判决|本裁定为终审裁定|(?:本案|一审|二审|两宗案件)?[^。；\n]{0,16}(?:案件受理费|二审受理费|一审受理费|受理费|诉讼费|保全费|公告费))/;

  const pushCandidate = (
    item: { id?: string; sourceText: string; awardedAmount?: number },
    allowSubstringDedup: boolean,
  ): void => {
    const trimmed = (item.sourceText || '').trim();
    if (!trimmed || nonDispositiveBoilerplate.test(trimmed)) return;
    const explicitId = item.id?.trim();
    if (explicitId && seenIds.has(explicitId)) return;

    const normalized = normalizeDispositionText(trimmed);
    if (!explicitId && normalized) {
      if (seenTexts.some((existing) => existing === normalized || (allowSubstringDedup && existing.includes(normalized)))) {
        return;
      }
    }

    const id = explicitId || nextNeutralId();
    seenIds.add(id);
    if (normalized) seenTexts.push(normalized);
    result.push({
      id,
      text: trimmed,
      ...(item.awardedAmount !== undefined ? { awardedAmount: item.awardedAmount, currency: 'CNY' as const } : {}),
    });
  };

  // 1. Neutral case-level disposition items first (includes global/residual dismissals & appeal rulings).
  caseItems.forEach((item) => pushCandidate(item, false));

  // 2. Fold in any additional claim-attached items without leaking claim-index IDs.
  record.claims.forEach((claim) => {
    (claim.judgmentItems || []).forEach((item) => pushCandidate(item, true));
  });

  return result;
};

const extractPartyHeaderSnippet = (rawDocument: RawDocument): string => {
  const dsr = rawDocument.sourceMetadata?.dsr;
  if (typeof dsr === 'string' && dsr.trim()) {
    return dsr.trim().slice(0, 800);
  }
  const rawText = (rawDocument.rawText || '').trim();
  if (!rawText) return '';
  const bodyBoundary = rawText.search(/(?:经审理查明|本院经审理查明|本院认为|法院认为|仲裁庭认为|判决如下|裁决如下)/);
  if (bodyBoundary > 0) {
    return rawText.slice(0, Math.min(bodyBoundary, 800)).trim();
  }
  return rawText.slice(0, 600).trim();
};

const buildFocusedSemanticContext = (
  record: AnalysisCaseRecord,
  rawDocument: RawDocument,
  judgmentDispositionText?: string,
  judgmentReasoningText?: string,
): string => {
  const sections: string[] = [];
  const partySnippet = extractPartyHeaderSnippet(rawDocument);
  if (partySnippet) {
    sections.push(`【当事人与诉辩概要】\n${partySnippet}`);
  }

  const claimTexts = [...new Set(
    record.claims
      .map((claim) => (claim.sourceText || '').trim())
      .filter((text) => text.length > 0 && (!partySnippet || !partySnippet.includes(text))),
  )];
  if (claimTexts.length > 0) {
    sections.push(`【诉求原文】\n${claimTexts.join('\n').slice(0, 2_000)}`);
  }

  const reasoning = (judgmentReasoningText || record.courtReasoning || '').trim();
  if (reasoning) {
    sections.push(`【裁判理由】\n${reasoning.slice(0, 3_000)}`);
  }

  const disposition = (judgmentDispositionText || '').trim();
  if (disposition) {
    sections.push(`【裁判主文】\n${disposition.slice(0, 2_000)}`);
  }

  if (sections.length > 0) {
    return sections.join('\n\n');
  }
  return (rawDocument.rawText || '').trim().slice(0, 4_000);
};

export const buildSemanticTask = (record: AnalysisCaseRecord, rawDocument: RawDocument): UnresolvedSemanticTask => {
  const parties: SemanticParty[] = record.parties.map((party) => ({
    id: party.id,
    name: party.name,
    laborRole: party.laborRole,
    proceduralRoles: party.proceduralRoles,
  }));
  const claims: SemanticTaskClaim[] = record.claims.map((claim, index) => ({
    id: claimIdOf(claim, index),
    claimantPartyIds: partyIdForClaim(claim, parties),
    claimantRole: claim.claimantRole || claim.claimant,
    claimType: claim.claimType || claim.claimName,
    claimLabel: claim.claimName,
    // Keep an unavailable request text empty; claimLabel remains the stable
    // semantic label and must not be presented as fabricated request prose.
    claimText: claim.sourceText || '',
    ...(claim.requestedAmount !== undefined ? { requestedAmount: claim.requestedAmount, currency: 'CNY' as const } : {}),
  }));
  const judgmentDispositionText = record.judgmentDispositionText
    ?? rawDocument.judgmentDispositionText
    ?? (typeof rawDocument.sourceMetadata?.cpjg === 'string' ? rawDocument.sourceMetadata.cpjg : undefined);
  const judgmentReasoningText = record.judgmentReasoningText
    ?? rawDocument.judgmentReasoningText
    ?? (typeof rawDocument.sourceMetadata?.fxgc === 'string' ? rawDocument.sourceMetadata.fxgc : undefined);
  const judgmentItems = collectKnownJudgmentItems(record, judgmentDispositionText);
  const unresolvedTargets = [...new Set(executableUnresolvedReferences(record)
    .flatMap((reference) => reference.referencedClaimIds
      .filter((claimId): claimId is string => typeof claimId === 'string' && claimId.trim().length > 0)))]
    .map((claimId) => ({
      type: 'claim_resolution' as const,
      id: claimId,
      reasonCode: 'claim_judgment_match_unclear' as const,
    }));

  const focusedContext = buildFocusedSemanticContext(
    record,
    rawDocument,
    judgmentDispositionText,
    judgmentReasoningText,
  );

  return {
    status: 'unresolved',
    caseId: record.caseId,
    reasonCodes: ['claim_judgment_match_unclear'],
    rawText: rawDocument.rawText,
    context: focusedContext,
    knownParties: parties,
    knownClaims: claims,
    knownJudgmentItems: judgmentItems,
    ...(judgmentDispositionText ? { judgmentDispositionText } : {}),
    ...(judgmentReasoningText ? { judgmentReasoningText } : {}),
    proceduralMetadata: {
      ...(record.caseLevel ? { caseLevel: record.caseLevel } : {}),
      ...(record.court ? { court: record.court } : {}),
      ...(record.date ? { date: record.date } : {}),
    },
    unresolvedTargets,
  };
};

export const runSingleCaseSemanticAnalysis = async (
  record: AnalysisCaseRecord,
  rawDocument: RawDocument | null,
  settings: LlmRuntimeSettings = readLlmRuntimeSettings(),
): Promise<SingleCaseSemanticRunResult> => {
  if (!hasExecutableSemanticTask(record)) {
    return { status: 'blocked', message: '当前案例没有可执行的待分析语义任务。' };
  }
  if (!rawDocument) {
    return { status: 'blocked', message: '未找到对应原始文书，无法生成可执行的语义任务。' };
  }
  if (!settings.enabled) {
    return { status: 'awaiting_llm', message: 'AI 语义分析未启用，案例保持待 AI 语义分析。' };
  }
  if (!settings.apiKey?.trim()) {
    return { status: 'awaiting_llm', message: '当前 AI 服务 API Key 未配置，案例保持待 AI 语义分析。' };
  }
  if (!isLlmAvailable(settings)) {
    return { status: 'awaiting_llm', message: '当前 AI 服务 API Key 未配置，案例保持待 AI 语义分析。' };
  }

  const task = buildSemanticTask(record, rawDocument);
  traceSemantic('taskContext', {
    caseId: record.caseId,
    targetCount: task.unresolvedTargets.length,
    targets: task.unresolvedTargets.map((target) => ({ type: target.type, id: target.id, reasonCode: target.reasonCode })),
    claims: (task.knownClaims ?? []).map((claim) => ({
      id: claim.id,
      claimType: claim.claimType,
      claimLabelPresent: Boolean(claim.claimLabel?.trim()),
      claimTextPresent: Boolean(claim.claimText?.trim()),
    })),
    candidateJudgmentCount: task.knownJudgmentItems?.length ?? 0,
    candidateJudgmentTextPresent: (task.knownJudgmentItems ?? []).every((item) => Boolean(item.text.trim())),
    rawTextLength: task.rawText.length,
  });
  const resolver = new GeminiSemanticResultResolver({
    apiKey: settings.apiKey,
    provider: SEMANTIC_LLM_PROVIDER,
    modelName: SEMANTIC_LLM_MODEL,
    promptVersion: SEMANTIC_RESULT_PROMPT_VERSION,
    timeoutMs: SEMANTIC_LLM_TIMEOUT_MS,
    maxOutputTokens: SEMANTIC_MAX_OUTPUT_TOKENS,
    client: createBrowserXaiSemanticClient(settings.apiKey, { caseId: record.caseId }),
  });
  const audited = await resolveUnresolvedSemanticTaskWithAudit(task, resolver);

  if (audited.result.resolverErrorCode && TECHNICAL_RESOLVER_ERROR_CODES.includes(audited.result.resolverErrorCode)) {
    const technicalFailure = appendSemanticTechnicalFailure({
      caseId: record.caseId,
      failureStage: failureStageForCode(audited.result.resolverErrorCode),
      failureCode: audited.result.resolverErrorCode,
      ...(audited.result.resolverErrorDetails?.httpStatus !== undefined ? { httpStatus: audited.result.resolverErrorDetails.httpStatus } : {}),
      errorSummary: audited.result.resolverErrorDetails?.message || `语义解析失败：${audited.result.resolverErrorCode}`,
      timestamp: new Date().toISOString(),
    });
    traceSemantic('finalRouting', {
      caseId: record.caseId,
      status: 'technical_failure',
      resolverErrorCode: audited.result.resolverErrorCode,
      failureStage: technicalFailure.failureStage,
      failureCode: technicalFailure.failureCode,
      auditDecision: audited.audit.decision,
      auditReasonCodes: audited.audit.reasonCodes,
    });
    return {
      status: 'technical_failure',
      message: `语义分析技术失败（${technicalFailure.failureCode}），可重试 AI 或直接人工复核。`,
      auditReasonCodes: audited.audit.reasonCodes,
      technicalFailure,
    };
  }

  const auditContext = {
    rawText: task.rawText,
    ...(task.knownParties ? { knownParties: task.knownParties } : {}),
    ...(task.knownClaims ? { knownClaims: task.knownClaims } : {}),
    ...(task.knownJudgmentItems ? { knownJudgmentItems: task.knownJudgmentItems } : {}),
    requiredClaimResolutionIds: task.unresolvedTargets
      .filter((target) => target.type === 'claim_resolution' && Boolean(target.id))
      .map((target) => target.id as string),
  };

  if (audited.audit.decision === 'pass') {
    saveAcceptedSemanticEntry({
      caseId: record.caseId,
      result: audited.result,
      audit: audited.audit,
      auditContext: { ...auditContext, requireGroundedEvidence: true },
      provider: audited.result.provenance?.provider ?? SEMANTIC_LLM_PROVIDER,
      model: audited.result.provenance?.model ?? SEMANTIC_LLM_MODEL,
      promptVersion: audited.result.provenance?.promptVersion ?? SEMANTIC_RESULT_PROMPT_VERSION,
      acceptedAt: audited.result.provenance?.resolvedAt ?? new Date().toISOString(),
    });
    traceSemantic('finalRouting', {
      caseId: record.caseId,
      status: 'safe',
      auditDecision: audited.audit.decision,
      auditReasonCodes: audited.audit.reasonCodes,
    });
    return {
      status: 'safe',
      message: '单案例语义解析通过 Strict Schema 与 Minimal Audit，已保存并可安全进入语义准入。',
      auditReasonCodes: [],
      semanticResult: audited.result,
      audit: audited.audit,
    };
  }

  const claimIdentityHashes: Record<string, string> = {};
  record.claims.forEach((claim, index) => {
    const id = claimIdOf(claim, index);
    claimIdentityHashes[id] = buildClaimIdentity(record, claim).claimIdentityHash;
  });

  const reviewItem = createSemanticReviewItemFromAudit({
    caseId: record.caseId,
    caseTitle: record.title,
    court: record.court,
    date: record.date,
    result: audited.result,
    audit: audited.audit,
    auditContext,
    unresolvedTargets: task.unresolvedTargets,
    context: rawDocument.rawText.slice(0, 8_000),
    claimIdentityHashes,
    sourceContentHash: rawDocument.contentHash,
    createdAt: new Date().toISOString(),
  });
  if (reviewItem) enqueueSemanticReviewItem(reviewItem);
  traceSemantic('finalRouting', {
    caseId: record.caseId,
    status: 'review',
    resolverErrorCode: audited.result.resolverErrorCode ?? null,
    auditDecision: audited.audit.decision,
    auditReasonCodes: audited.audit.reasonCodes,
  });
  return {
    status: 'review',
    message: '单案例语义解析完成，但 Audit 未通过，已进入人工复核。',
    auditReasonCodes: audited.audit.reasonCodes,
    ...(reviewItem ? { reviewItem } : {}),
  };
};
