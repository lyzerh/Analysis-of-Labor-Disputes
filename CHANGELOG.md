# Changelog

All notable changes to LawLens are documented here.

## [v0.7.0] - 2026-11-28

Engineering quality, type-safety, build-splitting, and CI hardening release. No legal-domain or analytics behavior was altered; all 71 test suites (920 tests) continue to pass unchanged in semantics.

### Added

- **TypeScript strict mode:** Enabled `"strict": true` in `tsconfig.json` and added React 19 type definitions (`@types/react`, `@types/react-dom`), resolving all strict-mode type checks across `src/`, `server.ts`, and `tests/` (`0` errors).
- **ESLint flat config and CI gate:** Added `eslint.config.js` (`@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `globals`) and updated `npm run lint` to run both `tsc --noEmit` and `eslint src server.ts`, enforcing `@typescript-eslint/no-explicit-any` and `@typescript-eslint/no-unused-vars` as errors (`0` errors, `30` React Hooks warnings).
- **GitHub Actions PR CI:** Added `.github/workflows/ci.yml` running `npm ci`, `npm run lint`, `npm test`, `npm run build`, and `npm run build:pages` on pushes and pull requests to `main`.
- **Shared browser client and storage utilities:** Added `src/services/semantic/OpenAICompatibleBrowserClient.ts` (shared strictly typed base for the xAI, DeepSeek, and OpenRouter browser clients) and `src/utils/versionedLocalStorage.ts` (shared safe JSON persistence helper for versioned semantic and Gold stores).
- **Formatting and line-ending guardrails:** Added `.gitattributes`, `.prettierrc.json`, and `.prettierignore`, normalized repository source files to LF, and formatted seven previously single-line/minified source files for readable diffs.

### Changed

- **Route-level code splitting and vendor chunking:** Converted the 9 workspace views and `CaseDetailModal` in `src/App.tsx` to `React.lazy` + `Suspense`, and configured `manualChunks` in `vite.config.ts`. Reduced the main client entry JS bundle from `1,422.70 kB` (gzip `396.51 kB`) to `381.02 kB` (gzip `123.84 kB`, `-73.2%`), eliminating Vite `>500 kB` chunk warnings.
- **Deduplicated semantic clients and versioned stores:** Refactored `BrowserXaiSemanticClient.ts`, `BrowserDeepSeekSemanticClient.ts`, and `BrowserOpenRouterSemanticClient.ts` to delegate to `OpenAICompatibleBrowserClient.ts` (net `-248` lines), and migrated five versioned semantic/Gold storage modules to `versionedLocalStorage.ts`.
- **Error-cause and static-analysis hardening:** Removed `// @ts-nocheck` from `src/main.tsx`, fixed React Hook declaration-order and purity issues (`LaborInfoReview.tsx`, `SettingsView.tsx`, `LaborInfoApiTest.tsx`), preserved error `{ cause }` on rethrows, replaced all explicit `any` usages in `src/` and `server.ts` with concrete types, and cleared unused imports/variables.

### Removed

- **Dead unreferenced modules:** Deleted 9 zero-reference legacy files (~4,500 lines): `AnalyticsView.tsx`, `CaseDatabase.tsx`, `Dashboard.tsx`, `DataQuality.tsx`, `LocalAnalysisCenter.tsx`, `Navbar.tsx`, `SyncCenter.tsx`, `MockLegalAIService.ts`, and `SyncService.ts`.
- **Unused dependencies:** Uninstalled unused `motion` and `autoprefixer`; applied non-breaking `npm audit fix` updates (resolving production high/critical advisories in `vite`, `body-parser`, `proxy-addr`, and `source-map-js`).

## [v0.6.0] - 2026-11-28

### Added

- **Accepted semantic persistence:** Added SemanticAcceptedStorage for audit-passed semantic resolutions, with provider, model, prompt version, acceptance time and audit context retained across reloads.
- **Frozen AnalysisRun replay:** Added frozen record snapshots and semantic provenance matching so a saved research run can replay against its original records.
- **Grounded evidence gate:** Enforced sourceEvidence grounding against the original judgment for runtime LLM results carrying provenance; human-reviewed decisions remain governed by their review path.
- **URL safety utility:** Added sanitizeHttpUrl and isAllowedHrssFetchUrl to validate external links and proxy-fetch targets.
- **Pilot benchmark documentation:** Added an anonymized 11-case / 16-claim xAI Gold Benchmark report, with separate case-level admission and claim-level evaluation denominators.
- **Regression coverage:** Added six test suites and 39 tests, bringing this release verification run to 71 test files / 920 passing tests.

### Fixed

- **Neutral disposition context:** Replaced claim-index-associated judgment IDs with neutral disp_1..k items, protected comma-formatted amounts, focused semantic context, and filtered procedural boilerplate.
- **Second-instance parsing:** Anchored disposition extraction on the final ruling and bounded inherited first-instance dispositions to maintained appeals, reducing reasoning-text leakage into judgment items.
- **Claim and party handling:** Added guards for background mentions, appeal scope, employer negative declaratory polarity, claimant-role isolation, and requests that do not establish payment obligations.
- **Parser and analytics edge cases:** Fixed amount and city parsing, candidate-pool date filtering, sampling tie-breaking, defense statistics, and analytics projection/drill-down cases.
- **Gold Benchmark integrity:** Fixed extractionAccuracy aggregation, applied runtime claim identity and passing-audit gates to benchmark eligibility, and restored missing Gold/Benchmark translations.
- **Semantic review flow:** Persisted safe accepted results and fixed human approval promotion and review provenance binding.
- **Server and URL safety:** Removed deprecated Gemini routes, restricted document proxy requests to POST over validated HTTPS with redirect checks and a 5 MB limit, defaulted server binding to 127.0.0.1, sanitized external UI links, and anonymized tracked litigant fixtures.

### Evaluation

- The November pilot recorded 11 judgments and 16 identity-verified claims. All 16 model calls completed; 9/16 results passed automatic admission, 8/9 auto-accepted results matched Gold, and 7/16 were routed to human review.
- Case-level admission on the fixed 11-case sample changed from 3 accepted / 4 blocked / 4 review to 7 accepted / 0 blocked / 4 review after targeted fixes.
- These small-sample results do not establish general accuracy, recall, or cross-region performance. See docs/experiments/semantic-resolution-2026-11.md.

## [v0.5.0-stage5] - 2026-09-20

- Established the bilingual research interface, optional judgment translation, and human-in-the-loop semantic review baseline.
- Recorded verification at 65 test files / 881 tests.
