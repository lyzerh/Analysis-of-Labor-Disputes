import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  getCurrentSemanticReviewAudit,
  readSemanticReviewItems,
  saveReviewedSemanticReviewItem,
  type SemanticReviewAction,
  type SemanticReviewCorrection,
  type SemanticReviewItem,
} from '../services/semantic';
import { currentSemanticReviewResult } from '../services/semantic/SemanticReviewQueue';
import type { OutcomeStatus, PartyRole } from '../services/semantic/SemanticResult';
import {
  presentClaimType,
  presentJudgmentItems,
} from '../services/presentation/ClaimTypePresentation';
import { getClaimTypeLabel } from '../services/presentation/domainLabels';
import { CollapsibleText } from './CollapsibleText';

interface SemanticReviewWorkspaceProps {
  items?: SemanticReviewItem[];
  storage?: Storage;
  onItemsChange?: (items: SemanticReviewItem[]) => void;
}
type ReasonFilter = 'all' | 'low_confidence' | 'unresolved' | 'evidence';
const actionButtonClass =
  'rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50';

function evidenceTexts(item: SemanticReviewItem): string[] {
  const values = [
    ...item.semanticResult.parties.map((party) => party.sourceEvidence?.text),
    ...item.semanticResult.claims.map((claim) => claim.sourceEvidence?.text),
    ...item.semanticResult.judgmentItems.map((judgment) => judgment.sourceEvidence?.text),
    ...item.semanticResult.claimResolutions.map((resolution) => resolution.sourceEvidence?.text),
  ].filter((text): text is string => Boolean(text?.trim()));
  return [...new Set(values)];
}

function matchesReason(item: SemanticReviewItem, filter: ReasonFilter): boolean {
  if (filter === 'all') return true;
  const codes = (getCurrentSemanticReviewAudit(item) || item.audit).reasonCodes;
  if (filter === 'low_confidence') return codes.includes('confidence_below_admission_threshold');
  if (filter === 'evidence')
    return codes.some((code) => code.includes('evidence') || code.includes('judgment_item'));
  return (
    item.semanticResult.status === 'unresolved' ||
    Boolean(item.unresolvedTargets?.length) ||
    codes.some(
      (code) =>
        code === 'unresolved_result' ||
        code === 'resolved_contains_unclear' ||
        code === 'required_relationship_missing',
    )
  );
}

const currentAudit = (item: SemanticReviewItem) =>
  getCurrentSemanticReviewAudit(item) || item.audit;

export const SemanticReviewWorkspace: React.FC<SemanticReviewWorkspaceProps> = ({
  items: initialItems,
  storage,
  onItemsChange,
}) => {
  const { t } = useTranslation();
  const partyRoleLabels: Record<PartyRole, string> = {
    employee: t('section.employee'),
    employer: t('section.employer'),
    other: t('review.otherParty', 'Other Party'),
    unknown: t('review.unspecified', 'Unspecified'),
  };
  const outcomeLabels: Record<OutcomeStatus, string> = {
    supported: t('status.supported'),
    partially_supported: t('status.partiallySupported'),
    not_supported: t('status.notSupported'),
    unclear: t('status.unclear'),
  };
  const actionLabels: Record<SemanticReviewAction, string> = {
    accept: t('review.acceptCandidate'),
    edit: t('review.editSave', 'Save Edited Result'),
    unresolved: t('review.unableDetermine'),
  };
  const auditReasonLabel = (code: string) =>
    t(`review.ui.auditReasons.${code}`, { defaultValue: t('review.ui.auditReasonFallback') });
  const [items, setItems] = useState<SemanticReviewItem[]>(
    () => initialItems || readSemanticReviewItems(storage),
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => initialItems?.[0]?.id || null);
  const [statusFilter, setStatusFilter] = useState<'pending' | 'reviewed'>('pending');
  const [reasonFilter, setReasonFilter] = useState<ReasonFilter>('all');
  const [correction, setCorrection] = useState<SemanticReviewCorrection>({});
  const [editing, setEditing] = useState(false);
  const [editingEvidence, setEditingEvidence] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (initialItems) setItems(initialItems);
  }, [initialItems]);

  const pendingItems = items.filter((item) => item.status === 'pending');
  const reviewedItems = items.filter((item) => item.status === 'reviewed');
  const visibleItems = useMemo(
    () =>
      items.filter(
        (item) =>
          item.status === statusFilter &&
          (statusFilter === 'reviewed' || matchesReason(item, reasonFilter)),
      ),
    [items, statusFilter, reasonFilter],
  );
  const selected = visibleItems.find((item) => item.id === selectedId) || visibleItems[0];
  const selectedIndex = selected ? visibleItems.findIndex((item) => item.id === selected.id) : -1;
  const activeResult = selected ? currentSemanticReviewResult(selected) : undefined;
  const evidence = selected ? evidenceTexts(selected) : [];
  const targetClaimIds = new Set(
    (selected?.unresolvedTargets || [])
      .filter((target) => target.type === 'claim_resolution' || target.type === 'claim')
      .map((target) => target.id)
      .filter((id): id is string => Boolean(id)),
  );
  const targetClaims = activeResult
    ? activeResult.claims.filter(
        (claim) => targetClaimIds.size === 0 || targetClaimIds.has(claim.id),
      )
    : [];
  const judgmentPresentations = activeResult
    ? presentJudgmentItems(activeResult.judgmentItems)
    : [];
  const selectedHasNoCandidate = selected?.candidateStatus === 'no_candidate';
  const fieldsEditable = selected?.status === 'pending' && (editing || selectedHasNoCandidate);
  const evidenceEditable =
    selected?.status === 'pending' && (editingEvidence || selectedHasNoCandidate);

  const updateItems = (next: SemanticReviewItem[]) => {
    setItems(next);
    onItemsChange?.(next);
  };
  const setPartyRole = (partyId: string, laborRole: PartyRole) =>
    setCorrection((current) => ({
      ...current,
      partyRoles: {
        ...current.partyRoles,
        [partyId]: { ...current.partyRoles?.[partyId], laborRole },
      },
    }));
  const setClaimOwner = (claimId: string, claimantRole: PartyRole) =>
    setCorrection((current) => ({
      ...current,
      claimOwners: {
        ...current.claimOwners,
        [claimId]: { ...current.claimOwners?.[claimId], claimantRole },
      },
    }));
  const setClaimOutcome = (claimId: string, outcome: OutcomeStatus) =>
    setCorrection((current) => ({
      ...current,
      claimOutcomes: {
        ...current.claimOutcomes,
        [claimId]: { ...current.claimOutcomes?.[claimId], outcome },
      },
    }));
  const setClaimJudgmentItems = (claimId: string, judgmentItemIds: string[]) =>
    setCorrection((current) => ({
      ...current,
      claimOutcomes: {
        ...current.claimOutcomes,
        [claimId]: { ...current.claimOutcomes?.[claimId], judgmentItemIds },
      },
    }));

  const saveReview = (
    reviewAction: SemanticReviewAction,
    nextCorrection: SemanticReviewCorrection = correction,
  ) => {
    if (!selected || selected.status !== 'pending') return;
    try {
      const hasUnclearClaim = Object.values(nextCorrection.claimOutcomes || {}).some(
        (claimOutcome) => claimOutcome.outcome === 'unclear',
      );
      const effectiveAction: SemanticReviewAction =
        reviewAction === 'edit' && hasUnclearClaim ? 'unresolved' : reviewAction;
      const reviewed = saveReviewedSemanticReviewItem(
        selected,
        nextCorrection,
        new Date().toISOString(),
        storage,
        { reviewAction: effectiveAction },
      );
      updateItems(items.map((item) => (item.id === reviewed.id ? reviewed : item)));
      setSelectedId(reviewed.id);
      setCorrection({});
      setEditing(false);
      setEditingEvidence(false);
      setStatusFilter('reviewed');
      setReasonFilter('all');
      setMessage(
        effectiveAction === 'unresolved' ? t('review.unresolvedSaved') : t('review.saveSuccess'),
      );
    } catch {
      setMessage(t('review.saveError'));
    }
  };
  const selectItem = (id: string) => {
    setSelectedId(id);
    setCorrection({});
    setEditing(false);
    setEditingEvidence(false);
    setMessage(null);
  };
  const moveSelection = (offset: number) => {
    if (selectedIndex < 0) return;
    const next = visibleItems[selectedIndex + offset];
    if (next) selectItem(next.id);
  };

  return (
    <div
      className="flex h-full min-h-[320px] min-h-0 flex-col bg-slate-100/70 p-5 lg:p-6"
      data-testid="semantic-review-workspace"
    >
      <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">{t('review.title')}</h2>
          <p className="mt-1 text-xs text-slate-500">{t('review.description')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => {
              setStatusFilter('pending');
              setReasonFilter('all');
            }}
            className={`${actionButtonClass} ${statusFilter === 'pending' ? 'border-amber-400 bg-amber-50 text-amber-800' : 'border-slate-200 bg-white text-slate-600'}`}
          >
            {t('review.pending')} ({pendingItems.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setStatusFilter('reviewed');
              setReasonFilter('all');
            }}
            className={`${actionButtonClass} ${statusFilter === 'reviewed' ? 'border-emerald-400 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-600'}`}
          >
            {t('review.processed')} ({reviewedItems.length})
          </button>
        </div>
      </div>
      {statusFilter === 'pending' && (
        <div
          className="mb-3 flex flex-wrap items-center gap-1.5"
          aria-label={t('review.ui.filterLabel')}
        >
          <span className="mr-1 text-[11px] text-slate-500">{t('review.filter')}:</span>
          {(
            [
              ['all', t('review.allPending')],
              ['low_confidence', t('review.lowConfidence')],
              ['unresolved', t('review.unresolved')],
              ['evidence', t('review.evidenceIssue')],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setReasonFilter(value)}
              className={`rounded border px-2 py-1 text-[11px] ${reasonFilter === value ? 'border-indigo-400 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-white text-slate-600'}`}
            >
              {label}
            </button>
          ))}
          <span className="ml-auto text-[11px] text-slate-500">
            {t('review.ui.showing', { count: visibleItems.length })}
          </span>
        </div>
      )}
      {message && (
        <div
          className="mb-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
          role="status"
        >
          {message}
        </div>
      )}
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(240px,0.8fr)_minmax(0,2fr)]">
        <aside
          className="min-h-0 overflow-y-auto rounded-[20px] border border-slate-200 bg-white p-3 shadow-sm"
          aria-label={t('review.ui.queueLabel')}
        >
          {visibleItems.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">{t('review.noCases')}</div>
          ) : (
            visibleItems.map((item) => {
              const itemResult = currentSemanticReviewResult(item);
              const firstClaim =
                itemResult.claims.find((claim) =>
                  item.unresolvedTargets?.some(
                    (target) =>
                      (target.type === 'claim_resolution' || target.type === 'claim') &&
                      target.id === claim.id,
                  ),
                ) || itemResult.claims[0];
              const resolution =
                firstClaim &&
                itemResult.claimResolutions.find(
                  (candidate) => candidate.claimId === firstClaim.id,
                );
              const audit = currentAudit(item);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectItem(item.id)}
                  className={`mb-2 w-full rounded-xl border p-3 text-left text-xs ${selected?.id === item.id ? 'border-indigo-400 bg-indigo-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                >
                  <div className="font-semibold text-slate-900">
                    {item.caseTitle || item.caseId}
                  </div>
                  <div className="mt-1 text-slate-500">
                    {item.caseId}
                    {firstClaim ? `｜${getClaimTypeLabel(firstClaim.claimType, t)}` : ''}
                  </div>
                  <div className="mt-1 text-slate-600">
                    {t('review.aiCandidate')}
                    {item.candidateStatus === 'no_candidate' && item.status === 'pending'
                      ? t('review.technicalFailureNoCandidate')
                      : resolution
                        ? outcomeLabels[resolution.outcome]
                        : outcomeLabels[itemResult.applicantOutcome]}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {audit.reasonCodes.map((code) => (
                      <span
                        key={code}
                        className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800"
                      >
                        {auditReasonLabel(code)}
                      </span>
                    ))}
                    {item.candidateStatus === 'no_candidate' && (
                      <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] text-orange-800">
                        {t('review.manualOnly')}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </aside>
        {!selected || !activeResult ? (
          <div className="rounded-[20px] border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
            {t('review.noCases')}
          </div>
        ) : (
          <section
            className="min-h-0 overflow-y-auto rounded-[20px] border border-slate-200 bg-white p-5 lg:p-6 shadow-sm"
            aria-label={t('review.ui.detailLabel')}
          >
            <div className="border-b border-slate-200 pb-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-slate-900">
                    {selected.caseTitle || selected.caseId}
                  </h3>
                  <div className="mt-1 text-xs text-slate-500">
                    {t('review.ui.caseId', { id: selected.caseId })}
                    {selected.court ? ` | ${t('review.ui.courtLabel')} ${selected.court}` : ''}
                    {selected.date ? ` | ${t('review.ui.dateLabel')} ${selected.date}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={selectedIndex <= 0}
                    onClick={() => moveSelection(-1)}
                    className={`${actionButtonClass} border-slate-200 bg-white text-slate-600`}
                  >
                    {t('review.previous')}
                  </button>
                  <button
                    type="button"
                    disabled={selectedIndex < 0 || selectedIndex >= visibleItems.length - 1}
                    onClick={() => moveSelection(1)}
                    className={`${actionButtonClass} border-slate-200 bg-white text-slate-600`}
                  >
                    {t('review.next')}
                  </button>
                </div>
              </div>
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <div className="font-semibold">{t('review.confirmReason')}</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {currentAudit(selected).reasonCodes.map((code) => (
                    <li key={code}>{auditReasonLabel(code)}</li>
                  ))}
                </ul>
                <details className="mt-2 text-[10px] text-amber-700">
                  <summary className="cursor-pointer">{t('review.technicalDetails')}</summary>
                  <div className="mt-1">{currentAudit(selected).reasonCodes.join('、')}</div>
                </details>
              </div>
            </div>
            <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4 text-xs">
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-800">
                <span>
                  {t('review.ui.candidateStatus')}
                  {selectedHasNoCandidate
                    ? t('review.technicalFailureNoCandidate')
                    : selected.status === 'pending'
                      ? selected.semanticResult.status === 'unresolved'
                        ? t('review.aiUnclear')
                        : t('review.needsReview')
                      : t('review.processedLabel')}
                </span>
                <span>
                  {t('review.ui.confidenceLabel')}
                  {selectedHasNoCandidate && selected.status === 'pending'
                    ? t('review.notApplicable')
                    : `${Math.round(activeResult.confidence * 100)}%`}
                </span>
                <span>
                  {t('review.ui.reviewStatusLabel')}
                  {selected.status === 'pending'
                    ? t('review.pendingLabel')
                    : `${t('review.processedLabel')}${selected.reviewedResult?.reviewAction ? ` | ${actionLabels[selected.reviewedResult.reviewAction]}` : ''}`}
                </span>
              </div>
              {selected.status === 'pending' && (
                <div className="mt-1 text-slate-600">
                  {selectedHasNoCandidate
                    ? t('review.noCandidateInstruction')
                    : selected.semanticResult.status === 'unresolved'
                      ? t('review.insufficientEvidence')
                      : t('review.candidateNeedsReview')}
                </div>
              )}
              <div className="mt-2 text-slate-800">
                {targetClaims.length > 0 ? t('review.targetClaims') : t('review.targetOverall')}
                {targetClaims.length > 0
                  ? targetClaims.map((claim) => getClaimTypeLabel(claim.claimType, t)).join('、')
                  : t('review.caseOverall')}
                {(selected.unresolvedTargets || []).some((target) => target.id) && (
                  <details className="mt-1 text-[10px] text-slate-500">
                    <summary className="cursor-pointer">{t('review.technicalDetails')}</summary>
                    <div>
                      {t('review.ui.technicalIds')}{' '}
                      {(selected.unresolvedTargets || [])
                        .map((target) => target.id || target.type)
                        .join('、')}
                    </div>
                  </details>
                )}
              </div>
              {selectedHasNoCandidate && selected.technicalFailureHistory && (
                <details className="mt-2 text-[10px] text-orange-800">
                  <summary className="cursor-pointer">
                    {t('review.technicalFailureDetails')}
                  </summary>
                  <div className="mt-1 space-y-0.5">
                    {selected.technicalFailureHistory.map((failure) => (
                      <div key={`${failure.timestamp}-${failure.attempt}`}>
                        {failure.failureStage} | {failure.failureCode}
                        {failure.httpStatus ? ` | HTTP ${failure.httpStatus}` : ''}
                        {` | ${t('review.ui.attemptLabel', { count: failure.attempt })} | `}
                        {failure.errorSummary}
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
            <div className="mt-4 grid gap-4 xl:grid-cols-2">
              <div className="space-y-3">
                <div>
                  <h4 className="text-xs font-semibold text-slate-700">
                    {t('review.ui.resultFields')}
                  </h4>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                    <label className="rounded border border-slate-200 p-2">
                      {t('review.applicantRole')}
                      <select
                        disabled={!fieldsEditable}
                        value={correction.applicantRole || activeResult.applicantRole}
                        onChange={(event) =>
                          setCorrection((current) => ({
                            ...current,
                            applicantRole: event.target.value as 'employee' | 'employer' | 'unknown',
                          }))
                        }
                        className="mt-1 w-full rounded border border-slate-200 bg-white px-1.5 py-1"
                      >
                        {Object.entries(partyRoleLabels)
                          .filter(([value]) => value !== 'other')
                          .map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                      </select>
                    </label>
                    {(['applicantOutcome', 'employeeOutcome', 'employerOutcome'] as const).map(
                      (key) => (
                        <label key={key} className="rounded border border-slate-200 p-2">
                          {key === 'applicantOutcome'
                            ? t('review.applicantOutcome')
                            : key === 'employeeOutcome'
                              ? t('review.employeeOutcome')
                              : t('review.employerOutcome')}
                          <select
                            disabled={!fieldsEditable}
                            value={(correction[key] || activeResult[key]) as string}
                            onChange={(event) =>
                              setCorrection((current) => ({
                                ...current,
                                [key]: event.target.value as OutcomeStatus,
                              }))
                            }
                            className="mt-1 w-full rounded border border-slate-200 bg-white px-1.5 py-1"
                          >
                            {Object.entries(outcomeLabels).map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </label>
                      ),
                    )}
                  </div>
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-slate-700">
                    {t('review.partyIdentity')}
                  </h4>
                  <div className="mt-2 space-y-1">
                    {activeResult.parties.map((party) => (
                      <label
                        key={party.id}
                        className="flex items-center justify-between gap-2 rounded border border-slate-200 px-2 py-1.5 text-xs"
                      >
                        <span className="min-w-0 truncate">{party.name}</span>
                        <select
                          disabled={!fieldsEditable}
                          value={correction.partyRoles?.[party.id]?.laborRole || party.laborRole}
                          onChange={(event) =>
                            setPartyRole(party.id, event.target.value as PartyRole)
                          }
                          className="rounded border border-slate-200 bg-white px-1.5 py-1"
                        >
                          {Object.entries(partyRoleLabels).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div>
                <h4 className="text-xs font-semibold text-slate-700">
                  {t('review.claimEvidence')}
                </h4>
                <div className="mt-2 space-y-2">
                  {targetClaims.length === 0 && activeResult.claims.length === 0 && (
                    <div className="rounded border border-dashed border-slate-200 p-3 text-xs text-slate-500">
                      {t('review.noStructuredClaims')}
                    </div>
                  )}
                  {activeResult.claims.map((claim) => {
                    const resolution = activeResult.claimResolutions.find(
                      (item) => item.claimId === claim.id,
                    );
                    const originalResolution = selected.semanticResult.claimResolutions.find(
                      (item) => item.claimId === claim.id,
                    );
                    const outcome =
                      correction.claimOutcomes?.[claim.id]?.outcome ||
                      resolution?.outcome ||
                      'unclear';
                    const selectedJudgmentIds =
                      correction.claimOutcomes?.[claim.id]?.judgmentItemIds ||
                      resolution?.judgmentItemIds ||
                      [];
                    const claimPresentation = presentClaimType(claim.claimType);
                    return (
                      <div
                        key={claim.id}
                        className={`rounded border p-2 text-xs ${targetClaimIds.size > 0 && targetClaimIds.has(claim.id) ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-200'}`}
                      >
                        <div className="font-medium text-slate-800">
                          {getClaimTypeLabel(claim.claimType, t)}
                          {claimPresentation.note ? (
                            <span className="ml-1 text-[10px] font-normal text-slate-500">
                              （{t('domain.claim.proceduralNote')}）
                            </span>
                          ) : null}
                          {targetClaimIds.has(claim.id) ? ` | ${t('review.ui.targetPending')}` : ''}
                        </div>
                        <div className="mt-1 font-medium text-slate-600">
                          {t('review.requestText')}
                        </div>
                        <CollapsibleText
                          text={claim.claimText || t('review.requestUnavailable')}
                          collapsedLines={4}
                          className="mt-0.5 text-slate-600"
                        />
                        {claimPresentation.rawValue && (
                          <details className="mt-1 text-[10px] text-slate-500">
                            <summary className="cursor-pointer">
                              {t('review.technicalDetails')}
                            </summary>
                            <div>
                              {t('review.ui.claimType')} {claimPresentation.rawValue}
                              <br />
                              {t('review.ui.claimId')} {claim.id}
                            </div>
                          </details>
                        )}
                        <div className="mt-2 text-[11px] text-slate-500">
                          {t('review.ui.aiAdvice')}
                          {selectedHasNoCandidate
                            ? t('review.noValue')
                            : originalResolution
                              ? outcomeLabels[originalResolution.outcome]
                              : t('review.noValue')}
                          ｜{t('review.ui.confidenceLabel')}
                          {selectedHasNoCandidate
                            ? t('review.notApplicable')
                            : originalResolution
                              ? `${Math.round(originalResolution.confidence * 100)}%`
                              : t('review.noValue')}
                        </div>
                        <div className="mt-2 rounded border border-indigo-100 bg-indigo-50/50 p-2">
                          <div className="font-medium text-slate-700">
                            {t('review.manualConfirm')}
                          </div>
                          <div
                            className="mt-1 flex flex-wrap gap-1"
                            data-testid="claim-outcome-options"
                          >
                            {Object.entries(outcomeLabels).map(([value, label]) => (
                              <button
                                key={value}
                                type="button"
                                disabled={selected.status !== 'pending'}
                                aria-pressed={outcome === value}
                                onClick={() => setClaimOutcome(claim.id, value as OutcomeStatus)}
                                className={`${actionButtonClass} ${outcome === value ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-700'}`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <label className="mt-2 block text-slate-600">
                          {t('review.ui.requestOwner')}
                          <select
                            disabled={!fieldsEditable}
                            value={
                              correction.claimOwners?.[claim.id]?.claimantRole || claim.claimantRole
                            }
                            onChange={(event) =>
                              setClaimOwner(claim.id, event.target.value as PartyRole)
                            }
                            className="mt-1 w-full rounded border border-slate-200 bg-white px-1.5 py-1"
                          >
                            {Object.entries(partyRoleLabels).map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="mt-2 rounded border border-slate-200 bg-white/70 p-2 text-slate-600">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="font-medium text-slate-700">
                                {t('review.relatedEvidence')}
                              </div>
                              <div className="mt-0.5 text-[10px] text-slate-500">
                                {t('review.evidenceHelp')}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={selected.status !== 'pending'}
                              onClick={() => setEditingEvidence((value) => !value)}
                              className={`${actionButtonClass} border-slate-300 bg-white text-slate-700`}
                              data-testid="evidence-edit-toggle"
                            >
                              {evidenceEditable
                                ? t('review.finishEvidenceEdit')
                                : t('review.editEvidence')}
                            </button>
                          </div>
                          {judgmentPresentations.length === 0 ? (
                            <div className="mt-2 text-[11px] text-slate-500">
                              {t('review.noRelatedEvidence')}
                            </div>
                          ) : (
                            <div className="mt-2 space-y-2">
                              {judgmentPresentations.map((judgment, index) => (
                                <div
                                  key={judgment.id}
                                  className="flex items-start gap-2 rounded border border-slate-100 p-2"
                                >
                                  <div className="pt-0.5">
                                    {evidenceEditable && (
                                      <input
                                        type="checkbox"
                                        aria-label={t('review.ui.selectJudgment', {
                                          count: index + 1,
                                        })}
                                        checked={selectedJudgmentIds.includes(judgment.id)}
                                        onChange={(event) =>
                                          setClaimJudgmentItems(
                                            claim.id,
                                            event.target.checked
                                              ? [...selectedJudgmentIds, judgment.id]
                                              : selectedJudgmentIds.filter(
                                                  (id) => id !== judgment.id,
                                                ),
                                          )
                                        }
                                      />
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="font-medium text-slate-700">
                                      {t('review.ui.judgmentNumber', { count: index + 1 })}
                                    </div>
                                    <CollapsibleText
                                      text={judgment.text || t('review.judgmentUnavailable')}
                                      collapsedLines={3}
                                      className="mt-0.5 text-slate-600"
                                    />
                                    <details className="mt-1 text-[10px] text-slate-500">
                                      <summary className="cursor-pointer">
                                        {t('review.technicalDetails')}
                                      </summary>
                                      <div>
                                        {t('review.ui.judgmentItemId')} {judgment.id}
                                      </div>
                                    </details>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="mt-4 grid gap-3 xl:grid-cols-2">
              <div className="rounded border border-indigo-100 bg-indigo-50/60 p-3 text-xs">
                <h4 className="font-semibold text-indigo-900">{t('review.verifiableSource')}</h4>
                {evidence.length === 0 ? (
                  <p className="mt-1 text-indigo-800">{t('review.noLocatedEvidence')}</p>
                ) : (
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-indigo-900">
                    {evidence.map((text) => (
                      <li key={text}>
                        <CollapsibleText text={text} collapsedLines={4} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs">
                <h4 className="font-semibold text-slate-700">{t('review.relatedContext')}</h4>
                <CollapsibleText
                  text={selected.context || t('review.noExtraContext')}
                  collapsedLines={4}
                  className="mt-1 font-sans text-slate-600"
                />
                <details className="mt-2">
                  <summary className="cursor-pointer text-[10px] text-slate-500">
                    {t('review.expandSource')}
                  </summary>
                  <div className="mt-1 text-slate-600">
                    {selected.context || t('review.noExtraContext')}
                  </div>
                </details>
              </div>
            </div>
            {selected.status === 'pending' && (
              <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => saveReview('unresolved', {})}
                  className={`${actionButtonClass} border-amber-300 bg-amber-50 text-amber-800`}
                >
                  {t('review.unableDetermine')}
                </button>
                {!selectedHasNoCandidate && !editing && (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className={`${actionButtonClass} border-slate-300 bg-white text-slate-700`}
                  >
                    {t('review.editFields')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => saveReview('edit')}
                  className={`${actionButtonClass} border-indigo-600 bg-indigo-600 text-white`}
                  data-testid="save-human-outcome"
                >
                  {editing ? t('review.saveEdit') : t('review.saveResult')}
                </button>
                {!selectedHasNoCandidate && (
                  <button
                    type="button"
                    onClick={() => saveReview('accept', {})}
                    className={`${actionButtonClass} border-emerald-600 bg-emerald-600 text-white`}
                  >
                    {t('review.acceptCandidate')}
                  </button>
                )}
              </div>
            )}
            {selected.status === 'reviewed' && (
              <div className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                {t('review.ui.savedPrefix', { date: selected.reviewedAt })}
                {selected.reviewedResult?.reviewAction
                  ? ` | ${actionLabels[selected.reviewedResult.reviewAction]}`
                  : ''}
                {selected.reviewedResult?.reviewAction === 'unresolved'
                  ? ` | ${t('review.analyticsBlocked')}`
                  : ''}
                {selected.candidateStatus === 'no_candidate'
                  ? ` | ${t('review.technicalFailureRetained')}`
                  : ''}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
