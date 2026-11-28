import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Plus, Save, Trash2 } from 'lucide-react';
import type { AnalysisCaseRecord, ClaimSupportStatus, LaborInfoClaimItem } from '../types';
import { LaborAnalysisPipeline } from '../services/data/LaborAnalysisPipeline';
import { presentClaimType } from '../services/presentation/ClaimTypePresentation';
import { readSemanticReviewItems } from '../services/semantic/SemanticReviewStorage';
import {
  readSemanticTechnicalFailures,
  type SemanticTechnicalFailure,
} from '../services/semantic/SemanticTechnicalFailureStorage';
import type {
  ReviewedSemanticResult,
  SemanticReviewItem,
} from '../services/semantic/SemanticReviewQueue';
import {
  addCaseToGoldSet,
  buildGoldCsv,
  buildGoldExportPayload,
  buildGoldMetrics,
  claimAnalysisScopeForType,
  createGoldSet,
  freezeGoldClaimIdentity,
  getGoldCaseAnnotation,
  getGoldClaimIdentityStatusForRecord,
  goldCaseStatus,
  readGoldState,
  rebindGoldClaimIdentity,
  removeCaseFromGoldSet,
  saveGoldCaseAnnotation,
  type ClaimExtractionStatus,
  type GoldClaimAnnotation,
} from '../services/gold/GoldAnnotationStorage';
import { buildClaimIdentity } from '../services/gold/ClaimIdentity';
import { GoldBenchmarkPanel } from './GoldBenchmarkPanel';
import {
  getAvailableGoldCaseRecords,
  getGoldCaseAvailabilityState,
} from '../services/gold/GoldCaseAvailability';

const outcomes: Array<{ value: ClaimSupportStatus; label: string }> = [
  { value: 'supported', label: 'status.supported' },
  { value: 'partially_supported', label: 'status.partiallySupported' },
  { value: 'not_supported', label: 'status.notSupported' },
  { value: 'unclear', label: 'status.unclear' },
];
const extractionStatuses: Array<{ value: ClaimExtractionStatus; label: string }> = [
  { value: 'correct', label: 'gold.annotateCorrect' },
  { value: 'wrong_type', label: 'gold.wrongType' },
  { value: 'spurious', label: 'gold.spurious' },
  { value: 'duplicate', label: 'gold.duplicate' },
  { value: 'uncertain', label: 'gold.uncertain' },
];

type IdentityFieldComparison = 'same' | 'different' | 'historical_missing';
const compareIdentityField = (legacy: unknown, current: unknown): IdentityFieldComparison => {
  if (legacy === undefined || legacy === null || legacy === '') return 'historical_missing';
  if (Array.isArray(legacy) || Array.isArray(current)) {
    const left = Array.isArray(legacy) ? legacy.map(String).sort() : [String(legacy)];
    const right = Array.isArray(current) ? current.map(String).sort() : [String(current)];
    return JSON.stringify(left) === JSON.stringify(right) ? 'same' : 'different';
  }
  return String(legacy) === String(current) ? 'same' : 'different';
};

interface GoldClaimCardProps {
  record?: AnalysisCaseRecord;
  caseId?: string;
  claim: LaborInfoClaimItem;
  annotation?: GoldClaimAnnotation;
  ai?: { outcome?: ClaimSupportStatus; confidence?: number };
  reviewItem?: SemanticReviewItem;
  failures: SemanticTechnicalFailure[];
  humanResult?: ReviewedSemanticResult;
  onUpdate: (claimId: string, value: Partial<GoldClaimAnnotation>) => void;
  onAdopt: (claimId: string) => void;
  onConfirmIdentity: (claimId: string) => void;
  availableClaims: LaborInfoClaimItem[];
  onRebindIdentity: (claimId: string, targetClaimId: string, reason: string) => void;
}

const GoldClaimCard: React.FC<GoldClaimCardProps> = ({
  record,
  caseId,
  claim,
  annotation,
  ai,
  reviewItem,
  failures,
  humanResult,
  onUpdate,
  onAdopt,
  onConfirmIdentity,
  availableClaims,
  onRebindIdentity,
}) => {
  const { t } = useTranslation();
  const comparisonLabel = (value: IdentityFieldComparison): string => t(`gold.comparison.${value}`);
  const legacyValue = (value: unknown): string =>
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
      ? t('gold.missingField')
      : Array.isArray(value)
        ? value.join(', ')
        : String(value);
  const repairStatusLabel = (value?: string): string =>
    value ? t(`gold.closure.repairStatus.${value}`, { defaultValue: value }) : '';
  const id = claim.id || '';
  const scope = claimAnalysisScopeForType(claim.claimType);
  const procedural = scope === 'procedural';
  const identity = buildClaimIdentity(
    record ||
      ({
        caseId: caseId || 'unknown',
        claims: [claim],
        parties: [],
      } as unknown as AnalysisCaseRecord),
    claim,
  );
  const identityStatus = getGoldClaimIdentityStatusForRecord(record, annotation);
  const [showIdentityDiff, setShowIdentityDiff] = useState(false);
  const [rebindTarget, setRebindTarget] = useState('');
  const [rebindReason, setRebindReason] = useState('');
  const currentClaimantNames = (record?.parties || [])
    .filter((party) => identity.claimantPartyIds.includes(party.id))
    .map((party) => party.name)
    .join(', ');
  const identityDetail = (value: string | number | undefined): string =>
    value === undefined || value === '' ? t('gold.closure.notProvided') : String(value);
  return (
    <article
      data-testid="gold-claim-card"
      className="border border-slate-200/80 bg-white rounded-[24px] p-6 shadow-[0_12px_30px_rgba(31,45,73,0.055)] space-y-2"
    >
      <div className="text-xl font-semibold tracking-tight text-slate-950">
        {presentClaimType(claim.claimType).label}{' '}
        {procedural && (
          <span className="ml-2 align-middle rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
            {t('gold.procedural')}
          </span>
        )}
      </div>
      {procedural && (
        <div className="mt-1 text-xs text-slate-500">{t('gold.closure.proceduralScope')}</div>
      )}
      <div className="text-xs text-slate-500 mt-1">
        {t('gold.closure.requestText')}: {claim.sourceText?.trim() || t('gold.neverIdentified')}
      </div>
      <div
        className={`mt-1 text-xs ${identityStatus === 'verified' ? 'text-emerald-700' : 'text-amber-700'}`}
      >
        {t('gold.closure.claimIdentityLabel')}: {t(`gold.identityStatus.${identityStatus}`)}
        {identityStatus === 'verified' && annotation?.claimIdentityHash && (
          <span className="ml-1 font-mono">
            sha256: {annotation.claimIdentityHash.slice(0, 8)}…
          </span>
        )}
        {identityStatus === 'identity_mismatch' && (
          <>
            <span className="ml-2">{t('gold.mismatchWarning')}</span>
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => setShowIdentityDiff((value) => !value)}
            >
              {t('gold.viewDiff')}
            </button>
          </>
        )}
      </div>
      <div className="mt-2 rounded-xl bg-slate-50/80 px-3 py-2 text-xs text-slate-600">
        {t('gold.closure.claimantLabel')}:{' '}
        {currentClaimantNames ||
          identity.claimantRole ||
          claim.claimant ||
          t('gold.closure.notProvided')}{' '}
        · {t('gold.closure.humanOutcomeLabel')}:{' '}
        {annotation?.goldOutcome
          ? t(
              outcomes.find((item) => item.value === annotation.goldOutcome)?.label ||
                'status.unclear',
            ) || annotation.goldOutcome
          : t('gold.closure.notAnnotated')}
      </div>
      {annotation?.repairStatus && (
        <div className="mt-1 text-xs text-indigo-700">
          {t('gold.closure.repairStatusLabel')}: {repairStatusLabel(annotation.repairStatus)}
          {annotation.rebindingReason && (
            <span className="ml-1">· {annotation.rebindingReason}</span>
          )}
        </div>
      )}
      {identityStatus === 'legacy_unverified' &&
        (() => {
          const legacy =
            annotation?.previousGoldIdentity ||
            (annotation as
              | (GoldClaimAnnotation & {
                  claimText?: string;
                  claimant?: string;
                  sourceKind?: string;
                  sourceField?: string;
                })
              | undefined);
          const legacyClaimText =
            (legacy as (typeof legacy & { claimText?: string }) | undefined)?.claimText ??
            legacy?.normalizedClaimText;
          const legacyClaimant =
            (legacy as (typeof legacy & { claimant?: string }) | undefined)?.claimant ??
            legacy?.claimantPartyIds;
          const legacySourceKind =
            (legacy as (typeof legacy & { sourceKind?: string }) | undefined)?.sourceKind ??
            legacy?.claimSourceKind;
          const legacySourceField =
            (legacy as (typeof legacy & { sourceField?: string }) | undefined)?.sourceField ??
            legacy?.claimSourceField;
          // After an explicit rebind, the annotation's current identity fields
          // describe the new target. Compare against the preserved historical
          // identity so a legacy conflict cannot be hidden by the rebind itself.
          const typeComparison = compareIdentityField(legacy?.claimType, identity.claimType);
          const textComparison = compareIdentityField(
            legacyClaimText,
            identity.normalizedClaimText,
          );
          const currentClaimant = Array.isArray(legacyClaimant)
            ? identity.claimantPartyIds
            : (record?.parties || [])
                .filter((party) => identity.claimantPartyIds.includes(party.id))
                .map((party) => party.name)
                .join(', ') || identity.claimantRole;
          const claimantComparison = compareIdentityField(legacyClaimant, currentClaimant);
          const amountComparison = compareIdentityField(
            legacy?.requestedAmount,
            identity.requestedAmount,
          );
          const noteConflict = /wrong_type|类型错误|识别错误|多抽|重复/.test(
            annotation?.notes || '',
          );
          const hasConflict =
            [typeComparison, textComparison, claimantComparison, amountComparison].includes(
              'different',
            ) ||
            ['wrong_type', 'spurious', 'duplicate', 'uncertain'].includes(
              annotation?.claimExtractionStatus || '',
            ) ||
            noteConflict;
          const extractionLabel = extractionStatuses.find(
            (status) => status.value === annotation?.claimExtractionStatus,
          )?.label;
          return (
            <div className="mt-2 space-y-2 text-xs">
              <details className="rounded border border-amber-200 bg-amber-50 p-2 text-slate-700">
                <summary className="cursor-pointer font-medium">{t('gold.legacyGold')}</summary>
                <div className="mt-2 space-y-1">
                  <div>legacy claimId: {legacyValue(legacy?.claimId)}</div>
                  <div>legacy claimType: {legacyValue(legacy?.claimType)}</div>
                  <div>claimExtractionStatus: {legacyValue(annotation?.claimExtractionStatus)}</div>
                  <div>goldOutcome: {legacyValue(annotation?.goldOutcome)}</div>
                  <div>notes: {legacyValue(annotation?.notes)}</div>
                  <div>legacy claimText: {legacyValue(legacyClaimText)}</div>
                  <div>legacy requestedAmount: {legacyValue(legacy?.requestedAmount)}</div>
                  <div>
                    legacy claimant / claimantRole: {legacyValue(legacyClaimant)} /{' '}
                    {legacyValue(legacy?.claimantRole)}
                  </div>
                  <div>
                    legacy source/provenance: {legacyValue(legacySourceKind)} /{' '}
                    {legacyValue(legacySourceField)}
                  </div>
                </div>
                <div className="mt-2 border-t border-amber-200 pt-2 text-slate-600">
                  <div className="font-medium text-slate-700">{t('gold.identityComparison')}</div>
                  <div>
                    claimType: {comparisonLabel(typeComparison)} · claimText:{' '}
                    {comparisonLabel(textComparison)} · claimant:{' '}
                    {comparisonLabel(claimantComparison)} · requestedAmount:{' '}
                    {comparisonLabel(amountComparison)}
                  </div>
                </div>
              </details>
              {hasConflict && (
                <div className="rounded border border-rose-200 bg-rose-50 p-2 text-rose-800">
                  {t('gold.conflictWarning')}
                  {extractionLabel && annotation?.claimExtractionStatus !== 'correct' && (
                    <span className="ml-1">
                      {t('gold.currentExtractionStatus')}: {t(extractionLabel)}.{' '}
                      {t('gold.closure.extractionConflict')}
                    </span>
                  )}
                </div>
              )}
              <button
                type="button"
                disabled={hasConflict}
                className="rounded border border-amber-400 px-2 py-1 text-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => onConfirmIdentity(id)}
              >
                {hasConflict ? t('gold.conflictBlocked') : t('gold.confirmIdentity')}
              </button>
              {annotation && (
                <details className="mt-2 rounded border border-slate-200 p-2">
                  <summary className="cursor-pointer text-slate-700">{t('gold.rebind')}</summary>
                  <div className="mt-2 space-y-2">
                    <select
                      className="w-full rounded border px-2 py-1"
                      value={rebindTarget}
                      onChange={(event) => setRebindTarget(event.target.value)}
                    >
                      <option value="">{t('gold.chooseTargetClaim')}</option>
                      {availableClaims
                        .filter((candidate) => candidate.id !== id)
                        .map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.id} · {candidate.claimName}
                          </option>
                        ))}
                    </select>
                    <input
                      className="w-full rounded border px-2 py-1"
                      placeholder={t('gold.closure.rebindReason')}
                      value={rebindReason}
                      onChange={(event) => setRebindReason(event.target.value)}
                    />
                    <button
                      type="button"
                      disabled={!rebindTarget || !rebindReason.trim()}
                      className="rounded border border-indigo-400 px-2 py-1 text-indigo-700 disabled:opacity-50"
                      onClick={() => {
                        if (window.confirm(t('gold.confirmRebind'))) {
                          onRebindIdentity(id, rebindTarget, rebindReason);
                          setRebindTarget('');
                          setRebindReason('');
                        }
                      }}
                    >
                      {t('gold.rebind')}
                    </button>
                  </div>
                </details>
              )}
            </div>
          );
        })()}
      <details className="mt-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs">
        <summary className="cursor-pointer font-medium text-slate-700">
          {t('gold.identityDetails')}
        </summary>
        <div className="mt-2 text-slate-600">
          <div>current runtime claimId:{identityDetail(id)}</div>
          <div>
            claimant：
            {identityDetail(
              currentClaimantNames || identity.claimantPartyIds.join(', ') || claim.claimant,
            )}
          </div>
          <div>claimantPartyIds:{identityDetail(identity.claimantPartyIds.join(', '))}</div>
          <div>
            claimantRole:{identityDetail(identity.claimantRole)} · proceduralContext:
            {identity.proceduralRoleContext.join(', ') || t('gold.closure.notProvided')}
          </div>
          <div>
            claimType:{identityDetail(identity.claimType)} · claimText：
            {identity.normalizedClaimText || t('gold.neverIdentified')}
          </div>
          <div>
            requestedAmount:
            {identity.requestedAmount === undefined
              ? t('gold.closure.notProvided')
              : identity.requestedAmount}{' '}
            · source:{identity.sourceKind || t('gold.closure.notProvided')} /{' '}
            {identity.sourceField || t('gold.closure.notProvided')}
          </div>
          <div className="font-mono">
            claimIdentityHash:{identity.claimIdentityHash.slice(0, 12)}…
          </div>
        </div>
      </details>
      {showIdentityDiff && identityStatus === 'identity_mismatch' && (
        <div className="mt-2 rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-800">
          <div className="font-medium">{t('gold.closure.goldFrozenIdentity')}</div>
          <div>
            hash:{annotation?.claimIdentityHash || t('gold.closure.notProvided')} · claimant：
            {annotation?.claimantPartyIds?.join(', ') || t('gold.closure.notProvided')} · role:
            {annotation?.claimantRole || t('gold.closure.notProvided')}
          </div>
          <div>
            claimType：{annotation?.claimType || t('gold.closure.notProvided')} · claimText：
            {annotation?.normalizedClaimText || t('gold.closure.notProvided')}
          </div>
          <div className="mt-1 font-medium">{t('gold.closure.runtimeIdentity')}</div>
          <div>
            hash：{identity.claimIdentityHash} · claimant：
            {identity.claimantPartyIds.join(', ') || t('gold.closure.notProvided')} · role：
            {identity.claimantRole}
          </div>
          <div>
            claimType：{identity.claimType} · claimText：
            {identity.normalizedClaimText || t('gold.closure.notProvided')}
          </div>
        </div>
      )}
      <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs">
        <span className="font-medium text-slate-700">
          {t('gold.aiCandidate')}:{' '}
          {ai?.outcome
            ? t(outcomes.find((item) => item.value === ai.outcome)?.label || 'status.unclear')
            : reviewItem?.candidateStatus === 'no_candidate'
              ? t('gold.noAiCandidate')
              : t('gold.noCandidateGenerated')}
        </span>
        {ai?.confidence !== undefined && (
          <span className="ml-3 text-slate-500">
            {t('gold.modelConfidence', { percent: Math.round(ai.confidence * 100) })}
          </span>
        )}
      </div>
      {failures.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-amber-700">
            {t('gold.preservedFailures', { count: failures.length })}
          </summary>
          {failures.map((failure) => (
            <div
              key={failure.id || `${failure.timestamp}-${failure.failureCode}`}
              className="text-slate-600 mt-1"
            >
              {failure.failureCode} · HTTP {failure.httpStatus || '-'} · {failure.timestamp} ·
              attempt {failure.attempt}
            </div>
          ))}
        </details>
      )}
      <div className="mt-4">
        <div className="text-sm font-semibold mb-2">{t('gold.extractionQuality')}</div>
        <div className="flex flex-wrap gap-2">
          {extractionStatuses.map((status) => (
            <button
              key={status.value}
              onClick={() => onUpdate(id, { claimId: id, claimExtractionStatus: status.value })}
              className={`px-2.5 py-1 rounded border text-xs ${annotation?.claimExtractionStatus === status.value ? 'bg-amber-500 text-white border-amber-500' : ''}`}
            >
              {t(status.label)}
            </button>
          ))}
        </div>
        {(annotation?.claimExtractionStatus === 'spurious' ||
          annotation?.claimExtractionStatus === 'duplicate') && (
          <div className="mt-1 text-xs text-amber-700">{t('gold.noOutcomeRequired')}</div>
        )}
      </div>
      {procedural ? (
        <div className="mt-4 rounded bg-slate-50 p-3 text-xs text-slate-600">
          {t('gold.proceduralOnly')}
        </div>
      ) : (
        <div className="mt-4">
          <div className="text-sm font-semibold mb-2">{t('gold.goldOutcome')}</div>
          <div className="flex flex-wrap gap-2">
            {outcomes.map((outcome) => (
              <button
                key={outcome.value}
                disabled={
                  annotation?.claimExtractionStatus === 'spurious' ||
                  annotation?.claimExtractionStatus === 'duplicate'
                }
                onClick={() => onUpdate(id, { claimId: id, goldOutcome: outcome.value })}
                className={`px-3 py-1.5 rounded border text-sm disabled:opacity-40 ${annotation?.goldOutcome === outcome.value ? 'bg-indigo-600 text-white border-indigo-600' : ''}`}
              >
                {t(outcome.label)}
              </button>
            ))}
          </div>
          {humanResult &&
            humanResult.reviewedResult?.claimResolutions?.some(
              (item) => item.claimId === id,
            ) && (
              <button
                type="button"
                className="mt-2 text-xs text-indigo-700 underline"
                onClick={() => onAdopt(id)}
              >
                {t('gold.adoptReview')}
              </button>
            )}
          <textarea
            className="mt-2 w-full border rounded p-2 text-sm"
            placeholder={t('gold.notesPlaceholder')}
            value={annotation?.notes || ''}
            onChange={(event) => onUpdate(id, { claimId: id, notes: event.target.value })}
          />
        </div>
      )}
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer text-slate-600">{t('gold.evidence')}</summary>
        <div className="mt-2 text-slate-600">
          {(claim.judgmentItems || []).map((item, index) => (
            <div key={item.id || index} className="mb-1">
              {t('gold.closure.evidenceNumber', { number: index + 1 })}:{' '}
              {item.sourceText || t('gold.unavailableText')}{' '}
              <span className="text-slate-400">({item.id})</span>
            </div>
          ))}
          <div>
            claimType：{claim.claimType || 'unknown'} · claimId：{id} · claimAnalysisScope：{scope}
          </div>
          <div>
            claimantPartyIds：{claim.claimantPartyId || t('gold.closure.notProvided')} ·
            claimantRole：{claim.claimantRole || claim.claimant}
          </div>
          <div>
            claimIdentityHash：{annotation?.claimIdentityHash || identity.claimIdentityHash}
          </div>
        </div>
      </details>
    </article>
  );
};

export const GoldAnnotationWorkspace: React.FC = () => {
  const { t } = useTranslation();
  const [goldState, setGoldState] = useState(readGoldState());
  const [records, setLoadedRecords] = useState<AnalysisCaseRecord[]>([]);
  const [reviewItems] = useState<SemanticReviewItem[]>(() => readSemanticReviewItems());
  const [setId, setSetId] = useState('');
  const [caseId, setCaseId] = useState('');
  const [filter, setFilter] = useState('all');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [draft, setDraft] = useState<GoldClaimAnnotation[]>([]);
  const [message, setMessage] = useState('');
  const [orphanTargets, setOrphanTargets] = useState<Record<string, string>>({});
  const [orphanReasons, setOrphanReasons] = useState<Record<string, string>>({});
  useEffect(() => {
    LaborAnalysisPipeline.getAllAnalysisRecords(false)
      .then(setLoadedRecords)
      .catch(() => setLoadedRecords([]));
  }, []);
  const activeSet = goldState.sets.find((item) => item.id === setId) || goldState.sets[0];
  useEffect(() => {
    if (activeSet && !setId) setSetId(activeSet.id);
  }, [activeSet, setId]);
  const setRecords = useMemo(
    () =>
      (activeSet?.caseIds || [])
        .map((id) => records.find((record) => record.caseId === id))
        .filter(Boolean) as AnalysisCaseRecord[],
    [activeSet, records],
  );
  const availableCases = useMemo(
    () => getAvailableGoldCaseRecords(records, activeSet?.caseIds || []),
    [records, activeSet?.caseIds],
  );
  const addCaseAvailability = getGoldCaseAvailabilityState(records.length, availableCases.length);
  const technicalFailureIds = readSemanticTechnicalFailures()
    .filter((item) => activeSet?.caseIds.includes(item.caseId))
    .map((item) => item.caseId);
  const visibleRecords = setRecords.filter((record) => {
    const annotation = getGoldCaseAnnotation(activeSet?.id || '', record.caseId);
    if (filter === 'all') return true;
    if (filter === 'technical_failure') return technicalFailureIds.includes(record.caseId);
    if (filter === 'no_candidate')
      return !reviewItems.some(
        (item) => item.caseId === record.caseId && item.candidateStatus !== 'no_candidate',
      );
    if (filter === 'extraction_unlabeled')
      return (record.claims || []).some(
        (claim) =>
          !annotation?.claimAnnotations.find((item) => item.claimId === claim.id)
            ?.claimExtractionStatus,
      );
    if (['wrong_type', 'spurious', 'duplicate', 'uncertain'].includes(filter))
      return annotation?.claimAnnotations.some((item) => item.claimExtractionStatus === filter);
    return goldCaseStatus(record, annotation) === filter;
  });
  const record = records.find((item) => item.caseId === caseId) || visibleRecords[0];
  const annotation =
    activeSet && record ? getGoldCaseAnnotation(activeSet.id, record.caseId) : undefined;
  const reviewItem = record ? reviewItems.find((item) => item.caseId === record.caseId) : undefined;
  const humanResult = reviewItem?.reviewedResult;
  const failures = record
    ? readSemanticTechnicalFailures().filter((item) => item.caseId === record.caseId)
    : [];
  const aiByClaim = reviewItems.reduce<
    Record<string, { outcome?: ClaimSupportStatus; confidence?: number }>
  >((map, item) => {
    item.semanticResult.claimResolutions?.forEach((resolution) => {
      map[`${item.caseId}::${resolution.claimId}`] = {
        outcome: resolution.outcome as ClaimSupportStatus,
        confidence: resolution.confidence,
      };
    });
    return map;
  }, {});
  const metrics = buildGoldMetrics(
    setRecords,
    goldState.annotations.filter((item) => item.goldSetId === activeSet?.id),
    aiByClaim,
    technicalFailureIds,
  );
  const identitySummary = useMemo(
    () =>
      setRecords
        .flatMap((item) =>
          (item.claims || []).map((claim) =>
            getGoldClaimIdentityStatusForRecord(
              item,
              getGoldCaseAnnotation(activeSet?.id || '', item.caseId)?.claimAnnotations.find(
                (annotation) => annotation.claimId === claim.id,
              ),
            ),
          ),
        )
        .reduce(
          (summary, status) => {
            summary[status] += 1;
            return summary;
          },
          {
            verified: 0,
            legacy_unverified: 0,
            identity_mismatch: 0,
            identity_missing: 0,
          } as Record<
            'verified' | 'legacy_unverified' | 'identity_mismatch' | 'identity_missing',
            number
          >,
        ),
    [activeSet?.id, setRecords, goldState.annotations],
  );
  const nonBenchmarkSummary = useMemo(
    () =>
      setRecords.reduce(
        (summary, item) => {
          const annotation = getGoldCaseAnnotation(activeSet?.id || '', item.caseId);
          (item.claims || []).forEach((claim) => {
            const status = annotation?.claimAnnotations.find(
              (entry) => entry.claimId === claim.id,
            )?.claimExtractionStatus;
            if (status && status !== 'correct') summary[status] += 1;
            if (claimAnalysisScopeForType(claim.claimType) === 'procedural')
              summary.procedural += 1;
          });
          return summary;
        },
        { wrong_type: 0, spurious: 0, duplicate: 0, uncertain: 0, procedural: 0 } as Record<
          'wrong_type' | 'spurious' | 'duplicate' | 'uncertain' | 'procedural',
          number
        >,
      ),
    [activeSet?.id, setRecords, goldState.annotations],
  );
  const orphanGoldClaims = useMemo(
    () =>
      record
        ? draft.filter((item) => !(record.claims || []).some((claim) => claim.id === item.claimId))
        : [],
    [record, draft],
  );
  useEffect(() => {
    if (record)
      setDraft(
        annotation?.claimAnnotations ||
          (record.claims || []).map((claim) => ({ claimId: claim.id || '' })),
      );
  }, [record?.caseId, activeSet?.id, annotation?.updatedAt]);
  const update = (claimId: string, value: Partial<GoldClaimAnnotation>) =>
    setDraft((items) =>
      items.map((item) => (item.claimId === claimId ? { ...item, ...value } : item)),
    );
  const adopt = (claimId: string) => {
    const outcome = humanResult?.reviewedResult.claimResolutions?.find(
      (item) => item.claimId === claimId,
    )?.outcome;
    if (outcome) update(claimId, { claimId, goldOutcome: outcome as ClaimSupportStatus });
  };
  const refresh = () => setGoldState(readGoldState());
  const create = () => {
    const next = createGoldSet(name || 'Competition Gold Set', description);
    refresh();
    setSetId(next.id);
    setName('');
    setDescription('');
  };
  const addCase = (id: string) => {
    if (!activeSet) return;
    setMessage(
      addCaseToGoldSet(activeSet.id, id)
        ? t('gold.closure.caseAdded')
        : t('gold.closure.caseAlreadyExists'),
    );
    refresh();
    setCaseId(id);
  };
  const confirmIdentity = (claimId: string) => {
    if (!activeSet || !record) return;
    const current = draft.find((item) => item.claimId === claimId);
    if (!window.confirm(t('gold.confirmBinding'))) return;
    const frozen = freezeGoldClaimIdentity(record, current, claimId);
    if (!frozen) return;
    const nextDraft = draft.some((item) => item.claimId === claimId)
      ? draft.map((item) => (item.claimId === claimId ? frozen : item))
      : [...draft, frozen];
    saveGoldCaseAnnotation(activeSet.id, record.caseId, nextDraft);
    setDraft(nextDraft);
    refresh();
    setMessage(t('gold.identityConfirmed'));
  };
  const rebindIdentity = (claimId: string, targetClaimId: string, reason: string) => {
    if (!activeSet || !record) return;
    if (draft.some((item) => item.claimId === targetClaimId && item.claimId !== claimId)) {
      setMessage(t('gold.closure.targetAlreadyAnnotated'));
      return;
    }
    const current = draft.find((item) => item.claimId === claimId);
    const rebound = rebindGoldClaimIdentity(record, current, targetClaimId, reason);
    if (!rebound) return;
    const nextDraft = draft.map((item) => (item.claimId === claimId ? rebound : item));
    saveGoldCaseAnnotation(activeSet.id, record.caseId, nextDraft);
    setDraft(nextDraft);
    refresh();
    setMessage(t('gold.closure.identityRebound'));
  };
  const save = () => {
    if (activeSet && record) {
      saveGoldCaseAnnotation(activeSet.id, record.caseId, draft);
      refresh();
      setMessage(t('gold.saveSuccess'));
    }
  };
  const exportSet = () => {
    if (!activeSet) return;
    const payload = buildGoldExportPayload(activeSet, records, goldState.annotations, aiByClaim);
    [
      ['gold-set.json', JSON.stringify(payload, null, 2), 'application/json'],
      ['gold-set.csv', buildGoldCsv(payload), 'text/csv;charset=utf-8'],
    ].forEach(([filename, content, type]) => {
      const url = URL.createObjectURL(new Blob([content], { type }));
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    });
  };
  return (
    <div
      className="min-h-full bg-slate-50/80 p-6 lg:p-8 space-y-8"
      data-testid="gold-annotation-workspace"
    >
      <header className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-slate-400">
            {t('gold.workspace')}
          </p>
          <h2 className="text-3xl font-semibold tracking-tight text-slate-950 mt-1">
            {t('gold.title')}
          </h2>
          <p className="text-sm text-slate-500 mt-2 max-w-2xl leading-6">{t('gold.description')}</p>
        </div>
        <button
          onClick={exportSet}
          disabled={!activeSet}
          className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold shadow-sm hover:bg-slate-800 disabled:opacity-40"
        >
          <Download className="inline w-4 h-4 mr-1" />
          {t('gold.exportSet')}
        </button>
      </header>
      <section className="bg-white/75 border border-slate-200/70 rounded-2xl p-4 flex flex-wrap gap-3 items-end shadow-sm">
        <label className="text-xs font-medium text-slate-500">
          {t('gold.selectSet')}
          <select
            className="block mt-1 border border-slate-200 rounded-xl bg-white px-3 py-2 text-sm"
            value={activeSet?.id || ''}
            onChange={(event) => setSetId(event.target.value)}
          >
            <option value="">{t('gold.closure.selectSetPlaceholder')}</option>
            {goldState.sets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <input
          className="border border-slate-200 rounded-xl bg-white px-3 py-2 text-sm"
          placeholder={t('gold.newSetName')}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <input
          className="border border-slate-200 rounded-xl bg-white px-3 py-2 text-sm"
          placeholder={t('gold.optionalDescription')}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        <button
          onClick={create}
          className="lawlens-primary-button px-3 py-2 rounded-xl text-sm font-medium"
        >
          <Plus className="inline w-4 h-4 mr-1" />
          {t('gold.createSet')}
        </button>
      </section>
      {activeSet ? (
        <>
          <GoldBenchmarkPanel
            activeSet={activeSet}
            records={setRecords}
            annotations={goldState.annotations}
          />
          <section className="bg-white/80 backdrop-blur-xl border border-white/80 rounded-[24px] p-5 shadow-[0_10px_32px_rgba(15,23,42,0.05)] flex flex-wrap gap-3 items-center">
            <strong className="text-sm text-slate-900">
              {t('gold.currentSet')}: {activeSet.name}
            </strong>
            <span className="text-xs text-slate-500">
              {t('gold.cases', { count: setRecords.length })}
            </span>
            <span className="text-xs text-slate-500">
              {t('gold.verified')}: {identitySummary.verified} · {t('gold.legacyUnverified')}:{' '}
              {identitySummary.legacy_unverified} · {t('gold.identityMismatch')}:{' '}
              {identitySummary.identity_mismatch} · {t('gold.identityMissing')}:{' '}
              {identitySummary.identity_missing}
            </span>
            <span className="text-xs text-slate-500">{t('gold.verifiedOnly')}</span>
            <span className="text-xs text-slate-500">
              {t('gold.closure.excludedSummary', {
                wrongType: nonBenchmarkSummary.wrong_type,
                spurious: nonBenchmarkSummary.spurious,
                duplicate: nonBenchmarkSummary.duplicate,
                uncertain: nonBenchmarkSummary.uncertain,
                procedural: nonBenchmarkSummary.procedural,
              })}
            </span>
            <span className="text-xs text-slate-500">
              {t('gold.validCoverage')}: {Math.round(metrics.validClaimCoverage * 100)}%
            </span>
            <span className="text-xs text-slate-500">
              {t('gold.extractionAccuracy')}: {Math.round(metrics.extractionAccuracy * 100)}%
            </span>
            <select
              className="border border-slate-200 rounded-xl bg-white px-3 py-2 text-sm"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="all">{t('gold.all')}</option>
              <option value="not_started">{t('gold.notStarted')}</option>
              <option value="in_progress">{t('gold.inProgress')}</option>
              <option value="completed">{t('gold.completed')}</option>
              <option value="extraction_unlabeled">{t('gold.extractionUnlabeled')}</option>
              <option value="wrong_type">{t('gold.wrongType')}</option>
              <option value="spurious">{t('gold.spurious')}</option>
              <option value="duplicate">{t('gold.duplicate')}</option>
              <option value="uncertain">{t('gold.uncertain')}</option>
              <option value="technical_failure">{t('gold.technicalFailure')}</option>
              <option value="no_candidate">{t('gold.closure.filterNoCandidate')}</option>
            </select>
            {addCaseAvailability === 'available' ? (
              <select
                aria-label={t('gold.addLocalCase')}
                className="border border-slate-200 rounded-xl bg-white px-3 py-2 text-sm"
                value=""
                onChange={(event) => event.target.value && addCase(event.target.value)}
              >
                <option value="">{t('gold.addLocalCase')}</option>
                {availableCases.map((item) => (
                  <option key={item.caseId} value={item.caseId}>
                    {item.title || item.caseId}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex flex-col gap-1">
                <select
                  aria-label={t('gold.addLocalCase')}
                  className="border border-slate-200 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-500"
                  value=""
                  disabled
                >
                  <option value="">
                    {addCaseAvailability === 'no_local_cases'
                      ? t('gold.localLibraryEmpty')
                      : t('gold.noCasesAvailable')}
                  </option>
                </select>
                <span className="text-xs text-slate-500">
                  {addCaseAvailability === 'no_local_cases'
                    ? t('gold.importCases')
                    : t('gold.allCasesAdded', { count: records.length })}
                </span>
              </div>
            )}
          </section>
          <div className="grid lg:grid-cols-[18rem_1fr] gap-5">
            <aside className="bg-white border rounded-xl p-3 max-h-[70vh] overflow-auto space-y-1">
              {visibleRecords.map((item) => (
                <button
                  key={item.caseId}
                  onClick={() => setCaseId(item.caseId)}
                  className={`w-full text-left p-3 rounded-lg text-sm ${record?.caseId === item.caseId ? 'bg-indigo-50 border border-indigo-200' : 'hover:bg-slate-50'}`}
                >
                  <div className="font-medium truncate">{item.title || item.caseId}</div>
                  <div className="text-xs text-slate-500 mt-1">
                    {goldCaseStatus(item, getGoldCaseAnnotation(activeSet.id, item.caseId))}
                  </div>
                </button>
              ))}
            </aside>
            <main className="bg-white border rounded-xl p-5">
              {record ? (
                <>
                  <div className="flex justify-between">
                    <div>
                      <h3 className="font-bold">{record.title || record.caseId}</h3>
                      <div className="text-xs text-slate-500 mt-1">
                        {record.caseNumber || record.caseId} ·{' '}
                        {record.court || t('gold.courtNotSpecified')}
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        if (window.confirm(t('gold.removeCase'))) {
                          removeCaseFromGoldSet(activeSet.id, record.caseId);
                          refresh();
                        }
                      }}
                      className="p-2 border rounded text-rose-600"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {orphanGoldClaims.length > 0 && (
                    <section className="my-4 rounded border border-rose-200 bg-rose-50 p-3 text-xs">
                      <div className="font-medium text-rose-800">{t('gold.orphanBinding')}</div>
                      {orphanGoldClaims.map((item) => (
                        <div key={item.claimId} className="mt-2 rounded bg-white p-2">
                          <div>
                            legacy claimId：{item.claimId} · Gold outcome：
                            {item.goldOutcome || t('gold.missingField')}
                          </div>
                          <select
                            className="mt-1 w-full rounded border px-2 py-1"
                            value={orphanTargets[item.claimId] || ''}
                            onChange={(event) =>
                              setOrphanTargets((values) => ({
                                ...values,
                                [item.claimId]: event.target.value,
                              }))
                            }
                          >
                            <option value="">{t('gold.closure.selectTarget')}</option>
                            {(record.claims || []).map((candidate) => (
                              <option key={candidate.id} value={candidate.id}>
                                {candidate.id} · {candidate.claimName}
                              </option>
                            ))}
                          </select>
                          <input
                            className="mt-1 w-full rounded border px-2 py-1"
                            placeholder={t('gold.closure.rebindReason')}
                            value={orphanReasons[item.claimId] || ''}
                            onChange={(event) =>
                              setOrphanReasons((values) => ({
                                ...values,
                                [item.claimId]: event.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="mt-1 rounded border border-indigo-400 px-2 py-1 text-indigo-700 disabled:opacity-50"
                            disabled={
                              !orphanTargets[item.claimId] || !orphanReasons[item.claimId]?.trim()
                            }
                            onClick={() =>
                              rebindIdentity(
                                item.claimId,
                                orphanTargets[item.claimId],
                                orphanReasons[item.claimId],
                              )
                            }
                          >
                            {t('gold.bindToCurrent')}
                          </button>
                        </div>
                      ))}
                    </section>
                  )}
                  {(record.claims || []).map((claim) => (
                    <GoldClaimCard
                      key={claim.id}
                      record={record}
                      caseId={record.caseId}
                      claim={claim}
                      annotation={draft.find((item) => item.claimId === claim.id)}
                      ai={aiByClaim[`${record.caseId}::${claim.id}`]}
                      reviewItem={reviewItem}
                      failures={failures}
                      humanResult={humanResult}
                      onUpdate={update}
                      onAdopt={adopt}
                      onConfirmIdentity={confirmIdentity}
                      availableClaims={record.claims || []}
                      onRebindIdentity={rebindIdentity}
                    />
                  ))}
                  <button
                    onClick={save}
                    className="mt-5 px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm"
                  >
                    <Save className="inline w-4 h-4 mr-1" />
                    {t('gold.saveButton')}
                  </button>
                  {message && <span className="ml-3 text-sm text-emerald-700">{message}</span>}
                </>
              ) : (
                <div className="text-slate-400">{t('gold.chooseCase')}</div>
              )}
            </main>
          </div>
        </>
      ) : (
        <div className="bg-white border rounded-xl p-8 text-slate-500">{t('gold.createFirst')}</div>
      )}
    </div>
  );
};
