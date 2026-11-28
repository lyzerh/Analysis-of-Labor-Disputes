import { describe, expect, it } from 'vitest';
import { LaborInfoParserAdapter } from '../../src/services/parser/LaborInfoParserAdapter';
import { LaborCaseDatasetBuilder } from '../../src/services/dataset/LaborCaseDatasetBuilder';
import { buildSemanticTask } from '../../src/services/semantic/LlmRuntimeService';
import { rawDocument } from './fixtures/outcome-fixtures';

describe('Real-world first-instance phantom claim and boilerplate fixes', () => {
  it('does not fabricate procedural_appeal, termination confirmation, or unpaid_remuneration on a first-instance unlawful termination dismissal', () => {
    const text = [
      '广东省广州市白云区人民法院',
      '民事判决书',
      '（2023）粤0111民初2949号',
      '原告：周某，男。',
      '被告：某学院。',
      '原告周某诉称：被告辞退原告属于违法解除，原告请求判令：被告向原告支付违法解除劳动合同的经济赔偿金137955.36元。',
      '经审理查明：被告于2022年3月30日通知与原告解除劳动关系。2021年4月至2022年3月期间，被告每月向原告转账支付工资5748.14元。',
      '本院认为：原告主张被告支付违法解除劳动合同赔偿金无据，本院依法不予支持。',
      '综上所述，判决如下：',
      '驳回周某的诉讼请求。',
      '本案受理费10元，由周某负担。',
      '如不服本判决，可在判决书送达之日起十五日内，向本院递交上诉状，上诉于广州市中级人民法院。',
      '依照《中华人民共和国民事诉讼法》第四十一条第二款规定，符合条件的二审案件，经双方当事人同意，可以由审判员一人独任审理。提起上诉的一方当事人如不同意适用独任制，请于上诉状中明确提出，未提出的，视为同意；被上诉人如不同意适用独任制，请于上诉答辩期间内书面向本院提出，未提出的，视为同意。',
      '判决生效后（当事人提起上诉的，以上诉法院生效判决为准），负有履行义务的当事人必须依法按期履行判决。逾期未履行的，其不得有高消费及非生活和工作必需的消费行为。本项内容在判决生效后即视为执行通知。',
      '审判员王某',
      '二〇二三年五月八日',
      '书记员李某',
    ].join('\n');

    const parsed = LaborInfoParserAdapter.parseDetailed(rawDocument('real-first-instance-dismissal', text));
    const claimTypes = parsed.claims.map((claim) => claim.claimType);

    expect(claimTypes).toEqual(['unlawful_termination_compensation']);
    expect(claimTypes).not.toContain('unpaid_remuneration');
    expect(claimTypes).not.toContain('employment_termination_confirmation');
    expect(claimTypes).not.toContain('procedural_appeal');

    expect(parsed.judgmentItems?.map((item) => item.sourceText)).toEqual(['驳回周某的诉讼请求']);
  });

  it('does not fabricate termination confirmation or procedural_appeal when economic compensation mentions 解除劳动关系 and post-judgment Art. 41 notice', () => {
    const text = [
      '广东省广州市白云区人民法院',
      '民事判决书',
      '（2022）粤0111民初28898号',
      '原告：张某，女。',
      '被告：广州甲贸易有限公司。',
      '原告张某向本院提出诉讼请求：1、判令被告支付解除劳动关系经济补偿金4000元；2、被告承担本案全部诉讼费用。',
      '本院认为：被告应当向原告支付解除劳动合同经济补偿金3722.12元。',
      '综上所述，判决如下：',
      '一、在本判决生效之日起五日内，广州甲贸易有限公司一次性支付张某解除劳动关系经济补偿金3722.12元。',
      '二、驳回张某的其他诉讼请求。',
      '如果未按本判决指定的期间履行给付金钱义务，应当依照《中华人民共和国民事诉讼法》第二百六十条之规定，加倍支付迟延履行期间的债务利息。',
      '如不服本判决，可在判决书送达之日起十五日内上诉。',
      '依照《中华人民共和国民事诉讼法》第四十一条第二款规定，符合条件的二审案件，经双方当事人同意，可以由审判员一人独任审理。被上诉人如不同意适用独任制，请于上诉答辩期间书面向本院提出。',
    ].join('\n');

    const parsed = LaborInfoParserAdapter.parseDetailed(rawDocument('real-first-instance-comp', text));
    expect(parsed.claims.map((claim) => claim.claimType)).toEqual(['economic_compensation']);
    expect(parsed.claims[0].supportStatus).toBe('partially_supported');
    expect(parsed.judgmentItems?.map((item) => item.id)).toEqual(['disp_1', 'disp_2']);
  });

  it('classifies 无须向被告支付 as reject with awardedAmount 0 and suppresses background overtime_pay mention', () => {
    const text = [
      '广东省广州市白云区人民法院',
      '民事判决书',
      '（2023）粤0111民初5001号',
      '原告：广州甲皮具有限公司。',
      '被告：利某，女。',
      '原告广州甲皮具有限公司向本院提出诉讼请求：1.确认原告无需向被告支付经济赔偿金62617.34元；2.确认原告无需向被告支付2022年11月工资1518.75元。',
      '经审理查明：被告的工资结构为基本工资2100元＋岗位津贴775元＋加班工资＋全勤100元。',
      '综上所述，判决如下：',
      '一、原告广州甲皮具有限公司于本判决生效之日起五日内向被告利某支付工资300元。',
      '二、原告广州甲皮具有限公司无须向被告利某支付经济赔偿金62617.34元。',
      '三、原告广州甲皮具有限公司无须向被告利某支付工资1518.75元。',
      '如未按本判决指定的期间履行给付金钱义务，应当加倍支付迟延履行期间的债务利息。',
    ].join('\n');

    const parsed = LaborInfoParserAdapter.parseDetailed(rawDocument('real-no-need-pay-payee', text));
    const claimTypes = parsed.claims.map((claim) => claim.claimType);

    expect(claimTypes).not.toContain('overtime_pay');
    expect(claimTypes).toContain('unlawful_termination_compensation');
    expect(parsed.judgmentItems?.map((item) => item.id)).toEqual(['disp_1', 'disp_2', 'disp_3']);
    expect(parsed.judgmentItems?.[1].action).toBe('reject');
    expect(parsed.judgmentItems?.[1].awardedAmount).toBe(0);
    expect(parsed.judgmentItems?.[2].action).toBe('reject');
    expect(parsed.judgmentItems?.[2].awardedAmount).toBe(0);
  });

  it('suppresses phantom economic_compensation and overtime_pay from arbitration history and defense text, and filters 如当事人未按本判决 boilerplate', () => {
    const text = [
      '广东省广州市天河区人民法院',
      '民事判决书',
      '（2023）粤0106民初6002号',
      '原告：谭某，男。',
      '被告：广州乙地产有限公司。',
      '原告谭某向本院提出诉讼请求：1.被告支付违法解除劳动关系赔偿金168930元；2.被告支付未休年休假工资12000元。',
      '被告辩称：计算未休年休假工资基数时应扣除加班工资。',
      '经审理查明：仲裁委曾裁决支付解除劳动关系经济补偿金84465元，双方均不服遂起诉。',
      '综上所述，判决如下：',
      '一、被告广州乙地产有限公司于本判决生效之日起十日内向原告谭某支付违法解除劳动关系赔偿金160000元。',
      '二、被告广州乙地产有限公司于本判决生效之日起十日内向原告谭某支付未休年休假工资10000元。',
      '三、驳回原告谭某的其他诉讼请求。',
      '如当事人未按本判决指定的期间履行给付金钱义务，应当依照《中华人民共和国民事诉讼法》第二百六十条之规定，加倍支付迟延履行期间的债务利息。',
    ].join('\n');

    const parsed = LaborInfoParserAdapter.parseDetailed(rawDocument('real-no-phantom-arb-defense', text));
    const claimTypes = parsed.claims.map((claim) => claim.claimType);

    expect(claimTypes).toContain('unlawful_termination_compensation');
    expect(claimTypes).toContain('annual_leave_pay');
    expect(claimTypes).not.toContain('economic_compensation');
    expect(claimTypes).not.toContain('overtime_pay');
    expect(parsed.judgmentItems?.map((item) => item.id)).toEqual(['disp_1', 'disp_2', 'disp_3']);
    expect(parsed.judgmentItems?.some((item) => /迟延履行期间的债务利息/.test(item.sourceText))).toBe(false);
  });

  it('recognizes 违法解除劳动关系赔偿金 as unlawful_termination_compensation and excludes delayed-interest boilerplate from semantic task knownJudgmentItems', () => {
    const doc = rawDocument('real-unlawful-relation-comp', [
      '广东省广州市天河区人民法院',
      '民事判决书',
      '（2023）粤0106民初7003号',
      '原告：李某，男。',
      '被告：上海丙科技服务有限公司。',
      '原告李某向本院提出诉讼请求：1.判令被告支付违法解除劳动关系赔偿金差额80000元；2.判令被告支付加班工资20000元。',
      '综上所述，判决如下：',
      '一、被告上海丙科技服务有限公司于本判决生效之日起十日内向原告李某支付违法解除劳动关系赔偿金50000元。',
      '二、驳回原告李某的其他诉讼请求。',
      '如果未按本判决指定的期间履行给付金钱义务，应当依照《中华人民共和国民事诉讼法》第二百六十条之规定，加倍支付迟延履行期间的债务利息。',
    ].join('\n'));

    const record = LaborCaseDatasetBuilder.buildSingleRecord(doc, null);
    const claimTypes = record.claims.map((claim) => claim.claimType);
    expect(claimTypes).toContain('unlawful_termination_compensation');
    expect(claimTypes).not.toContain('economic_compensation');

    const task = buildSemanticTask(record, doc);
    expect(task.knownJudgmentItems?.some((item) => /迟延履行期间的债务利息/.test(item.text))).toBe(false);
    expect(task.knownJudgmentItems?.map((item) => item.id)).toEqual(['disp_1', 'disp_2']);
  });

  it('uses the final second-instance disposition instead of quoted first-instance ruling or reasoning and drops background unlawful termination mention', () => {
    const doc = rawDocument('real-second-instance-maintain', [
      '广东省广州市中级人民法院',
      '民事判决书',
      '（2023）粤01民终23009号',
      '上诉人（原审被告）：广州甲餐饮服务有限公司。',
      '被上诉人（原审原告）：刘某，女。',
      '一审法院审理后判决如下：一、广州甲餐饮服务有限公司于判决发生法律效力之日起七日内向刘某支付一次性伤残就业补助金57712元。',
      '判后，上诉人广州甲餐饮服务有限公司不服一审判决，上诉请求：1.撤销一审判决第一项，改判广州甲餐饮服务有限公司无需向刘某支付一次性伤残就业补助金57712元。',
      '本院认为：《广东省工伤保险条例》确认未享受基本养老保险待遇的职工可获得一次性伤残就业补助金，与违法解除劳动合同赔偿金分属不同法律关系，上诉人的上诉理由不能成立，本院予以驳回。',
      '综上所述，一审判决认定事实清楚，适用法律正确，应予维持。依照《中华人民共和国民事诉讼法》第一百七十七条第一款第一项规定，判决如下：',
      '驳回上诉，维持原判。',
      '二审案件受理费10元，由上诉人广州甲餐饮服务有限公司负担。',
      '本判决为终审判决。',
      '审判长陈某',
    ].join('\n'));

    const record = LaborCaseDatasetBuilder.buildSingleRecord(doc, null);
    const task = buildSemanticTask(record, doc);

    expect(record.claims.map((claim) => claim.claimType)).not.toContain('unlawful_termination_compensation');
    expect(task.knownJudgmentItems?.some((item) => item.text === '驳回上诉，维持原判')).toBe(true);
    expect(task.knownJudgmentItems?.some((item) => /广东省工伤保险条例|本院认为|上诉理由/.test(item.text))).toBe(false);
    // 仅有上诉人公司“无需支付57712元”的消极确认请求时，维持一审支付即驳回公司请求（not_supported），劳动者整体胜诉。
    const subsidyClaim = record.claims.find((claim) => claim.claimType === 'disability_employment_subsidy');
    expect(subsidyClaim?.claimantRole).toBe('employer');
    expect(subsidyClaim?.supportStatus).toBe('not_supported');
    expect(record.employeeOutcome).toBe('supported');
    expect(record.employerOutcome).toBe('not_supported');
  });

  it('resolves collective 确认存在劳动关系 dispositions as supported without falling into unclear review', () => {
    const doc = rawDocument('real-confirm-labor-relation', [
      '广东省广州市增城区人民法院',
      '民事判决书',
      '（2023）粤0118民初10563号',
      '原告：陈某，男。',
      '原告：王某，男。',
      '被告：广州乙五金制品有限公司。',
      '原告陈某、王某向本院提出诉讼请求：请求确认原告与被告自2008年8月19日至2023年4月6日期间存在劳动关系。',
      '本院认为：双方构成事实劳动关系，原告诉求应予支持。',
      '综上所述，判决如下：',
      '一、确认原告陈某与被告广州乙五金制品有限公司在2008年8月19日至2023年4月6日期间存在劳动关系。',
      '二、确认原告王某与被告广州乙五金制品有限公司在2007年3月15日至2023年4月6日期间存在劳动关系。',
    ].join('\n'));

    const parsed = LaborInfoParserAdapter.parseDetailed(doc);
    expect(parsed.judgmentItems?.map((item) => item.action)).toEqual(['support', 'support']);
    expect(parsed.applicantOutcome).toBe('supported');
    expect(parsed.employeeOutcome).toBe('supported');
    expect(parsed.claims[0].supportStatus).toBe('supported');
  });

  it('creates an executable unresolved reference instead of deadlocking in blocked when a claim has a needsReview diagnostic', () => {
    const doc = rawDocument('real-amount-conflict-executable', [
      '广东省广州市花都区人民法院',
      '民事判决书',
      '（2023）粤0114民初10890号',
      '原告：广州丙金属制品有限公司。',
      '被告：李某，男。',
      '被告李某请求法院驳回原告的诉讼请求，并要求原告支付经济补偿金59740.2元。',
      '综上所述，判决如下：',
      '一、原告广州丙金属制品有限公司向被告李某支付经济补偿金40000元，另支付5000元。',
      '二、驳回原告广州丙金属制品有限公司的诉讼请求。',
    ].join('\n'));

    const parsed = LaborInfoParserAdapter.parseDetailed(doc);
    const hasClaimReviewDiagnostic = parsed.outcomeDiagnostics?.some((d) => d.needsReview && d.target === 'claim');
    if (hasClaimReviewDiagnostic) {
      expect(parsed.unresolvedReferences?.some((ref) => ref.referencedClaimIds.length > 0 && ref.needsSemanticResolution)).toBe(true);
    } else {
      expect(parsed.applicantOutcome).not.toBe('unclear');
    }
  });

  it('does not apply generic rejection of employer plaintiff onto an employee defendant arbitration claim', () => {
    const doc = rawDocument('real-employer-dismissed-employee-claim', [
      '广东省潮州市潮安区人民法院',
      '民事判决书',
      '（2023）粤5103民初2718号',
      '原告：潮州市甲陶瓷科技有限公司。',
      '被告：许某，女。',
      '原告潮州市甲陶瓷科技有限公司向本院提出诉讼请求：1.撤销仲裁裁决书，判决原告无需向被告支付解除劳动合同经济补偿金11649.99元。',
      '经审理查明：被告于2020年7月28日入职。',
      '后被告向劳动人事仲裁委员会提起仲裁，请求裁令原告向被告支付解除劳动关系的经济补偿金23299.98元。',
      '仲裁委裁决原告支付被告经济补偿金11649.99元。',
      '综上所述，判决如下：',
      '驳回原告潮州市甲陶瓷科技有限公司的诉讼请求。',
    ].join('\n'));

    const parsed = LaborInfoParserAdapter.parseDetailed(doc);
    const compClaim = parsed.claims.find((claim) => claim.claimType === 'economic_compensation');
    expect(compClaim).toBeDefined();
    expect(compClaim?.claimantRole).toBe('employee');
    expect(compClaim?.supportStatus).toBe('unclear');
    expect(parsed.unresolvedReferences?.some((ref) => ref.referencedClaimIds.includes(compClaim?.id || ''))).toBe(true);
    expect(parsed.employerOutcome).toBe('not_supported');
    expect(parsed.employeeOutcome).toBe('supported');
  });

  it('keeps employer polarity on abbreviated negative-declaratory requests and inherits dated first-instance rulings when appeal is maintained', () => {
    const doc = rawDocument('real-dated-first-instance-neg-polarity', [
      '广东省广州市中级人民法院',
      '民事判决书',
      '（2023）粤01民终19569号',
      '上诉人（原审原告）：广东甲建设集团有限公司。',
      '被上诉人（原审被告）：吴某，男。',
      '甲公司上诉请求：1.撤销一审判决，改判支持甲公司一审全部诉讼请求。',
      '甲公司于2023年2月4日向一审法院起诉请求：1、判令甲公司无需向吴某支付未签订劳动合同双倍工资差额8360元；2、判令甲公司无需向吴某支付解除劳动关系经济补偿金2722.5元。',
      '据此，一审法院于2023年4月24日判决：一、广东甲建设集团有限公司支付吴某未签订劳动合同双倍工资差额8360元；二、广东甲建设集团有限公司支付吴某解除劳动关系经济补偿金2722.5元；三、驳回广东甲建设集团有限公司的全部诉讼请求。',
      '本院认为：一审法院认定事实清楚，适用法律正确，应予维持。依照规定，判决如下：',
      '驳回上诉，维持原判。',
      '审判员郑某',
    ].join('\n'));

    const parsed = LaborInfoParserAdapter.parseDetailed(doc);
    const compClaim = parsed.claims.find((claim) => claim.claimType === 'economic_compensation');
    const doubleWageClaim = parsed.claims.find((claim) => claim.claimType === 'double_wage_difference');

    expect(compClaim?.claimantRole).toBe('employer');
    expect(compClaim?.supportStatus).toBe('not_supported');
    expect(doubleWageClaim?.claimantRole).toBe('employer');
    expect(doubleWageClaim?.supportStatus).toBe('not_supported');
    expect(parsed.employerOutcome).toBe('not_supported');
    expect(parsed.employeeOutcome).toBe('supported');
  });
});
