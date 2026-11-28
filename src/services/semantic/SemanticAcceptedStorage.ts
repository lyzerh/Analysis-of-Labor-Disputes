import type { SemanticResolutionResult } from './SemanticResult';
import type { SemanticLocalAuditResult } from './SemanticResultAudit';
import type { SemanticReviewAuditContext } from './SemanticReviewQueue';
import { parseSemanticResolutionResult } from './SemanticResultSchema';

export const SEMANTIC_ACCEPTED_STORAGE_KEY = 'labor-analysis-semantic-accepted-v1';

export interface AcceptedSemanticEntry {
  caseId: string;
  result: SemanticResolutionResult;
  audit: SemanticLocalAuditResult;
  auditContext: SemanticReviewAuditContext;
  provider: string;
  model: string;
  promptVersion: string;
  acceptedAt: string;
}

const defaultStorage = (): Storage | undefined => (
  typeof window !== 'undefined' && window.localStorage ? window.localStorage : undefined
);

const isAuditContext = (value: unknown): value is SemanticReviewAuditContext => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Partial<SemanticReviewAuditContext>;
  return typeof candidate.rawText === 'string';
};

const isAcceptedSemanticEntry = (value: unknown): value is AcceptedSemanticEntry => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Partial<AcceptedSemanticEntry>;
  if (typeof entry.caseId !== 'string' || !entry.caseId.trim()) return false;
  if (!entry.result || !entry.audit || !isAuditContext(entry.auditContext)) return false;
  if (entry.audit.decision !== 'pass' || !Array.isArray(entry.audit.reasonCodes)) return false;
  if (typeof entry.provider !== 'string' || typeof entry.model !== 'string'
    || typeof entry.promptVersion !== 'string' || typeof entry.acceptedAt !== 'string') {
    return false;
  }
  try {
    parseSemanticResolutionResult(entry.result);
    return true;
  } catch {
    return false;
  }
};

export function readAcceptedSemanticEntries(storage: Storage | undefined = defaultStorage()): AcceptedSemanticEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SEMANTIC_ACCEPTED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isAcceptedSemanticEntry);
  } catch {
    return [];
  }
}

export function readAcceptedSemanticEntry(
  caseId: string,
  storage: Storage | undefined = defaultStorage(),
): AcceptedSemanticEntry | undefined {
  return readAcceptedSemanticEntries(storage).find((entry) => entry.caseId === caseId);
}

export function writeAcceptedSemanticEntries(
  entries: readonly AcceptedSemanticEntry[],
  storage: Storage | undefined = defaultStorage(),
): boolean {
  if (!storage) return false;
  const valid = entries.filter(isAcceptedSemanticEntry);
  try {
    storage.setItem(SEMANTIC_ACCEPTED_STORAGE_KEY, JSON.stringify(valid));
    return true;
  } catch (error) {
    console.warn('[SemanticAcceptedStorage] Failed to persist accepted semantic entries:', error);
    return false;
  }
}

export function saveAcceptedSemanticEntry(
  entry: AcceptedSemanticEntry,
  storage: Storage | undefined = defaultStorage(),
): boolean {
  if (!isAcceptedSemanticEntry(entry)) return false;
  const existing = readAcceptedSemanticEntries(storage).filter((item) => item.caseId !== entry.caseId);
  return writeAcceptedSemanticEntries([...existing, entry], storage);
}

export function removeAcceptedSemanticEntry(
  caseId: string,
  storage: Storage | undefined = defaultStorage(),
): boolean {
  const existing = readAcceptedSemanticEntries(storage);
  return writeAcceptedSemanticEntries(existing.filter((item) => item.caseId !== caseId), storage);
}

export function clearAcceptedSemanticEntries(storage: Storage | undefined = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(SEMANTIC_ACCEPTED_STORAGE_KEY);
  } catch {
    // ignore storage removal errors
  }
}
