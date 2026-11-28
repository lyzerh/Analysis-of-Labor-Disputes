import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { sanitizeHttpUrl, isAllowedHrssFetchUrl } from '../../src/utils/urlSafety';
import { buildCompetitionValidationSnapshot } from '../../src/services/validation/CompetitionValidationSnapshot';
import { CandidatePoolSnapshotService } from '../../src/services/dataset/CandidatePoolSnapshotService';
import { allocateProportional, calculateCandidateHash } from '../../src/services/sampling/SamplingService';
import { evaluateAnalyticsAdmission, applyAcceptedSemanticResultToRecord } from '../../src/services/analytics/AnalyticsAdmission';
import { buildClaimIdentity } from '../../src/services/gold/ClaimIdentity';
import { ResearchAnalysisService } from '../../src/services/analysis/ResearchAnalysisService';
import { calculateProvenanceHash } from '../../src/services/analysis/AnalysisRunService';
import { analysisRecord } from './helpers/record-factories';
import type { AnalysisCaseRecord, AnalysisRun, CandidatePoolSnapshot } from '../../src/types';
import type { SemanticReviewItem } from '../../src/services/semantic/SemanticReviewQueue';
import type { SemanticResolutionResult } from '../../src/services/semantic/SemanticResult';

describe('Step 5: security hardening, snapshot accuracy, proportional sampling, and reproducibility', () => {
  it('blocks XSS schemes in sanitizeHttpUrl and enforces strict HTTPS allowlist in isAllowedHrssFetchUrl', () => {
    expect(sanitizeHttpUrl('https://hrss.sz.gov.cn/case/1')).toBe('https://hrss.sz.gov.cn/case/1');
    expect(sanitizeHttpUrl('http://example.com/doc')).toBe('http://example.com/doc');
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeHttpUrl('  JaVaScRiPt:fetch("https://evil.test")  ')).toBeNull();
    expect(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeHttpUrl('not-a-url')).toBeNull();

    expect(isAllowedHrssFetchUrl('https://hrss.sz.gov.cn/xxgk/1.html')).toBe(true);
    expect(isAllowedHrssFetchUrl('https://sub.hrss.sz.gov.cn/a')).toBe(true);
    expect(isAllowedHrssFetchUrl('http://hrss.sz.gov.cn/xxgk/1.html')).toBe(false);
    expect(isAllowedHrssFetchUrl('https://hrss.sz.gov.cn:8443/xxgk/1.html')).toBe(false);
    expect(isAllowedHrssFetchUrl('https://user:pass@hrss.sz.gov.cn/xxgk/1.html')).toBe(false);
    expect(isAllowedHrssFetchUrl('https://hrss.sz.gov.cn.evil.com/a')).toBe(false);
    expect(isAllowedHrssFetchUrl('http://127.0.0.1:3000/api/health')).toBe(false);

    const serverSource = readFileSync(new URL('../../server.ts', import.meta.url), 'utf8');
    expect(serverSource).not.toMatch(/\/api\/gemini\//);
    expect(serverSource).toMatch(/redirect:\s*["']manual["']/);
    expect(serverSource).toMatch(/127\.0\.0\.1/);
    expect(serverSource).not.toMatch(/app\.all\(\s*["']\/api\/fetch-document["']/);
  });

  it('resolves rawDocumentId and sourceId in CompetitionValidationSnapshot and preserves null originalCandidate for no_candidate', () => {
    const rec = analysisRecord('case_raw_laborinfo_9001', 'supported', {
      rawDocumentId: 'raw_laborinfo_9001',
    });
    const run: AnalysisRun = {
      id: 'run-prod-ids',
      analysisContractVersion: 'analysis-provenance-v1',
      mode: 'exhaustive',
      snapshotId: 'snap-1',
      snapshotFingerprint: 'fp-1',
      candidateHash: 'ch-1',
      inputCaseIds: ['raw_laborinfo_9001'],
      inputCaseCount: 1,
      engineVersions: { parserVersion: 'parser-v1', rulesetVersion: 'rules-v1' },
      semantic: { enabled: false },
      status: 'completed',
      createdAt: '2026-11-27T00:00:00.000Z',
      provenanceHash: 'ph-1',
    };
    const manualReview: SemanticReviewItem = {
      id: 'review-manual-1',
      caseId: 'case_raw_laborinfo_9001',
      status: 'pending',
      candidateStatus: 'no_candidate',
      semanticResult: {
        status: 'unresolved',
        resolver: 'llm',
        parties: [],
        claims: [],
        judgmentItems: [],
        claimResolutions: [],
        applicantRole: 'unknown',
        applicantOutcome: 'unclear',
        employeeOutcome: 'unclear',
        employerOutcome: 'unclear',
        confidence: 0,
        unresolvedReasonCodes: ['outcome_unclear'],
      },
      audit: { decision: 'fail', reasonCodes: ['unresolved_result'], admissionConfidenceThreshold: 0.8 },
      createdAt: '2026-11-27T00:00:00.000Z',
    };

    const snapshot = buildCompetitionValidationSnapshot({
      records: [rec],
      allRecords: [rec],
      reviewItems: [manualReview],
      analysisRuns: [run],
      librarySummary: { totalCases: 1, rawDocuments: 1 },
    });

    // Matched via rawDocumentId: counted under needs_review (not blocked!)
    expect(snapshot.analysisRuns[0].blocked).toBe(0);
    expect(snapshot.analysisRuns[0].needs_review).toBe(1);
    // Manual no_candidate does not fabricate an AI originalCandidate
    expect(snapshot.reviewItems[0].originalCandidate).toBeNull();
  });

  it('filters local snapshots by exact YYYY-MM-DD dates rather than truncating to year-only', async () => {
    const store: CandidatePoolSnapshot[] = [];
    const service = new CandidatePoolSnapshotService(
      { searchCases: async () => ({ items: [], total: 0, page: 1, perPage: 50, totalPages: 1 }) },
      {
        save: async (snap) => { store.push(snap); },
        get: async (id) => store.find((s) => s.id === id),
        list: async () => [],
      },
      { now: () => '2026-11-27T00:00:00.000Z', createId: () => 'snap-date-1' },
    );

    const records = [
      analysisRecord('jan-case', 'supported', { rawDocumentId: 'raw-jan', date: '2024-01-15', year: 2024 }),
      analysisRecord('jun-case', 'supported', { rawDocumentId: 'raw-jun', date: '2024-06-15', year: 2024 }),
      analysisRecord('dec-case', 'supported', { rawDocumentId: 'raw-dec', date: '2024-12-15', year: 2024 }),
    ];

    const snap = await service.buildLocalSnapshot(records, {
      startDate: '2024-03-01',
      endDate: '2024-09-30',
    });
    expect(snap.candidates.map((c) => c.caseId)).toEqual(['raw-jun']);
  });

  it('breaks exact fractional ties deterministically via integer modulus in allocateProportional', () => {
    // population = 6, sampleSize = 4 -> exact quotas for count=1 (4/6=0.666...) and count=4 (16/6=2.666...)
    // have mathematically identical remainders (4 mod 6 === 16 mod 6 === 4).
    // Deterministic tie-break must pick lexicographically earlier key 'A' over 'Z'.
    const allocation = allocateProportional([
      { key: 'Z', dimensions: { city: 'Z' }, candidateIds: ['z1', 'z2', 'z3', 'z4'], candidateCount: 4 },
      { key: 'A', dimensions: { city: 'A' }, candidateIds: ['a1'], candidateCount: 1 },
      { key: 'M', dimensions: { city: 'M' }, candidateIds: ['m1'], candidateCount: 1 },
    ], 4);
    expect(allocation.get('A')).toBe(1);
    expect(allocation.get('M')).toBe(1);
    expect(allocation.get('Z')).toBe(2);
  });

  it('guards SemanticReviewItem against re-parse claim drift and recovers shifted claim IDs via ClaimIdentity hash', () => {
    const baseRecord = analysisRecord('case-review-bind', 'unclear', {
      parties: [
        { id: 'p-emp', name: '张某', laborRole: 'employee', proceduralRoles: ['plaintiff'] },
        { id: 'p-er', name: '甲公司', laborRole: 'employer', proceduralRoles: ['defendant'] },
      ],
      claims: [{
        id: 'claim_1',
        claimName: '加班工资',
        claimType: 'overtime_pay',
        claimant: 'employee',
        claimantRole: 'employee',
        claimantPartyId: 'p-emp',
        supportStatus: 'unclear',
        sourceText: '请求支付加班工资10000元',
        requestedAmount: 10000,
      }],
    });
    const originalHash = buildClaimIdentity(baseRecord, baseRecord.claims[0]).claimIdentityHash;

    const approvedSemantic: SemanticResolutionResult = {
      status: 'resolved',
      resolver: 'llm',
      parties: [
        { id: 'p-emp', name: '张某', laborRole: 'employee', proceduralRoles: ['plaintiff'] },
        { id: 'p-er', name: '甲公司', laborRole: 'employer', proceduralRoles: ['defendant'] },
      ],
      claims: [{
        id: 'claim_1',
        claimantPartyIds: ['p-emp'],
        claimantRole: 'employee',
        claimType: 'overtime_pay',
        claimText: '请求支付加班工资10000元',
        requestedAmount: 10000,
      }],
      judgmentItems: [{ id: 'disp_1', text: '支付加班工资10000元' }],
      claimResolutions: [{
        claimId: 'claim_1',
        judgmentItemIds: ['disp_1'],
        outcome: 'supported',
        confidence: 1,
      }],
      applicantRole: 'employee',
      applicantOutcome: 'supported',
      employeeOutcome: 'supported',
      employerOutcome: 'not_supported',
      confidence: 1,
    };

    const review: SemanticReviewItem = {
      id: 'review-bound-1',
      caseId: 'case-review-bind',
      status: 'reviewed',
      semanticResult: approvedSemantic,
      audit: { decision: 'fail', reasonCodes: ['confidence_below_admission_threshold'], admissionConfidenceThreshold: 0.8 },
      auditContext: {
        rawText: '支付加班工资10000元',
        knownParties: approvedSemantic.parties,
        knownClaims: approvedSemantic.claims,
        knownJudgmentItems: approvedSemantic.judgmentItems,
        requiredClaimResolutionIds: ['claim_1'],
      },
      claimIdentityHashes: { claim_1: originalHash },
      createdAt: '2026-11-27T00:00:00.000Z',
      reviewedAt: '2026-11-27T01:00:00.000Z',
      reviewedResult: {
        source: 'human_review',
        reviewStatus: 'approved',
        reviewAction: 'accept',
        reviewedAt: '2026-11-27T01:00:00.000Z',
        reviewedResult: approvedSemantic,
      },
    };

    // 1. Shifted claim ID (new claim took claim_1, original moved to claim_2) -> recovers claim_2 safely!
    const shiftedRecord: AnalysisCaseRecord = {
      ...baseRecord,
      claims: [
        {
          id: 'claim_1',
          claimName: '经济补偿金',
          claimType: 'economic_compensation',
          claimant: 'employee',
          claimantRole: 'employee',
          claimantPartyId: 'p-emp',
          supportStatus: 'not_supported',
          sourceText: '请求支付经济补偿金5000元',
          requestedAmount: 5000,
        },
        { ...baseRecord.claims[0], id: 'claim_2' },
      ],
    };
    const shiftedAdmission = evaluateAnalyticsAdmission({ record: shiftedRecord, reviewItems: [review] });
    expect(shiftedAdmission.status).toBe('eligible');
    const projected = applyAcceptedSemanticResultToRecord(shiftedRecord, shiftedAdmission.acceptedSemanticResult);
    expect(projected.claims.find((c) => c.id === 'claim_1')?.supportStatus).toBe('not_supported');
    expect(projected.claims.find((c) => c.id === 'claim_2')?.supportStatus).toBe('supported');

    // 2. Genuine drift (original claim mutated/deleted, hash matches nothing) -> blocked with audit_failed!
    const driftedRecord: AnalysisCaseRecord = {
      ...baseRecord,
      claims: [{
        ...baseRecord.claims[0],
        requestedAmount: 99999,
      }],
    };
    const driftedAdmission = evaluateAnalyticsAdmission({ record: driftedRecord, reviewItems: [review] });
    expect(driftedAdmission.status).toBe('blocked');
    expect(driftedAdmission.reasonCodes).toContain('audit_failed');
  });

  it('freezes admitted records on AnalysisRun completion so subsequent replay is immune to live mutations', async () => {
    const ids = ['case-freeze-1'];
    const candidateHash = await calculateCandidateHash(ids);
    const snapshot: CandidatePoolSnapshot = {
      id: 'snap-freeze',
      source: 'laborinfo',
      filters: { remoteFilters: { provinces: ['广东省'], caseLevels: ['一审'] }, localEligibilityRules: { cities: [] } },
      candidateCount: 1,
      candidates: [{ caseId: 'case-freeze-1', city: '深圳', year: 2024, caseLevel: '一审' }],
      createdAt: '2026-11-27T00:00:00.000Z',
      snapshotVersion: 'candidate-pool-v1',
      filterContractVersion: 'laborinfo-filter-v2',
      candidateHash,
      snapshotFingerprint: 'fp-freeze',
      status: 'complete',
      expectedPages: 1,
      fetchedPages: 1,
      failedPages: [],
      duplicateCount: 0,
      limitedByMaxPages: false,
      exclusions: { excludedKnownTestCases: 0, excludedOther: 0, excludedUnknown: 0 },
      distribution: { byCity: { 深圳: 1 }, byYear: { 2024: 1 }, byCaseLevel: { 一审: 1 } },
    };

    const provenanceHash = await calculateProvenanceHash({
      mode: 'exhaustive',
      snapshotFingerprint: snapshot.snapshotFingerprint,
      candidateHash,
      inputCaseIds: ids,
      engineVersions: { parserVersion: 'parser-v1', rulesetVersion: 'rules-v1' },
      semantic: { enabled: false },
    });

    let savedRun: AnalysisRun = {
      id: 'run-freeze-1',
      analysisContractVersion: 'analysis-provenance-v1',
      mode: 'exhaustive',
      snapshotId: snapshot.id,
      snapshotFingerprint: snapshot.snapshotFingerprint,
      candidateHash,
      inputCaseIds: ids,
      inputCaseCount: 1,
      engineVersions: { parserVersion: 'parser-v1', rulesetVersion: 'rules-v1' },
      semantic: { enabled: false },
      status: 'pending',
      createdAt: '2026-11-27T00:00:00.000Z',
      provenanceHash,
    };

    let liveOutcome: 'supported' | 'not_supported' = 'supported';
    const service = new ResearchAnalysisService(
      {
        getAnalysisRun: async (id) => (id === savedRun.id ? structuredClone(savedRun) : undefined),
        listAnalysisRuns: async () => [structuredClone(savedRun)],
        markAnalysisRunRunning: async () => { savedRun = { ...savedRun, status: 'running' }; return structuredClone(savedRun); },
        markAnalysisRunCompleted: async (_id, summary, frozen) => {
          savedRun = { ...savedRun, status: 'completed', resultSummary: summary, frozenRecordsSnapshot: frozen };
          return structuredClone(savedRun);
        },
        markAnalysisRunFailed: async (_id, err) => { savedRun = { ...savedRun, status: 'failed', errorCode: err.code }; return structuredClone(savedRun); },
      },
      { save: async () => {}, get: async () => structuredClone(snapshot), list: async () => [] },
      { save: async () => {}, get: async () => undefined, list: async () => [] },
      {
        loadByInputCaseIds: async () => new Map([
          ['case-freeze-1', analysisRecord('case-freeze-1', liveOutcome)],
        ]),
      },
    );

    const firstExec = await service.executeResearchAnalysis(savedRun.id, (records) => records[0].employerOutcome);
    expect(firstExec.result?.result).toBe('supported');
    expect(savedRun.frozenRecordsSnapshot).toHaveLength(1);

    // Mutate live underlying record outcome after completion; replay MUST still yield the frozen 'supported' result!
    liveOutcome = 'not_supported';
    const replayExec = await service.executeResearchAnalysis(savedRun.id, (records) => records[0].employerOutcome);
    expect(replayExec.result?.result).toBe('supported');
  });
});
