import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GeminiSemanticResultResolver,
  SEMANTIC_LLM_MODEL,
  SEMANTIC_LLM_PROVIDER,
  SEMANTIC_RESOLUTION_RESULT_JSON_SCHEMA,
  SEMANTIC_RESULT_PROMPT_VERSION,
  auditSemanticResolutionResult,
  parseSemanticResolutionResult,
  resolveUnresolvedSemanticTaskWithAudit,
  runSingleCaseSemanticAnalysis,
  type SemanticResolutionResult,
  type UnresolvedSemanticTask,
} from '../../src/services/semantic';
import { saveAcceptedSemanticEntry } from '../../src/services/semantic/SemanticAcceptedStorage';
import { ResearchAnalysisService } from '../../src/services/analysis/ResearchAnalysisService';
import { calculateProvenanceHash } from '../../src/services/analysis/AnalysisRunService';
import { calculateCandidateHash } from '../../src/services/sampling/SamplingService';
import { analysisRecord } from '../outcome/helpers/record-factories';
import type { AnalysisRun, CandidatePoolSnapshot, RawDocument, SemanticAnalysisConfig } from '../../src/types';

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();
  get length(): number { return this.store.size; }
  clear(): void { this.store.clear(); }
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  key(index: number): string | null { return [...this.store.keys()][index] ?? null; }
  removeItem(key: string): void { this.store.delete(key); }
  setItem(key: string, value: string): void { this.store.set(key, value); }
}

const rawText = '原告：张某。被告：甲公司。原告请求支付加班工资10000元。判决如下：一、被告甲公司向原告张某支付加班工资10000元。';

const task: UnresolvedSemanticTask = {
  status: 'unresolved',
  caseId: 'case-step4-1',
  reasonCodes: ['claim_judgment_match_unclear'],
  rawText,
  knownParties: [
    { id: 'party-emp', name: '张某', laborRole: 'employee', proceduralRoles: ['plaintiff'] },
    { id: 'party-er', name: '甲公司', laborRole: 'employer', proceduralRoles: ['defendant'] },
  ],
  knownClaims: [{
    id: 'claim-1',
    claimantPartyIds: ['party-emp'],
    claimantRole: 'employee',
    claimType: 'overtime_pay',
    claimLabel: '加班工资',
    claimText: '原告请求支付加班工资10000元。',
  }],
  knownJudgmentItems: [
    { id: 'disp_1', text: '一、被告甲公司向原告张某支付加班工资10000元' },
  ],
  unresolvedTargets: [{ type: 'claim_resolution', id: 'claim-1', reasonCode: 'claim_judgment_match_unclear' }],
};

describe('Step 4: V2 slim output, provenance stamping, grounded evidence, and AnalysisRun semantic toggle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('removes resolverErrorCode from LLM JSON schema and rejects provider-fabricated errorCode or provenance', async () => {
    expect('resolverErrorCode' in SEMANTIC_RESOLUTION_RESULT_JSON_SCHEMA.properties).toBe(false);
    expect('provenance' in SEMANTIC_RESOLUTION_RESULT_JSON_SCHEMA.properties).toBe(false);

    const fabricatedError = {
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
      unresolvedReasonCodes: ['insufficient_context'],
      resolverErrorCode: 'timeout',
    };
    const resolver = new GeminiSemanticResultResolver({
      apiKey: 'test',
      provider: 'xai',
      modelName: SEMANTIC_LLM_MODEL,
      client: { models: { generateContent: vi.fn().mockResolvedValue({ text: JSON.stringify(fabricatedError) }) } },
    });
    const resolved = await resolver.resolve(task);
    expect(resolved.resolverErrorCode).toBe('schema_invalid');

    const fabricatedProvenance = {
      status: 'resolved',
      resolver: 'llm',
      parties: [],
      claims: [],
      judgmentItems: [],
      claimResolutions: [{
        claimId: 'claim-1',
        judgmentItemIds: ['disp_1'],
        outcome: 'supported',
        confidence: 0.95,
        sourceEvidence: { text: '一、被告甲公司向原告张某支付加班工资10000元' },
      }],
      applicantRole: 'employee',
      applicantOutcome: 'supported',
      employeeOutcome: 'supported',
      employerOutcome: 'not_supported',
      confidence: 0.95,
      provenance: { provider: 'spoofed', model: 'fake', promptVersion: 'v0', resolvedAt: '2020-01-01T00:00:00.000Z' },
    };
    const resolver2 = new GeminiSemanticResultResolver({
      apiKey: 'test',
      provider: 'xai',
      modelName: SEMANTIC_LLM_MODEL,
      client: { models: { generateContent: vi.fn().mockResolvedValue({ text: JSON.stringify(fabricatedProvenance) }) } },
    });
    const resolved2 = await resolver2.resolve(task);
    expect(resolved2.resolverErrorCode).toBe('schema_invalid');
  });

  it('hydrates slim empty arrays from task facts, stamps V2 provenance, and passes audit when grounded evidence is present', async () => {
    const slimLlmPayload = {
      status: 'resolved',
      resolver: 'llm',
      parties: [],
      claims: [],
      judgmentItems: [],
      claimResolutions: [{
        claimId: 'claim-1',
        judgmentItemIds: ['disp_1'],
        outcome: 'supported',
        confidence: 0.94,
        sourceEvidence: { text: '一、被告甲公司向原告张某支付加班工资10000元' },
      }],
      applicantRole: 'employee',
      applicantOutcome: 'supported',
      employeeOutcome: 'supported',
      employerOutcome: 'not_supported',
      confidence: 0.94,
    };

    const resolver = new GeminiSemanticResultResolver({
      apiKey: 'test',
      provider: SEMANTIC_LLM_PROVIDER,
      modelName: SEMANTIC_LLM_MODEL,
      promptVersion: SEMANTIC_RESULT_PROMPT_VERSION,
      now: () => '2026-11-27T12:00:00.000Z',
      client: { models: { generateContent: vi.fn().mockResolvedValue({ text: JSON.stringify(slimLlmPayload) }) } },
    });

    const audited = await resolveUnresolvedSemanticTaskWithAudit(task, resolver);
    expect(audited.audit.decision).toBe('pass');
    expect(audited.result.parties).toHaveLength(2);
    expect(audited.result.claims).toHaveLength(1);
    expect(audited.result.claims[0]).not.toHaveProperty('claimLabel');
    expect(audited.result.judgmentItems).toHaveLength(1);
    expect(audited.result.provenance).toEqual({
      provider: SEMANTIC_LLM_PROVIDER,
      model: SEMANTIC_LLM_MODEL,
      promptVersion: SEMANTIC_RESULT_PROMPT_VERSION,
      resolvedAt: '2026-11-27T12:00:00.000Z',
    });
    // Runtime-stamped provenance survives local schema re-parsing.
    expect(() => parseSemanticResolutionResult(audited.result)).not.toThrow();
  });

  it('rejects LLM resolved claimResolutions that omit sourceEvidence and routes them to human review', async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
    vi.stubGlobal('localStorage', storage);

    const ungroundedLlmPayload: SemanticResolutionResult = {
      status: 'resolved',
      resolver: 'llm',
      parties: [],
      claims: [],
      judgmentItems: [],
      claimResolutions: [{
        claimId: 'claim-1',
        judgmentItemIds: ['disp_1'],
        outcome: 'supported',
        confidence: 0.96,
      }],
      applicantRole: 'employee',
      applicantOutcome: 'supported',
      employeeOutcome: 'supported',
      employerOutcome: 'not_supported',
      confidence: 0.96,
    };

    // Direct audit with requireGroundedEvidence: true
    const directAudit = auditSemanticResolutionResult({
      ...ungroundedLlmPayload,
      parties: task.knownParties!,
      claims: task.knownClaims!.map(({ claimLabel: _label, ...c }) => c),
      judgmentItems: task.knownJudgmentItems!,
    }, {
      rawText,
      knownParties: task.knownParties,
      knownClaims: task.knownClaims,
      knownJudgmentItems: task.knownJudgmentItems,
      requiredClaimResolutionIds: ['claim-1'],
      requireGroundedEvidence: true,
    });
    expect(directAudit.decision).toBe('fail');
    expect(directAudit.reasonCodes).toContain('source_evidence_not_found');

    // End-to-end single-case runtime: missing sourceEvidence cannot enter `safe`
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(ungroundedLlmPayload) }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const rawDoc: RawDocument = {
      id: 'raw-step4-1',
      source: 'laborinfo',
      sourceId: 'step4-1',
      title: '张某与甲公司劳动争议',
      contentType: 'json',
      rawText,
      contentHash: 'hash-step4',
      importedAt: '2026-11-27T00:00:00.000Z',
    };
    const rec = analysisRecord('case-step4-1', 'unclear', {
      parties: [
        { id: 'party-emp', name: '张某', laborRole: 'employee', proceduralRoles: ['plaintiff'] },
        { id: 'party-er', name: '甲公司', laborRole: 'employer', proceduralRoles: ['defendant'] },
      ],
      claims: [{
        id: 'claim-1',
        claimName: '加班工资',
        claimType: 'overtime_pay',
        claimant: 'employee',
        claimantRole: 'employee',
        claimantPartyId: 'party-emp',
        supportStatus: 'unclear',
        sourceText: '原告请求支付加班工资10000元。',
        judgmentItems: [],
      }],
      judgmentItems: [{ id: 'disp_1', action: 'pay', targetPartyRole: 'plaintiff', sourceText: '一、被告甲公司向原告张某支付加班工资10000元' }],
      unresolvedReferences: [{
        referencedClaimIds: ['claim-1'],
        sourceText: '原告请求支付加班工资10000元。',
        resolutionMethod: 'unresolved',
        needsSemanticResolution: true,
        confidence: 0,
      }],
    });

    const runResult = await runSingleCaseSemanticAnalysis(rec, rawDoc, { enabled: true, apiKey: 'xai-test' });
    expect(runResult.status).toBe('review');
    expect(runResult.auditReasonCodes).toContain('source_evidence_not_found');
    expect(runResult.reviewItem?.semanticResult.provenance?.provider).toBe(SEMANTIC_LLM_PROVIDER);
  });

  it('honors AnalysisRun.semantic toggle and provenance matching in ResearchAnalysisService', async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
    vi.stubGlobal('localStorage', storage);

    const acceptedResult: SemanticResolutionResult = {
      status: 'resolved',
      resolver: 'llm',
      provenance: {
        provider: SEMANTIC_LLM_PROVIDER,
        model: SEMANTIC_LLM_MODEL,
        promptVersion: SEMANTIC_RESULT_PROMPT_VERSION,
        resolvedAt: '2026-11-27T12:00:00.000Z',
      },
      parties: task.knownParties!,
      claims: task.knownClaims!.map(({ claimLabel: _label, ...c }) => c),
      judgmentItems: task.knownJudgmentItems!,
      claimResolutions: [{
        claimId: 'claim-1',
        judgmentItemIds: ['disp_1'],
        outcome: 'supported',
        confidence: 0.95,
        sourceEvidence: { text: '一、被告甲公司向原告张某支付加班工资10000元' },
      }],
      applicantRole: 'employee',
      applicantOutcome: 'supported',
      employeeOutcome: 'supported',
      employerOutcome: 'not_supported',
      confidence: 0.95,
    };

    saveAcceptedSemanticEntry({
      caseId: 'case-llm-toggle',
      result: acceptedResult,
      audit: { decision: 'pass', reasonCodes: [], admissionConfidenceThreshold: 0.8 },
      auditContext: {
        rawText,
        knownParties: task.knownParties,
        knownClaims: task.knownClaims!.map(({ claimLabel: _label, ...c }) => c),
        knownJudgmentItems: task.knownJudgmentItems,
        requiredClaimResolutionIds: ['claim-1'],
        requireGroundedEvidence: true,
      },
      provider: SEMANTIC_LLM_PROVIDER,
      model: SEMANTIC_LLM_MODEL,
      promptVersion: SEMANTIC_RESULT_PROMPT_VERSION,
      acceptedAt: '2026-11-27T12:00:00.000Z',
    }, storage);

    const ids = ['case-rule-ok', 'case-llm-toggle'].sort();
    const candidateHash = await calculateCandidateHash(ids);
    const snapshot: CandidatePoolSnapshot = {
      id: 'snap-step4',
      source: 'laborinfo',
      filters: { remoteFilters: { provinces: ['广东省'], caseLevels: ['一审'] }, localEligibilityRules: { cities: [] } },
      candidateCount: ids.length,
      candidates: ids.map((caseId) => ({ caseId, city: '深圳', year: 2024, caseLevel: '一审' })),
      createdAt: '2026-11-27T00:00:00.000Z',
      snapshotVersion: 'candidate-pool-v1',
      filterContractVersion: 'laborinfo-filter-v2',
      candidateHash,
      snapshotFingerprint: 'fp-step4',
      status: 'complete',
      expectedPages: 1,
      fetchedPages: 1,
      failedPages: [],
      duplicateCount: 0,
      limitedByMaxPages: false,
      exclusions: { excludedKnownTestCases: 0, excludedOther: 0, excludedUnknown: 0 },
      distribution: { byCity: { 深圳: 2 }, byYear: { 2024: 2 }, byCaseLevel: { 一审: 2 } },
    };

    const recordsMap = new Map([
      ['case-rule-ok', analysisRecord('case-rule-ok', 'supported')],
      ['case-llm-toggle', analysisRecord('case-llm-toggle', 'unclear', {
        parties: [
        { id: 'party-emp', name: '张某', laborRole: 'employee', proceduralRoles: ['plaintiff'] },
        { id: 'party-er', name: '甲公司', laborRole: 'employer', proceduralRoles: ['defendant'] },
      ],
        claims: [{
          id: 'claim-1',
          claimName: '加班工资',
          claimType: 'overtime_pay',
          claimant: 'employee',
          claimantRole: 'employee',
          claimantPartyId: 'party-emp',
          supportStatus: 'unclear',
          sourceText: '原告请求支付加班工资10000元。',
          judgmentItems: [],
        }],
        unresolvedReferences: [{
          referencedClaimIds: ['claim-1'],
          sourceText: '原告请求支付加班工资10000元。',
          resolutionMethod: 'unresolved',
          needsSemanticResolution: true,
          confidence: 0,
        }],
      })],
    ]);

    const runWithSemantic = async (semantic: SemanticAnalysisConfig) => {
      const provenanceHash = await calculateProvenanceHash({
        mode: 'exhaustive',
        snapshotFingerprint: snapshot.snapshotFingerprint,
        candidateHash,
        inputCaseIds: ids,
        engineVersions: { parserVersion: 'parser-v1', rulesetVersion: 'rules-v1' },
        semantic,
      });
      let savedRun: AnalysisRun = {
        id: `run-${semantic.enabled ? semantic.model : 'off'}`,
        analysisContractVersion: 'analysis-provenance-v1',
        mode: 'exhaustive',
        snapshotId: snapshot.id,
        snapshotFingerprint: snapshot.snapshotFingerprint,
        candidateHash,
        inputCaseIds: ids,
        inputCaseCount: ids.length,
        engineVersions: { parserVersion: 'parser-v1', rulesetVersion: 'rules-v1' },
        semantic,
        status: 'pending',
        createdAt: '2026-11-27T00:00:00.000Z',
        provenanceHash,
      };
      const service = new ResearchAnalysisService(
        {
          getAnalysisRun: async (id) => (id === savedRun.id ? structuredClone(savedRun) : undefined),
          listAnalysisRuns: async () => [structuredClone(savedRun)],
          markAnalysisRunRunning: async () => { savedRun = { ...savedRun, status: 'running' }; return structuredClone(savedRun); },
          markAnalysisRunCompleted: async (_id, summary) => { savedRun = { ...savedRun, status: 'completed', resultSummary: summary }; return structuredClone(savedRun); },
          markAnalysisRunFailed: async (_id, err) => { savedRun = { ...savedRun, status: 'failed', errorCode: err.code, errorMessage: err.message }; return structuredClone(savedRun); },
        },
        {
          save: async () => {},
          get: async (id) => (id === snapshot.id ? structuredClone(snapshot) : undefined),
          list: async () => [],
        },
        { save: async () => {}, get: async () => undefined, list: async () => [] },
        {
          loadByInputCaseIds: async (requested) => new Map(
            requested.flatMap((id) => {
              const rec = recordsMap.get(id);
              return rec ? [[id, structuredClone(rec)] as const] : [];
            }),
          ),
        },
      );
      return service.executeResearchAnalysis(savedRun.id, (eligible) => eligible.map((r) => r.caseId));
    };

    // 1. semantic.enabled = false -> only rule-ok enters analytics (LLM result excluded!)
    const ruleOnlyExec = await runWithSemantic({ enabled: false });
    expect(ruleOnlyExec.result?.result).toEqual(['case-rule-ok']);

    // 2. semantic.enabled = true with matching provenance -> both cases admitted & LLM case projected
    const semanticExec = await runWithSemantic({
      enabled: true,
      provider: SEMANTIC_LLM_PROVIDER,
      model: SEMANTIC_LLM_MODEL,
      promptVersion: SEMANTIC_RESULT_PROMPT_VERSION,
    });
    expect(semanticExec.result?.result).toEqual(['case-llm-toggle', 'case-rule-ok']);
    expect(semanticExec.eligibleRecords?.find((r) => r.caseId === 'case-llm-toggle')?.employeeOutcome).toBe('supported');

    // 3. semantic.enabled = true with mismatched model -> persisted LLM entry from another model is NOT admitted
    const mismatchedModelExec = await runWithSemantic({
      enabled: true,
      provider: SEMANTIC_LLM_PROVIDER,
      model: 'different-model',
      promptVersion: SEMANTIC_RESULT_PROMPT_VERSION,
    });
    expect(mismatchedModelExec.result?.result).toEqual(['case-rule-ok']);
  });
});
