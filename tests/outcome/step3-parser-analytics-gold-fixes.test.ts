import { describe, expect, it } from 'vitest';
import { AmountResolver } from '../../src/services/parser/AmountResolver';
import { LaborInfoParserAdapter } from '../../src/services/parser/LaborInfoParserAdapter';
import { CityResolver } from '../../src/services/parser/CityResolver';
import { LaborCaseDatasetBuilder } from '../../src/services/dataset/LaborCaseDatasetBuilder';
import { DefenseStrategyAnalyzer } from '../../src/services/analytics/DefenseStrategyAnalyzer';
import { LaborDisputeAnalyticsEngine } from '../../src/services/analytics/LaborDisputeAnalyticsEngine';
import {
  buildGoldMetrics,
  freezeGoldClaimIdentity,
  type GoldCaseAnnotation,
  type GoldClaimAnnotation,
  type GoldSetRecord,
} from '../../src/services/gold/GoldAnnotationStorage';
import { runGoldBenchmark } from '../../src/services/gold/GoldBenchmarkRunner';
import { buildClaimIdentity, claimIdentityStatus, findClaimForIdentity } from '../../src/services/gold/ClaimIdentity';
import type { AnalysisCaseRecord, RawDocument } from '../../src/types';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

const makeRawDoc = (overrides: Partial<RawDocument> = {}): RawDocument => ({
  id: 'step3-doc-1',
  source: 'laborinfo',
  title: '张三与深圳甲科技有限公司劳动争议一审民事判决书',
  contentType: 'txt',
  rawText: '',
  contentHash: 'hash-step3-1',
  importedAt: '2026-04-01T00:00:00.000Z',
  sourceMetadata: {},
  ...overrides,
});

const makeRecord = (overrides: Partial<AnalysisCaseRecord> = {}): AnalysisCaseRecord => ({
  caseId: 'case-step3-1',
  rawDocumentId: 'step3-doc-1',
  source: 'laborinfo',
  title: '测试案件',
  caseNumber: '（2024）粤0305民初100号',
  court: '深圳市南山区人民法院',
  date: '2024-08-15',
  year: 2024,
  caseLevel: '一审',
  city: '深圳',
  isPRD: true,
  employeeParty: '张三',
  employerParty: '深圳甲科技有限公司',
  applicantRole: 'employee',
  parties: [
    { id: 'p-emp', name: '张三', laborRole: 'employee', proceduralRoles: ['plaintiff'] },
    { id: 'p-er', name: '深圳甲科技有限公司', laborRole: 'employer', proceduralRoles: ['defendant'] },
  ],
  disputeType: ['加班工资'],
  claims: [],
  unresolvedReferences: [],
  employerDefenses: [],
  evidence: [],
  courtReasoning: '',
  keyLegalPoints: [],
  applicantOutcome: 'unclear',
  employeeOutcome: 'unclear',
  employerOutcome: 'unclear',
  overallResult: 'unclear',
  parserScore: 90,
  reviewStatus: 'approved',
  confidence: 0.9,
  isIncludedInAnalysisSet: true,
  filterReason: 'approved',
  hasReviewerChanges: false,
  ...overrides,
});

describe('Step 3 deterministic parser, analytics, Gold metrics, and ClaimIdentity fixes', () => {
  it('parses 万元 units and ignores negated awarded amounts in AmountResolver', () => {
    expect(AmountResolver.extractFirstAmount('支付2.5万元')).toBe(25000);
    expect(AmountResolver.extractRequestedAmount('原告请求被告支付经济补偿金1.2万元')).toBe(12000);
    expect(AmountResolver.countAmounts('请求2万元，另加5,000元')).toBe(2);

    expect(AmountResolver.extractAwardedAmount('被告无需支付原告工资50000元')).toBeUndefined();
    expect(AmountResolver.extractAwardedAmount('被告无须向原告支付加班费2万元')).toBeUndefined();
    expect(AmountResolver.extractAwardedAmount('驳回原告要求被告支付加班费2万元的诉讼请求')).toBeUndefined();
    expect(AmountResolver.extractAwardedAmount('驳回原告其他请求；被告应支付原告加班费1.5万元')).toBe(15000);
  });

  it('attributes payment beneficiaries to payee instead of payer and preserves courtNm/pbDt/post-2016 case numbers', () => {
    const rawDoc = makeRawDoc({
      publishedAt: '2024-08-15',
      sourceMetadata: {
        courtNm: '广东省深圳市南山区人民法院',
        pbDt: '2024-08-15',
      },
      rawText: [
        '广东省深圳市南山区人民法院',
        '民事判决书',
        '（2024）粤0305民初1234号',
        '原告：张三，男，汉族。',
        '被告：深圳甲科技有限公司。',
        '本院查明：原告张三向本院提交考勤记录；被告深圳甲公司未向本院提交工资表；本院依法调取社保缴纳记录。',
        '判决如下：',
        '一、被告深圳甲科技有限公司于本判决生效之日起十日内向原告张三支付加班工资10,000元；',
        '二、被告深圳甲科技有限公司支付原告张三经济补偿金2万元；',
        '三、被告深圳甲科技有限公司无须支付原告张三二倍工资差额30,000元。',
      ].join('\n'),
    });

    const parsed = LaborInfoParserAdapter.parseDetailed(rawDoc);
    expect(parsed.court).toBe('广东省深圳市南山区人民法院');
    expect(parsed.date).toBe('2024-08-15');
    expect(parsed.caseNumber).toBe('（2024）粤0305民初1234号');

    const disp1 = parsed.judgmentItems?.find((item) => item.id === 'disp_1');
    const disp2 = parsed.judgmentItems?.find((item) => item.id === 'disp_2');
    const disp3 = parsed.judgmentItems?.find((item) => item.id === 'disp_3');

    expect(disp1?.action).toBe('pay');
    expect(disp1?.targetPartyRole).toBe('plaintiff');
    expect(disp1?.awardedAmount).toBe(10000);

    expect(disp2?.action).toBe('pay');
    expect(disp2?.targetPartyRole).toBe('plaintiff');
    expect(disp2?.awardedAmount).toBe(20000);

    expect(disp3?.action).toBe('reject');
    expect(disp3?.targetPartyRole).toBe('plaintiff');
    expect(disp3?.awardedAmount).toBe(0);

    const attendanceEv = parsed.evidence.find((ev) => ev.name.includes('考勤'));
    const socialSecEv = parsed.evidence.find((ev) => ev.name.includes('社保'));
    const wageEv = parsed.evidence.find((ev) => ev.name.includes('工资'));
    expect(attendanceEv?.provider).toBe('employee');
    expect(socialSecEv?.provider).toBe('court');
    expect(wageEv?.provider).toBe('unknown');
  });

  it('resolves city from post-2016 case numbers even after provincial high court and preserves 其他城市', () => {
    const resolvedHighCourt = CityResolver.resolveCity({
      court: '广东省高级人民法院',
      caseNumber: '（2024）粤03民终567号',
    });
    expect(resolvedHighCourt.province).toBe('广东省');
    expect(resolvedHighCourt.city).toBe('深圳');

    const resolvedHangzhou = CityResolver.resolveCity({
      caseNumber: '（2024）浙01民终88号',
    });
    expect(resolvedHangzhou.city).toBe('杭州');

    const unknownCityRecord = LaborCaseDatasetBuilder.buildSingleRecord(
      makeRawDoc({
        id: 'unknown-city-doc',
        title: '未知地区劳动争议案',
        rawText: '原告张三与被告某公司劳动争议。原告请求支付工资5000元。判决如下：被告支付原告工资5000元。',
      }),
      null,
    );
    expect(unknownCityRecord.city).toBe('其他城市');
  });

  it('handles employer-filed claims and excludes procedural_appeal in DefenseStrategyAnalyzer', () => {
    const employerFiledCase = makeRecord({
      caseId: 'case-employer-claim',
      disputeType: ['违法解除赔偿金'],
      applicantRole: 'employer',
      applicantOutcome: 'supported',
      overallResult: 'supported',
      employerOutcome: 'supported',
      employeeOutcome: 'not_supported',
      employerDefenses: [
        { defenseType: '严重违纪解除', matchedText: '原告严重违反规章制度', confidence: 0.9 },
      ],
      claims: [
        {
          id: 'claim-1',
          claimName: '违法解除赔偿金',
          claimType: '违法解除赔偿金',
          claimant: 'employer',
          claimantRole: 'employer',
          supportStatus: 'supported',
          sourceText: '请求确认无需支付违法解除赔偿金',
        },
        {
          id: 'claim-2',
          claimName: '上诉请求',
          claimType: 'procedural_appeal',
          claimant: 'employee',
          claimantRole: 'employee',
          supportStatus: 'not_supported',
          sourceText: '驳回上诉',
        },
      ],
    });

    const analytics = DefenseStrategyAnalyzer.analyze([employerFiledCase]);
    const item = analytics.defenseRanking.find((d) => d.defenseName === '严重违纪解除');
    expect(item).toBeDefined();
    expect(item?.supportedCount).toBe(1);
    expect(item?.notSupportedCount).toBe(0);
    expect(item?.unclearCount).toBe(0);
  });

  it('uses claimantRole and guards empty labels in LaborDisputeAnalyticsEngine', () => {
    const record = makeRecord({
      caseId: 'case-analytics-guard',
      disputeType: ['加班工资', ''],
      applicantRole: 'employee',
      applicantOutcome: 'supported',
      overallResult: 'supported',
      employerOutcome: 'not_supported',
      employeeOutcome: 'supported',
      employerDefenses: [
        { defenseType: '', matchedText: '', confidence: 0.5 },
        { defenseType: '考勤异常抗辩', matchedText: '考勤异常', confidence: 0.9 },
      ],
      evidence: [
        { name: '', matchedText: '', provider: 'employer', confidence: 0.5 },
        { name: '考勤记录', matchedText: '考勤记录', provider: 'employer', confidence: 0.9 },
      ],
      claims: [
        {
          id: 'c1',
          claimName: '',
          claimType: '加班工资',
          claimant: 'employee',
          claimantRole: 'employee',
          supportStatus: 'not_supported',
          sourceText: '',
        },
        {
          id: 'c2',
          claimName: '加班工资',
          claimType: '加班工资',
          claimant: 'other',
          claimantRole: 'employee',
          supportStatus: 'supported',
          sourceText: '请求支付加班工资',
        },
      ],
    });

    const report = LaborDisputeAnalyticsEngine.generateReport([record]);
    const overtime = report.disputeTypes.find((item) => item.disputeType === '加班工资');
    expect(overtime?.employeeOutcome.supported).toBe(1);
    expect(overtime?.employeeOutcome.not_supported).toBe(0);
    expect(report.employerDefenses.map((d) => d.defenseType)).toEqual(['考勤异常抗辩']);
    expect(report.evidenceRanking.map((e) => e.evidenceName)).toEqual(['考勤记录']);
  });

  it('counts unverified wrong_type and spurious claims in buildGoldMetrics extractionAccuracy', () => {
    const record = makeRecord({
      caseId: 'case-gold-1',
      claims: [
        { id: 'c1', claimName: '加班工资', claimType: '加班工资', claimant: 'employee', claimantRole: 'employee', supportStatus: 'supported', sourceText: '加班工资' },
        { id: 'c2', claimName: '工资', claimType: '工资', claimant: 'employee', claimantRole: 'employee', supportStatus: 'unclear', sourceText: '工资' },
        { id: 'c3', claimName: '虚假诉求', claimType: '其他', claimant: 'employee', claimantRole: 'employee', supportStatus: 'unclear', sourceText: '程序性描述' },
      ],
    });

    // Mirrors real UI behavior: freezeGoldClaimIdentity only verifies 'correct' claims,
    // leaving 'wrong_type' and 'spurious' without verified identity hashes.
    const frozenClaims = [
      freezeGoldClaimIdentity(record, { claimId: 'c1', claimExtractionStatus: 'correct', goldOutcome: 'supported' }, 'c1'),
      freezeGoldClaimIdentity(record, { claimId: 'c2', claimExtractionStatus: 'wrong_type' }, 'c2'),
      freezeGoldClaimIdentity(record, { claimId: 'c3', claimExtractionStatus: 'spurious' }, 'c3'),
    ].filter((item): item is GoldClaimAnnotation => Boolean(item));

    const annotation: GoldCaseAnnotation = {
      id: 'ann-1',
      goldSetId: 'gold-set-1',
      caseId: 'case-gold-1',
      updatedAt: '2026-04-01T00:00:00.000Z',
      claimAnnotations: frozenClaims,
    };

    const metrics = buildGoldMetrics([record], [annotation], {});
    expect(metrics.extractionLabeledClaims).toBe(3);
    expect(metrics.extractionAccuracy).toBeCloseTo(1 / 3, 5);
    expect(metrics.wrongTypeRate).toBeCloseTo(1 / 3, 5);
    expect(metrics.spuriousRate).toBeCloseTo(1 / 3, 5);
  });

  it('treats audit-failing LLM candidates as unresolved in GoldBenchmarkRunner', async () => {
    const record = makeRecord({
      caseId: 'case-bench-1',
      claims: [
        { id: 'c1', claimName: '加班工资', claimType: '加班工资', claimant: 'employee', claimantRole: 'employee', supportStatus: 'unclear', sourceText: '支付加班工资10000元' },
      ],
    });
    const goldSet: GoldSetRecord = {
      id: 'gs-1',
      name: 'Audit Gate Benchmark Set',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
      caseIds: ['case-bench-1'],
    };
    const frozenClaim = freezeGoldClaimIdentity(
      record,
      { claimId: 'c1', claimExtractionStatus: 'correct', goldOutcome: 'supported' },
      'c1',
    )!;
    const annotation: GoldCaseAnnotation = {
      id: 'ann-bench-1',
      goldSetId: 'gs-1',
      caseId: 'case-bench-1',
      updatedAt: '2026-04-01T00:00:00.000Z',
      claimAnnotations: [frozenClaim],
    };

    const run = await runGoldBenchmark({
      goldSet,
      records: [record],
      annotations: [annotation],
      settings: { enabled: true, apiKey: 'xai-test' },
      storage: new MemoryStorage(),
      getRawDocument: async () => makeRawDoc({ id: 'step3-doc-1', rawText: '原文' }),
      resolveTask: async () => ({
        result: {
          status: 'resolved',
          resolver: 'llm',
          parties: [],
          claims: [],
          judgmentItems: [],
          claimResolutions: [
            {
              claimId: 'c1',
              judgmentItemIds: ['disp_1'],
              outcome: 'supported',
              confidence: 0.92,
              sourceEvidence: ['不存在于原文的伪造引文'],
            },
          ],
          applicantRole: 'unknown',
          applicantOutcome: 'unclear',
          employeeOutcome: 'unclear',
          employerOutcome: 'unclear',
          confidence: 0.92,
        },
        audit: {
          decision: 'fail',
          reasonCodes: ['ungrounded_source_evidence'],
          admissionConfidenceThreshold: 0.8,
        },
      } as any),
    });

    expect(run.results).toHaveLength(1);
    expect(run.results[0].auditDecision).toBe('fail');
    expect(run.results[0].candidateStatus).toBe('unresolved');
    expect(run.results[0].comparison).toBe('unresolved');
    expect(run.metrics.candidateCoverage).toBe(0);
    expect(run.metrics.potentialHumanInterventionRate).toBe(1);
  });

  it('recovers shifted claim IDs by exact identity hash while preserving genuine identity_mismatch', () => {
    const originalRecord = makeRecord({
      caseId: 'case-id-shift',
      claims: [
        { id: 'claim_1', claimName: '加班工资', claimType: '加班工资', claimant: 'employee', claimantRole: 'employee', supportStatus: 'supported', sourceText: '支付加班工资10000元', requestedAmount: 10000 },
      ],
    });
    const originalHash = buildClaimIdentity(originalRecord, originalRecord.claims[0]).claimIdentityHash;

    // Parser inserts a new claim at claim_1 and shifts original claim to claim_2
    const shiftedRecord = makeRecord({
      caseId: 'case-id-shift',
      claims: [
        { id: 'claim_1', claimName: '经济补偿金', claimType: '经济补偿金', claimant: 'employee', claimantRole: 'employee', supportStatus: 'not_supported', sourceText: '支付经济补偿金5000元', requestedAmount: 5000 },
        { id: 'claim_2', claimName: '加班工资', claimType: '加班工资', claimant: 'employee', claimantRole: 'employee', supportStatus: 'supported', sourceText: '支付加班工资10000元', requestedAmount: 10000 },
      ],
    });
    const recovered = findClaimForIdentity(shiftedRecord, 'claim_1', originalHash);
    expect(recovered?.id).toBe('claim_2');
    expect(claimIdentityStatus(originalHash, recovered ? buildClaimIdentity(shiftedRecord, recovered) : undefined)).toBe('verified');

    // Genuine mutation: no claim matches originalHash -> returns byId so status is identity_mismatch
    const mutatedRecord = makeRecord({
      caseId: 'case-id-shift',
      claims: [
        { id: 'claim_1', claimName: '加班工资', claimType: '加班工资', claimant: 'employer', claimantRole: 'employer', supportStatus: 'supported', sourceText: '支付加班工资10000元', requestedAmount: 10000 },
      ],
    });
    const mismatched = findClaimForIdentity(mutatedRecord, 'claim_1', originalHash);
    expect(mismatched?.id).toBe('claim_1');
    expect(claimIdentityStatus(originalHash, mismatched ? buildClaimIdentity(mutatedRecord, mismatched) : undefined)).toBe('identity_mismatch');
  });
});
