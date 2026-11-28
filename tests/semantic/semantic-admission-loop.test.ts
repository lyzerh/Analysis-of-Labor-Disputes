import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateAnalyticsAdmission,
  filterAnalyticsEligibleRecords,
} from '../../src/services/analytics/AnalyticsAdmission';
import { LaborDisputeAnalyticsEngine } from '../../src/services/analytics/LaborDisputeAnalyticsEngine';
import {
  applySingleCaseSemanticRunState,
  runSingleCaseSemanticAnalysis,
} from '../../src/services/semantic/LlmRuntimeService';
import {
  readAcceptedSemanticEntry,
} from '../../src/services/semantic/SemanticAcceptedStorage';
import {
  createSemanticReviewItemFromAudit,
  reviewSemanticReviewItem,
} from '../../src/services/semantic/SemanticReviewQueue';
import { createBrowserXaiSemanticClient } from '../../src/services/semantic/BrowserXaiSemanticClient';
import { browserXaiTranslationClient } from '../../src/services/translation/BrowserXaiTranslationClient';
import { mapAnalysisRecordToProcessingStage } from '../../src/services/presentation/PipelineStagePresentation';
import { analysisRecord } from '../outcome/helpers/record-factories';
import type { RawDocument } from '../../src/types';
import type { SemanticResolutionResult } from '../../src/services/semantic/SemanticResult';

class MemoryStorage {
  private readonly store = new Map<string, string>();
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  setItem(key: string, value: string): void { this.store.set(key, value); }
  removeItem(key: string): void { this.store.delete(key); }
  clear(): void { this.store.clear(); }
  key(index: number): string | null { return [...this.store.keys()][index] ?? null; }
  get length(): number { return this.store.size; }
}

const makeSemanticResult = (
  overrides: Partial<SemanticResolutionResult> = {},
): SemanticResolutionResult => ({
  status: 'resolved',
  resolver: 'llm',
  parties: [
    { id: 'party_1', name: '张某', laborRole: 'employee', proceduralRoles: ['plaintiff'] },
    { id: 'party_2', name: '甲公司', laborRole: 'employer', proceduralRoles: ['defendant'] },
  ],
  claims: [{
    id: 'claim_1',
    claimantPartyIds: ['party_1'],
    claimantRole: 'employee',
    claimType: 'overtime_pay',
    claimText: '请求支付加班工资10000元',
  }],
  judgmentItems: [{ id: 'disp_1', text: '一、被告甲公司支付原告张某加班工资10000元' }],
  claimResolutions: [{
    claimId: 'claim_1',
    judgmentItemIds: ['disp_1'],
    outcome: 'supported',
    confidence: 0.92,
    sourceEvidence: { text: '一、被告甲公司支付原告张某加班工资10000元' },
  }],
  applicantRole: 'employee',
  applicantOutcome: 'supported',
  employeeOutcome: 'supported',
  employerOutcome: 'not_supported',
  confidence: 0.92,
  ...overrides,
});

describe('Step 2: semantic persistence, human-review admission, and truncation safety', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('persists an audit-passing (safe) LLM result, updates stage to safe, and projects it into Analytics', async () => {
    const storage = new MemoryStorage() as unknown as Storage;
    vi.stubGlobal('window', { localStorage: storage });
    vi.stubGlobal('localStorage', storage);

    const rawDoc: RawDocument = {
      id: 'raw_safe_1',
      source: 'laborinfo',
      sourceId: 'safe_1',
      title: '张某与甲公司劳动争议一审民事判决书',
      contentType: 'json',
      rawText: '原告：张某。被告：甲公司。原告请求支付加班工资10000元。判决如下：一、被告甲公司支付原告张某加班工资10000元。',
      judgmentDispositionText: '一、被告甲公司支付原告张某加班工资10000元。',
      contentHash: 'hash-safe-1',
      importedAt: '2026-11-27T00:00:00.000Z',
    };
    const unresolvedCase = analysisRecord('case_safe_1', 'unclear', {
      parties: [
        { id: 'party_1', name: '张某', laborRole: 'employee', proceduralRoles: ['plaintiff'] },
        { id: 'party_2', name: '甲公司', laborRole: 'employer', proceduralRoles: ['defendant'] },
      ],
      claims: [{
        id: 'claim_1',
        claimName: '加班工资',
        claimType: 'overtime_pay',
        claimant: 'employee',
        claimantRole: 'employee',
        claimantPartyId: 'party_1',
        supportStatus: 'unclear',
        sourceText: '请求支付加班工资10000元',
        judgmentItems: [],
      }],
      judgmentItems: [{
        id: 'disp_1',
        action: 'pay',
        targetPartyRole: 'plaintiff',
        sourceText: '一、被告甲公司支付原告张某加班工资10000元',
      }],
      unresolvedReferences: [{
        referencedClaimIds: ['claim_1'],
        sourceText: '请求支付加班工资10000元',
        resolutionMethod: 'unresolved',
        needsSemanticResolution: true,
        confidence: 0,
      }],
      outcomeDiagnostics: [{
        target: 'claim',
        claimId: 'claim_1',
        outcome: 'unclear',
        reasonCode: 'disposition_not_matched',
        needsReview: true,
      }],
      judgmentDispositionText: '一、被告甲公司支付原告张某加班工资10000元。',
    });

    const llmOutput = makeSemanticResult();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(llmOutput) }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const runResult = await runSingleCaseSemanticAnalysis(unresolvedCase, rawDoc, { enabled: true, apiKey: 'xai-test' });
    expect(runResult.status).toBe('safe');
    expect(runResult.semanticResult).toBeDefined();
    expect(readAcceptedSemanticEntry('case_safe_1', storage)).toBeDefined();

    const updatedRecord = applySingleCaseSemanticRunState(unresolvedCase, runResult);
    expect(updatedRecord.semanticResolutionStatus).toBe('resolved');
    expect(mapAnalysisRecordToProcessingStage(updatedRecord)).toBe('safe');

    const admission = evaluateAnalyticsAdmission({ record: updatedRecord });
    expect(admission).toMatchObject({ status: 'eligible', source: 'llm', reasonCodes: [] });

    const filtered = filterAnalyticsEligibleRecords([updatedRecord]);
    expect(filtered.eligibleRecords).toHaveLength(1);
    expect(filtered.eligibleRecords[0]).toMatchObject({
      employeeOutcome: 'supported',
      employerOutcome: 'not_supported',
      applicantOutcome: 'supported',
    });
    expect(filtered.eligibleRecords[0].claims[0].supportStatus).toBe('supported');
    // Original record remains immutable.
    expect(updatedRecord.employeeOutcome).toBe('unclear');

    const report = LaborDisputeAnalyticsEngine.generateReport([updatedRecord]);
    expect(report.overall.includedCases).toBe(1);
    expect(report.targetCities.find((city) => city.city === '深圳')?.employeeOutcome.supported).toBe(1);
  });

  it('admits a human-approved low-confidence or ungrounded-evidence ai_candidate after accept/edit', () => {
    const rawText = '原告：张某。被告：甲公司。判决如下：一、被告甲公司支付原告张某加班工资10000元。';
    const lowConfCandidate = makeSemanticResult({
      status: 'unresolved',
      confidence: 0.65,
      unresolvedReasonCodes: ['claim_judgment_match_unclear'],
      claimResolutions: [{
        claimId: 'claim_1',
        judgmentItemIds: ['disp_1'],
        outcome: 'supported',
        confidence: 0.65,
        sourceEvidence: { text: '不存在于原文的AI幻觉引用' },
      }],
    });
    const pendingItem = createSemanticReviewItemFromAudit({
      caseId: 'case_ai_review',
      result: lowConfCandidate,
      audit: {
        decision: 'fail',
        reasonCodes: ['unresolved_result', 'confidence_below_admission_threshold', 'source_evidence_not_found'],
        admissionConfidenceThreshold: 0.8,
      },
      auditContext: {
        rawText,
        knownParties: lowConfCandidate.parties,
        knownClaims: lowConfCandidate.claims,
        knownJudgmentItems: lowConfCandidate.judgmentItems,
        requiredClaimResolutionIds: ['claim_1'],
      },
      unresolvedTargets: [{ type: 'claim_resolution', id: 'claim_1', reasonCode: 'claim_judgment_match_unclear' }],
      createdAt: '2026-11-27T01:00:00.000Z',
    })!;

    const reviewed = reviewSemanticReviewItem(
      pendingItem,
      { claimOutcomes: { claim_1: { outcome: 'supported' } } },
      '2026-11-27T02:00:00.000Z',
      { reviewAction: 'edit' },
    );

    expect(reviewed.reviewedResult?.reviewedResult.status).toBe('resolved');
    expect(reviewed.reviewedResult?.reviewedResult.confidence).toBe(1);
    expect(reviewed.reviewedResult?.reviewedResult.claimResolutions[0].sourceEvidence).toBeUndefined();

    const admission = evaluateAnalyticsAdmission({
      record: analysisRecord('case_ai_review', 'unclear'),
      reviewItems: [reviewed],
    });
    expect(admission).toMatchObject({ status: 'eligible', source: 'human_review', reasonCodes: [] });
  });

  it('does not let an earlier unresolved review poison a newer valid human approval for the same case', () => {
    const rawText = '原告：张某。被告：甲公司。判决如下：一、被告甲公司支付原告张某加班工资10000元。';
    const candidate = makeSemanticResult({ confidence: 0.7 });
    const auditContext = {
      rawText,
      knownParties: candidate.parties,
      knownClaims: candidate.claims,
      knownJudgmentItems: candidate.judgmentItems,
      requiredClaimResolutionIds: ['claim_1'],
    };
    const earlierPending = createSemanticReviewItemFromAudit({
      id: 'review-old',
      caseId: 'case_multi_review',
      result: candidate,
      audit: { decision: 'fail', reasonCodes: ['confidence_below_admission_threshold'], admissionConfidenceThreshold: 0.8 },
      auditContext,
      createdAt: '2026-11-27T01:00:00.000Z',
    })!;
    const earlierUnresolved = reviewSemanticReviewItem(
      earlierPending,
      {},
      '2026-11-27T01:30:00.000Z',
      { reviewAction: 'unresolved' },
    );
    const laterPending = createSemanticReviewItemFromAudit({
      id: 'review-new',
      caseId: 'case_multi_review',
      result: candidate,
      audit: { decision: 'fail', reasonCodes: ['confidence_below_admission_threshold'], admissionConfidenceThreshold: 0.8 },
      auditContext,
      createdAt: '2026-11-27T02:00:00.000Z',
    })!;
    const laterApproved = reviewSemanticReviewItem(
      laterPending,
      {},
      '2026-11-27T02:30:00.000Z',
      { reviewAction: 'accept' },
    );

    const admission = evaluateAnalyticsAdmission({
      record: analysisRecord('case_multi_review', 'unclear'),
      reviewItems: [earlierUnresolved, laterApproved],
    });
    expect(admission).toMatchObject({ status: 'eligible', source: 'human_review', reasonCodes: [] });
  });

  it('classifies truncated non-empty partial JSON from xAI as output_truncated instead of invalid_json', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{
        message: { content: '{"status":"resolved","resolver":"llm","parties":[' },
        finish_reason: 'length',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const client = createBrowserXaiSemanticClient('xai-test');
    await expect(client.models.generateContent({
      model: 'grok-4.20-0309-reasoning',
      contents: 'test',
    })).rejects.toMatchObject({ code: 'output_truncated' });
  });

  it('rejects length-truncated translation responses instead of caching them as completed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{
        message: { content: 'Partial English translation cut off mid-sentence' },
        finish_reason: 'length',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    await expect(browserXaiTranslationClient.translate('测试裁判文书正文', 'xai-test'))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });
});
