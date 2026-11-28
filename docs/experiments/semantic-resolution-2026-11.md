# Semantic Resolution Pilot — November 2026

**Date:** 2026-11-28  
**Status:** Fixed-sample pilot report. Case identifiers and parties are anonymized as Case A–K; no natural-person party names are included.

## 1. Objective and scope

This pilot evaluates an updated LawLens workflow for parsing and resolving claim-to-disposition relationships in public Guangdong labor-dispute judgments. It records both case-level pipeline admission and claim-level Gold Benchmark results. The two units are different: 11 documents are used for the case-level pipeline comparison, while 16 identity-verified substantive claims form the AI outcome benchmark.

This report describes the recorded run and the later targeted remediation separately. Post-benchmark fixes do not retroactively change the benchmark outcomes.

## 2. Run configuration

| Setting | Value |
| --- | --- |
| Provider / model | xAI / grok-4.20-0309-reasoning |
| Semantic contract | semantic-result-contract-v2 |
| Auto-accept threshold | 0.80 |
| Evidence requirement | requireGroundedEvidence = true; verbatim source-text grounding |
| Judgment sample | 11 public Guangdong labor-dispute civil judgments from 2023: 5 first-instance, 6 second-instance |
| Claim benchmark | 16 identity-verified substantive Gold claims |

The document set includes employer-initiated negative declaratory claims, employee-initiated claims, an eight-worker collective labor-relationship claim, work-injury benefits, maintained appeals and amended appellate dispositions. Party names are omitted.

## 3. Case-level pipeline admission

| State | Before targeted fixes | After targeted fixes |
| --- | ---: | ---: |
| Accepted / safe to store | 3/11 | 7/11 (63.6%) |
| Needs human review | 4/11 | 4/11 (36.4%) |
| Blocked / not eligible | 4/11 | 0/11 |
| Technical failure | 0 | 0 |

The before/after comparison uses the same 11-case pilot set. The reduction in blocked cases reflects fixes to parser and admission behavior in this set; it is not an estimate of performance on a broader corpus.

## 4. Claim extraction quality labels

The 11-case set contained 29 extracted records, including four procedural matters. The substantive extraction labels were:

| Label | Count |
| --- | ---: |
| Correct substantive claim | 16 |
| Wrong type | 0 |
| Spurious | 8 |
| Duplicate | 1 |
| Procedural matter, outside substantive outcome scoring | 4 |

Among the 25 classifiable substantive extraction records, the primary precision-style ratio is 16/25 = 64.0%. Two of the eight spurious records were attributed to source-document cross-case contamination. Excluding those two for an explanatory sensitivity view gives 16/23 ≈ 69.6%; this is not the primary score and should not replace the observed result. Six other spurious records involved prior-stage requests not appealed or requests withdrawn during proceedings.

The observed error categories show why extraction quality and outcome classification must be reported separately. Spurious and duplicate items do not represent valid claim outcomes.

## 5. Rules-only and AI outcome benchmark

| Metric | Result | Definition / boundary |
| --- | ---: | --- |
| Rules-only outcome matches on verified Gold claims | 7/16 | One observed error applied an employer's request to confirm that no payment was owed to an employee claim. |
| AI calls succeeded | 16/16 (100%) | Technical execution only; not semantic correctness. |
| Technical failures | 0/16 | No call-level technical failure recorded in this run. |
| Auto-accepted coverage | 9/16 (56.3%) | Definite result passed the 0.80 threshold and grounded-evidence audit. |
| Routed to human review | 7/16 (43.8%) | Includes unresolved/low-confidence results; 5/7 had an AI prefill matching Gold. |
| Auto-accepted agreement | 8/9 (88.9%) | Eight of nine auto-accepted results matched Gold. This is selective precision on the accepted subset. |
| Raw model outcome matches including review-prefilled candidates | 13/16 (81.3%) | Descriptive candidate agreement, not an automatic-admission metric. |
| Non-abstaining subset match | 13/15 (86.7%) | Excludes one abstention; should not be confused with auto-accept precision. |

The single auto-accepted disagreement and another review-stage disagreement arose in the same second-instance case (Case D) and were attributed in the pilot analysis to one upstream issue: an employer negative declaratory statement was bound to the employee claimant, after which the model interpreted the request's textual polarity literally. This is a case-specific error analysis, not a claim that the model alone caused the defect.

## 6. Error analysis and post-benchmark remediation

- **Party/polarity binding:** Case A showed an employer's dismissed request being applied to the employee's claim. Case D showed the negative declaratory polarity issue described above.
- **Source contamination:** Case B contained a judgment whose opening and disposition concerned one labor dispute, while a middle factual/reasoning passage appeared to contain material from another case. This is a source-quality problem, not an LLM classification error.
- **Procedural scope and recall:** In Case J, a wage item was not extracted from a maintained appeal. The extracted claims and case-level outcome were otherwise recorded as correct; this remains a recall gap.
- **Preceding requests:** Some candidates reflected requests from earlier procedural stages that were not appealed, or requests withdrawn during trial. They were labeled spurious rather than treated as outcome errors.

After this benchmark, targeted changes were recorded for generic applicant-action role isolation, employer negative-declaratory polarity consistency, and inheritance of dated first-instance dispositions in maintained appeals. Regression coverage was added in tests/outcome/real-case-phantom-claim-fixes.test.ts. These changes are remediation evidence, not a rerun of the 16-claim benchmark.

## 7. Interpretation

The pilot supports a narrow conclusion: on this fixed sample, the gated workflow auto-accepted 9 of 16 identity-verified claims, with 8 of those 9 matching human Gold; seven claims remained on the human-review path. This is evidence of a selective workflow with explicit abstention, not a general legal-outcome accuracy estimate.

The 11-case pipeline result (7 accepted, 4 review, 0 blocked after fixes) uses documents as its unit and is not interchangeable with the 16-claim benchmark. Extraction precision, model execution success, auto-accept coverage, selective precision, and review-prefill match each answer different questions and must retain their own denominators.

## 8. Engineering verification

The release handoff records 71 test files and 920 tests passing, along with lint, production build, and GitHub Pages build. The release execution should rerun these checks against the exact staged tree before publication.

## 9. Limitations

- The sample is small, regional, and not randomly representative.
- The source corpus itself can contain contamination and procedural-history complications.
- The 16 claims were identity-verified and therefore do not measure identity-gate exclusion performance.
- The 8/9 selective agreement is based on only nine auto-accepted items.
- No recall estimate is available for missed claims.
- The post-benchmark parser fixes have regression tests but were not evaluated in a new, independent 16-claim run in this report.
- The report does not support future-outcome prediction, causal claims, or broad cross-region generalization.
