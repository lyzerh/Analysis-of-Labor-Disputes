import type { AnalysisCaseRecord, SemanticAnalysisConfig } from '../../types';
import { readAcceptedSemanticEntry } from '../semantic/SemanticAcceptedStorage';
import { readSemanticReviewItems } from '../semantic/SemanticReviewStorage';
import {
  getCurrentSemanticReviewAudit,
  type SemanticReviewAuditContext,
  type SemanticReviewItem,
} from '../semantic/SemanticReviewQueue';
import type {
  ResolvedSemanticResult,
  SemanticResolutionResult,
} from '../semantic/SemanticResult';
import {
  parseSemanticResolutionResult,
} from '../semantic/SemanticResultSchema';
import type { SemanticLocalAuditResult } from '../semantic/SemanticResultAudit';
import { auditSemanticResolutionResult } from '../semantic/SemanticResultAudit';
import { traceSemantic } from '../semantic/SemanticTracing';
import { buildClaimIdentity, findClaimForIdentity } from '../gold/ClaimIdentity';

/**
 * The only admission decision used by formal analytics. Legacy parser fields
 * can describe a record, but they cannot by themselves establish trust in a
 * semantic result.
 */
export type AnalyticsAdmissionStatus = 'eligible' | 'blocked';
export type AnalyticsAdmissionSource = 'rule' | 'llm' | 'human_review';
export type AnalyticsAdmissionReasonCode =
  | 'semantic_unresolved'
  | 'audit_failed'
  | 'review_pending'
  | 'technical_failure'
  | 'critical_outcome_unclear'
  | 'missing_accepted_semantic_result'
  | 'not_in_analysis_set';

export interface AcceptedSemanticResult {
  source: AnalyticsAdmissionSource;
  result: ResolvedSemanticResult | SemanticResolutionResult;
  /** Optional ClaimIdentity hash map to resolve shifted claim IDs safely on overlay. */
  claimIdentityHashes?: Record<string, string>;
}

export interface AnalyticsAdmissionResult {
  status: AnalyticsAdmissionStatus;
  reasonCodes: AnalyticsAdmissionReasonCode[];
  source?: AnalyticsAdmissionSource;
  acceptedSemanticResult?: AcceptedSemanticResult;
}

/** Optional semantic material associated with one AnalysisCaseRecord. */
export interface AnalyticsAdmissionInput {
  record: AnalysisCaseRecord;
  ruleResult?: ResolvedSemanticResult | null;
  semanticResult?: SemanticResolutionResult | null;
  audit?: SemanticLocalAuditResult | null;
  /** Full source context used to re-run the current centralized audit rules. */
  semanticAuditContext?: SemanticReviewAuditContext | null;
  reviewItem?: SemanticReviewItem | null;
  reviewItems?: readonly SemanticReviewItem[];
  technicalErrorCode?: string | null;
  /** When false (e.g. a rule-only AnalysisRun with semantic.enabled === false), LLM semantic results are excluded. */
  allowAcceptedLlmSemantic?: boolean;
  /** Optional AnalysisRun semantic provenance contract used to match persisted LLM entries. */
  semanticConfig?: SemanticAnalysisConfig;
}

export interface AnalyticsAdmissionFilterOptions {
  /** Preserves the frozen input count when an analytics caller passes only eligible rows. */
  totalInputCount?: number;
  reviewItems?: readonly SemanticReviewItem[];
  semanticResults?: ReadonlyMap<string, SemanticResolutionResult>;
  audits?: ReadonlyMap<string, SemanticLocalAuditResult>;
  ruleResults?: ReadonlyMap<string, ResolvedSemanticResult>;
  technicalErrors?: ReadonlyMap<string, string>;
  allowAcceptedLlmSemantic?: boolean;
  semanticConfig?: SemanticAnalysisConfig;
  getAdmissionInput?: (
    record: AnalysisCaseRecord,
  ) => Partial<Omit<AnalyticsAdmissionInput, 'record'>>;
}

export interface AnalyticsAdmissionFilterResult {
  eligibleRecords: AnalysisCaseRecord[];
  blockedRecords: AnalysisCaseRecord[];
  admissions: Map<string, AnalyticsAdmissionResult>;
}

/**
 * Projects the accepted semantic value onto the analytics view of a record.
 * The persisted AnalysisCaseRecord remains immutable; this is only the
 * in-memory row passed to deterministic analytics. Human-reviewed values are
 * authoritative and therefore must not be lost after the Gate admits them.
 */
export const applyAcceptedSemanticResultToRecord = (
  record: AnalysisCaseRecord,
  accepted?: AcceptedSemanticResult,
): AnalysisCaseRecord => {
  if (!accepted || (accepted.source !== 'human_review' && accepted.source !== 'llm')) return record;
  const result = accepted.result;
  const identityHashes = accepted.claimIdentityHashes;
  const resolveTargetClaimId = (sourceClaimId: string): string => {
    const storedHash = identityHashes?.[sourceClaimId];
    if (!storedHash) return sourceClaimId;
    const matched = findClaimForIdentity(record, sourceClaimId, storedHash);
    if (matched?.id && buildClaimIdentity(record, matched).claimIdentityHash === storedHash) {
      return matched.id;
    }
    return sourceClaimId;
  };
  const resolutions = new Map(result.claimResolutions.map((resolution) => [resolveTargetClaimId(resolution.claimId), resolution]));
  const semanticClaims = new Map(result.claims.map((claim) => [resolveTargetClaimId(claim.id), claim]));
  const resolvedClaimIds = new Set(
    result.claimResolutions
      .filter((resolution) => resolution.outcome !== 'unclear')
      .map((resolution) => resolveTargetClaimId(resolution.claimId)),
  );
  const claims = record.claims.map((claim) => {
    if (!claim.id) return claim;
    const semanticClaim = semanticClaims.get(claim.id);
    const resolution = resolutions.get(claim.id);
    if (!semanticClaim && !resolution) return claim;
    return {
      ...claim,
      ...(semanticClaim?.claimantRole && semanticClaim.claimantRole !== 'unknown'
        ? { claimant: semanticClaim.claimantRole, claimantRole: semanticClaim.claimantRole }
        : {}),
      ...(semanticClaim?.requestedAmount !== undefined ? { requestedAmount: semanticClaim.requestedAmount } : {}),
      ...(resolution ? {
        supportStatus: resolution.outcome,
        ...(resolution.awardedAmount !== undefined ? { awardedAmount: resolution.awardedAmount } : {}),
        ...(resolution.outcome !== 'unclear' && claim.referenceResolution
          ? {
            referenceResolution: {
              ...claim.referenceResolution,
              resolutionMethod: 'llm' as const,
              needsSemanticResolution: false,
            },
          }
          : {}),
      } : {}),
    };
  });
  const outcomeDiagnostics = (record.outcomeDiagnostics || []).map((diagnostic) => {
    if (diagnostic.claimId && resolvedClaimIds.has(diagnostic.claimId)) {
      return { ...diagnostic, needsReview: false };
    }
    if (!diagnostic.claimId && result.applicantOutcome !== 'unclear' && result.employeeOutcome !== 'unclear' && result.employerOutcome !== 'unclear') {
      return { ...diagnostic, needsReview: false };
    }
    return diagnostic;
  });
  const unresolvedReferences = (record.unresolvedReferences || []).filter((reference) => (
    reference.referencedClaimIds.length === 0
      ? !(result.applicantOutcome !== 'unclear' && result.employeeOutcome !== 'unclear' && result.employerOutcome !== 'unclear')
      : reference.referencedClaimIds.some((claimId) => !resolvedClaimIds.has(claimId))
  ));
  return {
    ...record,
    claims,
    outcomeDiagnostics,
    unresolvedReferences,
    applicantRole: result.applicantRole,
    applicantOutcome: result.applicantOutcome,
    employeeOutcome: result.employeeOutcome,
    employerOutcome: result.employerOutcome,
    overallResult: result.applicantOutcome,
  };
};

const addReason = (
  reasons: Set<AnalyticsAdmissionReasonCode>,
  reason: AnalyticsAdmissionReasonCode,
): void => {
  reasons.add(reason);
};

const criticalOutcomeUnclear = (
  value: Pick<AnalysisCaseRecord, 'applicantRole' | 'applicantOutcome' | 'employeeOutcome' | 'employerOutcome'>,
): boolean => value.applicantRole === 'unknown'
  || value.applicantOutcome === 'unclear'
  || value.employeeOutcome === 'unclear'
  || value.employerOutcome === 'unclear';

const recordHasUnresolvedClaimState = (
  value: Pick<AnalysisCaseRecord, 'claims' | 'outcomeDiagnostics'>,
): boolean => value.claims.some((claim) => (
  claim.supportStatus === 'unclear'
  || claim.referenceResolution?.resolutionMethod === 'unresolved'
  || claim.referenceResolution?.needsSemanticResolution === true
  || (value.outcomeDiagnostics || []).some((diagnostic) => (
    diagnostic.needsReview
    && (!diagnostic.claimId || diagnostic.claimId === claim.id)
  ))
)) || (value.outcomeDiagnostics || []).some((diagnostic) => diagnostic.needsReview && !diagnostic.claimId);

const recordHasCriticalUnclear = (value: AnalysisCaseRecord): boolean => (
  criticalOutcomeUnclear(value) || recordHasUnresolvedClaimState(value)
);

const semanticResultHasCriticalUnclear = (result: SemanticResolutionResult | ResolvedSemanticResult): boolean => (
  result.applicantRole === 'unknown'
  || result.applicantOutcome === 'unclear'
  || result.employeeOutcome === 'unclear'
  || result.employerOutcome === 'unclear'
  || result.claimResolutions.some((resolution) => resolution.outcome === 'unclear')
  || ('unresolvedReasonCodes' in result && (result.unresolvedReasonCodes?.length ?? 0) > 0)
);

const auditPassed = (audit: SemanticLocalAuditResult | null | undefined): boolean => (
  audit?.decision === 'pass' && audit.reasonCodes.length === 0
);

const currentAuditForResult = (
  result: SemanticResolutionResult,
  context: SemanticReviewAuditContext | null | undefined,
  historicalAudit: SemanticLocalAuditResult | null | undefined,
): SemanticLocalAuditResult | null | undefined => context
  ? auditSemanticResolutionResult(result, context)
  : historicalAudit;

const reviewCandidates = (input: AnalyticsAdmissionInput): SemanticReviewItem[] => {
  const candidates = [
    ...(input.reviewItem ? [input.reviewItem] : []),
    ...(input.reviewItems ?? readSemanticReviewItems()),
  ].filter((item) => item.caseId === input.record.caseId);
  const unique = new Map<string, SemanticReviewItem>();
  candidates.forEach((item) => unique.set(item.id, item));
  return [...unique.values()];
};

const humanReviewResult = (
  item: SemanticReviewItem,
): AcceptedSemanticResult | undefined => {
  if (item.status !== 'reviewed') return undefined;
  if (!item.reviewedResult
    || item.reviewedResult.source !== 'human_review'
    || item.reviewedResult.reviewStatus !== 'approved') return undefined;
  try {
    const result = parseSemanticResolutionResult(item.reviewedResult.reviewedResult);
    return { source: 'human_review', result };
  } catch {
    return undefined;
  }
};

const currentAuditForReviewItem = (item: SemanticReviewItem): SemanticLocalAuditResult | undefined => (
  getCurrentSemanticReviewAudit(item)
);

const sortReviewItemsByLatest = (items: readonly SemanticReviewItem[]): SemanticReviewItem[] => [...items]
  .sort((left, right) => (left.reviewedAt || left.createdAt).localeCompare(right.reviewedAt || right.createdAt)
    || left.id.localeCompare(right.id));

const latestReviewedItem = (items: readonly SemanticReviewItem[]): SemanticReviewItem | undefined => sortReviewItemsByLatest(
  items.filter((item) => item.status === 'reviewed'),
).at(-1);

const persistedSemanticFor = (input: AnalyticsAdmissionInput): {
  semanticResult?: SemanticResolutionResult | null;
  audit?: SemanticLocalAuditResult | null;
  semanticAuditContext?: SemanticReviewAuditContext | null;
} => {
  if (input.allowAcceptedLlmSemantic === false) {
    return {};
  }
  if (input.semanticResult !== undefined) {
    return {
      semanticResult: input.semanticResult,
      audit: input.audit,
      semanticAuditContext: input.semanticAuditContext,
    };
  }
  const stored = readAcceptedSemanticEntry(input.record.caseId);
  if (!stored) return {};
  if (input.semanticConfig?.enabled) {
    const providerMatch = stored.provider === input.semanticConfig.provider;
    const modelMatch = stored.model === input.semanticConfig.model;
    const promptMatch = stored.promptVersion === input.semanticConfig.promptVersion;
    if (!providerMatch || !modelMatch || !promptMatch) return {};
  }
  return {
    semanticResult: stored.result,
    audit: input.audit ?? stored.audit,
    semanticAuditContext: input.semanticAuditContext ?? stored.auditContext,
  };
};

/**
 * Resolves the trusted semantic source in the required order. This helper is
 * deliberately side-effect free and does not modify provenance or records.
 */
export const resolveAcceptedSemanticResult = (
  input: AnalyticsAdmissionInput,
): AcceptedSemanticResult | undefined => {
  const reviews = reviewCandidates(input);
  if (reviews.some((item) => item.status === 'pending')) return undefined;
  const latestReview = latestReviewedItem(reviews);
  if (latestReview) {
    const reviewed = humanReviewResult(latestReview);
    if (!reviewed) return undefined;
    const currentAudit = currentAuditForReviewItem(latestReview);
    if (currentAudit && !auditPassed(currentAudit)) return undefined;
    return reviewed;
  }

  const resolvedSemantic = persistedSemanticFor(input);
  if (resolvedSemantic.semanticResult?.status === 'resolved'
    && !resolvedSemantic.semanticResult.resolverErrorCode
    && auditPassed(currentAuditForResult(
      resolvedSemantic.semanticResult,
      resolvedSemantic.semanticAuditContext,
      resolvedSemantic.audit,
    ))) {
    try {
      const result = parseSemanticResolutionResult(resolvedSemantic.semanticResult);
      return semanticResultHasCriticalUnclear(result)
        ? undefined
        : { source: 'llm', result };
    } catch {
      return undefined;
    }
  }

  if (input.ruleResult?.status === 'resolved') {
    return { source: 'rule', result: input.ruleResult };
  }
  return undefined;
};

const pendingReviewExists = (reviews: SemanticReviewItem[]): boolean => reviews.some((item) => {
  if (item.status === 'pending') return true;
  return item.status === 'reviewed'
    && (!item.reviewedResult
      || item.reviewedResult.source !== 'human_review'
      || item.reviewedResult.reviewStatus !== 'approved');
});

const hasSemanticUnresolvedState = (record: AnalysisCaseRecord): boolean => (
  record.unresolvedReferences.length > 0
  || record.semanticResolutionStatus === 'pending'
  || record.semanticResolutionStatus === 'partially_resolved'
);

const hasReviewPendingState = (record: AnalysisCaseRecord): boolean => (
  record.semanticResolutionStatus === 'needs_review'
  || (record.humanReviewCandidates?.length ?? 0) > 0
);

const hasTechnicalFailureState = (record: AnalysisCaseRecord): boolean => (
  Boolean(record.semanticResolutionErrorCode)
  || record.semanticResolutionStatus === 'technical_failure'
  || record.semanticResolutionStatus === 'provider_unavailable'
);

const hasUnknownSemanticState = (record: AnalysisCaseRecord): boolean => {
  const status = record.semanticResolutionStatus as string | undefined;
  return Boolean(status && ![
    'not_needed', 'pending', 'partially_resolved', 'resolved', 'needs_review', 'technical_failure', 'provider_unavailable',
  ].includes(status));
};

/**
 * Evaluates whether one record may enter formal Analytics. A human-approved
 * semantic result is checked first and intentionally overrides failed LLM
 * audit/legacy parser state.
 */
export const evaluateAnalyticsAdmission = (
  input: AnalyticsAdmissionInput,
): AnalyticsAdmissionResult => {
  const reasons = new Set<AnalyticsAdmissionReasonCode>();
  const reviews = reviewCandidates(input);
  // An explicit pending queue item always blocks the case. Do not let a
  // previously approved item for the same case hide work still awaiting review.
  if (reviews.some((item) => item.status === 'pending')) {
    return { status: 'blocked', reasonCodes: ['review_pending'] };
  }
  const latestReview = latestReviewedItem(reviews);

  // Human review is the highest-priority source. Evaluate the latest completed
  // review so an earlier unresolved attempt does not permanently poison a newer
  // valid approval, while still blocking malformed latest reviews.
  if (latestReview) {
    const reviewed = humanReviewResult(latestReview);
    if (!reviewed) {
      addReason(reasons, 'technical_failure');
    } else {
      if (reviewed.result.status === 'unresolved') {
        addReason(reasons, 'semantic_unresolved');
      }
      if (semanticResultHasCriticalUnclear(reviewed.result)) {
        addReason(reasons, 'critical_outcome_unclear');
      }
      if ('resolverErrorCode' in reviewed.result && reviewed.result.resolverErrorCode) {
        addReason(reasons, 'technical_failure');
      }
      const reviewedAudit = currentAuditForReviewItem(latestReview);
      if (reviewedAudit && !auditPassed(reviewedAudit)) {
        addReason(reasons, 'audit_failed');
      }
      if (latestReview.claimIdentityHashes && Object.keys(latestReview.claimIdentityHashes).length > 0) {
        const hasIdentityDrift = reviewed.result.claimResolutions.some((resolution) => {
          const storedHash = latestReview.claimIdentityHashes?.[resolution.claimId];
          if (!storedHash) return false;
          const matched = findClaimForIdentity(input.record, resolution.claimId, storedHash);
          return !matched || buildClaimIdentity(input.record, matched).claimIdentityHash !== storedHash;
        });
        if (hasIdentityDrift) {
          addReason(reasons, 'audit_failed');
        }
      }
    }
    if (reasons.size === 0 && reviewed) {
      return {
        status: 'eligible',
        reasonCodes: [],
        source: 'human_review',
        acceptedSemanticResult: latestReview.claimIdentityHashes
          ? { ...reviewed, claimIdentityHashes: latestReview.claimIdentityHashes }
          : reviewed,
      };
    }
    return { status: 'blocked', reasonCodes: [...reasons] };
  }

  if (pendingReviewExists(reviews) || hasReviewPendingState(input.record)) {
    addReason(reasons, 'review_pending');
  }
  if (input.technicalErrorCode || hasTechnicalFailureState(input.record) || hasUnknownSemanticState(input.record)) {
    addReason(reasons, 'technical_failure');
  }

  const resolvedSemantic = persistedSemanticFor(input);
  if (resolvedSemantic.semanticResult) {
    const currentAudit = currentAuditForResult(
      resolvedSemantic.semanticResult,
      resolvedSemantic.semanticAuditContext,
      resolvedSemantic.audit,
    );
    if (resolvedSemantic.semanticResult.resolverErrorCode) addReason(reasons, 'technical_failure');
    if (resolvedSemantic.semanticResult.status === 'unresolved') addReason(reasons, 'semantic_unresolved');
    if (!currentAudit) addReason(reasons, 'missing_accepted_semantic_result');
    else if (!auditPassed(currentAudit)) addReason(reasons, 'audit_failed');
    if (resolvedSemantic.semanticResult.status === 'resolved') {
      const hasVerifiedAuditContext = Boolean(resolvedSemantic.semanticAuditContext && auditPassed(currentAudit));
      const projectedRecord = hasVerifiedAuditContext
        ? applyAcceptedSemanticResultToRecord(input.record, {
          source: 'llm',
          result: resolvedSemantic.semanticResult,
        })
        : input.record;
      if (semanticResultHasCriticalUnclear(resolvedSemantic.semanticResult)
        || recordHasCriticalUnclear(projectedRecord)) {
        addReason(reasons, 'critical_outcome_unclear');
      }
    }
    if (reasons.size === 0) {
      const accepted = resolveAcceptedSemanticResult({
        ...input,
        semanticResult: resolvedSemantic.semanticResult,
        audit: resolvedSemantic.audit,
        semanticAuditContext: resolvedSemantic.semanticAuditContext,
      });
      if (!accepted) addReason(reasons, 'missing_accepted_semantic_result');
      if (reasons.size > 0) return { status: 'blocked', reasonCodes: [...reasons] };
      return {
        status: 'eligible',
        reasonCodes: [],
        source: 'llm',
        acceptedSemanticResult: accepted,
      };
    }
    return { status: 'blocked', reasonCodes: [...reasons] };
  }

  if (hasSemanticUnresolvedState(input.record)) {
    addReason(reasons, 'semantic_unresolved');
  }
  if (input.record.semanticResolutionStatus === 'resolved') {
    addReason(reasons, 'missing_accepted_semantic_result');
  }
  if (recordHasCriticalUnclear(input.record)) {
    addReason(reasons, 'critical_outcome_unclear');
  }

  if (reasons.size === 0 && input.ruleResult?.status === 'resolved') {
    if (semanticResultHasCriticalUnclear(input.ruleResult)) {
      addReason(reasons, 'critical_outcome_unclear');
    } else if (input.record.isIncludedInAnalysisSet) {
      return {
        status: 'eligible',
        reasonCodes: [],
        source: 'rule',
        acceptedSemanticResult: resolveAcceptedSemanticResult(input),
      };
    }
  }

  if (reasons.size === 0 && !input.record.isIncludedInAnalysisSet) {
    addReason(reasons, 'not_in_analysis_set');
  }

  if (reasons.size === 0) {
    return {
      status: 'eligible',
      reasonCodes: [],
      source: 'rule',
    };
  }
  return { status: 'blocked', reasonCodes: [...reasons] };
};

/** Applies the same admission decision to every formal analytics input. */
export const filterAnalyticsEligibleRecords = (
  records: readonly AnalysisCaseRecord[],
  options: AnalyticsAdmissionFilterOptions = {},
): AnalyticsAdmissionFilterResult => {
  const reviewItems = options.reviewItems ?? readSemanticReviewItems();
  const admissions = new Map<string, AnalyticsAdmissionResult>();
  const eligibleRecords: AnalysisCaseRecord[] = [];
  const blockedRecords: AnalysisCaseRecord[] = [];

  records.forEach((record) => {
    const extra = options.getAdmissionInput?.(record) ?? {};
    const admission = evaluateAnalyticsAdmission({
      record,
      ...extra,
      reviewItems: extra.reviewItems !== undefined ? extra.reviewItems : reviewItems,
      semanticResult: extra.semanticResult !== undefined
        ? extra.semanticResult
        : options.semanticResults?.get(record.caseId),
      audit: extra.audit !== undefined ? extra.audit : options.audits?.get(record.caseId),
      ruleResult: extra.ruleResult !== undefined ? extra.ruleResult : options.ruleResults?.get(record.caseId),
      technicalErrorCode: extra.technicalErrorCode !== undefined
        ? extra.technicalErrorCode
        : options.technicalErrors?.get(record.caseId),
      allowAcceptedLlmSemantic: extra.allowAcceptedLlmSemantic !== undefined
        ? extra.allowAcceptedLlmSemantic
        : options.allowAcceptedLlmSemantic,
      semanticConfig: extra.semanticConfig !== undefined
        ? extra.semanticConfig
        : options.semanticConfig,
    });
    traceSemantic('analyticsAdmission', {
      caseId: record.caseId,
      status: admission.status,
      source: admission.source ?? null,
      reasonCodes: admission.reasonCodes,
    });
    admissions.set(record.caseId, admission);
    if (admission.status === 'eligible') {
      eligibleRecords.push(applyAcceptedSemanticResultToRecord(record, admission.acceptedSemanticResult));
    }
    else blockedRecords.push(record);
  });

  return { eligibleRecords, blockedRecords, admissions };
};
