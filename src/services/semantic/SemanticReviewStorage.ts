import type { SemanticReviewItem } from './SemanticReviewQueue';
import { SEMANTIC_AUDIT_REASON_CODES } from './SemanticResultAudit';
import { parseSemanticResolutionResult } from './SemanticResultSchema';
import {
  readVersionedJson,
  resolveBrowserLocalStorage,
  writeVersionedJson,
} from '../../utils/versionedLocalStorage';

export const semanticReviewStorageKey = 'labor-analysis-semantic-review-items-v1';

function isPersistedSemanticReviewItem(value: unknown): value is SemanticReviewItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Partial<SemanticReviewItem>;
  if (typeof item.id !== 'string' || !item.id.trim()
    || typeof item.caseId !== 'string' || !item.caseId.trim()
    || (item.status !== 'pending' && item.status !== 'reviewed')
    || typeof item.createdAt !== 'string' || !item.createdAt.trim()
    || !item.audit || item.audit.decision !== 'fail'
    || !Array.isArray(item.audit.reasonCodes)
    || item.audit.reasonCodes.some((code) => !SEMANTIC_AUDIT_REASON_CODES.includes(code))) return false;
  try {
    parseSemanticResolutionResult(item.semanticResult);
    if (item.status === 'reviewed') {
      if (!item.reviewedAt || !item.reviewedResult
        || item.reviewedResult.source !== 'human_review'
        || item.reviewedResult.reviewStatus !== 'approved') return false;
      parseSemanticResolutionResult(item.reviewedResult.reviewedResult);
      if (item.reviewedResult.reviewAction
        && !['accept', 'edit', 'unresolved'].includes(item.reviewedResult.reviewAction)) return false;
      if (item.reviewedResult.originalCandidate) parseSemanticResolutionResult(item.reviewedResult.originalCandidate);
      if (item.reviewedResult.finalValue) parseSemanticResolutionResult(item.reviewedResult.finalValue);
    }
  } catch {
    return false;
  }
  if (item.candidateStatus !== undefined
    && item.candidateStatus !== 'ai_candidate'
    && item.candidateStatus !== 'no_candidate') return false;
  if (item.technicalFailureHistory !== undefined && !Array.isArray(item.technicalFailureHistory)) return false;
  return item.context === undefined || typeof item.context === 'string';
}

export function readSemanticReviewItems(
  storage: Storage | undefined = resolveBrowserLocalStorage(),
): SemanticReviewItem[] {
  return readVersionedJson(
    semanticReviewStorageKey,
    (parsed) => (Array.isArray(parsed) ? parsed.filter(isPersistedSemanticReviewItem) : []),
    () => [],
    storage,
  );
}

export function writeSemanticReviewItems(
  items: SemanticReviewItem[],
  storage: Storage | undefined = resolveBrowserLocalStorage(),
): void {
  writeVersionedJson(semanticReviewStorageKey, items.filter(isPersistedSemanticReviewItem), storage);
}

export function saveSemanticReviewItem(
  item: SemanticReviewItem,
  storage: Storage | undefined = resolveBrowserLocalStorage(),
): void {
  const existing = readSemanticReviewItems(storage);
  writeSemanticReviewItems([
    ...existing.filter((candidate) => candidate.id !== item.id),
    item,
  ], storage);
}

export function getSemanticReviewItem(
  itemId: string,
  storage: Storage | undefined = resolveBrowserLocalStorage(),
): SemanticReviewItem | undefined {
  return readSemanticReviewItems(storage).find((item) => item.id === itemId);
}
