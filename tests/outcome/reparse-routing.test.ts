import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resources } from '../../src/i18n/locales';

describe('existing RawDocument reparse routing', () => {
  const readBatchSource = () => {
    const source = readFileSync(new URL('../../src/services/data/dataService.ts', import.meta.url), 'utf8');
    const start = source.indexOf('public static async reparseAllCases');
    const end = source.indexOf('public static exportToCsv', start);
    return source.slice(start, end);
  };

  it('routes LaborInfo documents through the current LaborInfo parser', () => {
    const source = readFileSync(new URL('../../src/services/data/dataService.ts', import.meta.url), 'utf8');
    expect(source).toContain("import { LaborInfoParserAdapter } from '../parser/LaborInfoParserAdapter';");
    expect(source).toMatch(/rawDoc\.source === 'laborinfo'\s*\n\s*\? LaborInfoParserAdapter\.parse\(rawDoc\)/);
    expect(source).toContain('const parsedCase = await this.parseStoredDocument(rawDoc);');
    expect(source).toContain('const parsedCase = await this.parseStoredDocument(doc);');
  });

  it('returns per-case progress and failure details without touching raw documents', () => {
    const batchSource = readBatchSource();
    expect(batchSource).toContain('db.rawDocuments.toArray()');
    expect(batchSource).toContain('onProgress?.(index + 1, allRaw.length, doc.id)');
    expect(batchSource).toContain('failures.push');
    expect(batchSource).toContain('succeeded');
    expect(batchSource).toContain('failed: failures.length');
    expect(batchSource).toContain('db.arbitrationCases.put(parsedCase)');
    expect(batchSource).not.toContain('db.rawDocuments.put');
    expect(batchSource).not.toContain('db.rawDocuments.delete');
  });

  it('keeps local reparse isolated from remote fetching and frozen analysis runs', () => {
    const batchSource = readBatchSource();
    expect(batchSource).not.toContain('fetch(');
    expect(batchSource).not.toContain('analysisRuns');
    expect(batchSource).not.toContain('semanticResolver');
  });

  it('exposes one confirmed local reparse entry with offline confirmation and progress copy', () => {
    const reviewSource = readFileSync(new URL('../../src/components/LaborInfoReview.tsx', import.meta.url), 'utf8');
    const managementSource = readFileSync(new URL('../../src/components/DataManagement.tsx', import.meta.url), 'utf8');
    expect(managementSource).toContain("activeTab === 'quality' && <LaborInfoReview onDataChanged={onDataChanged} />");
    for (const key of ['copy006', 'copy015', 'copy016', 'copy092', 'copy093', 'copy095'] as const) {
      expect(reviewSource).toContain(`dataManagement.reviewPanelUi.${key}`);
      expect(resources['zh-CN'].translation.dataManagement.reviewPanelUi[key]).toBeTruthy();
      expect(resources.en.translation.dataManagement.reviewPanelUi[key]).toBeTruthy();
    }
    expect(resources['zh-CN'].translation.dataManagement.reviewPanelUi.copy006).toBe('重新解析本地案例');
    expect(resources['zh-CN'].translation.dataManagement.reviewPanelUi.copy092).toContain('不会重新下载原始文书');
    expect(resources['zh-CN'].translation.dataManagement.reviewPanelUi.copy093).toContain('不会发起网络请求');
    expect(reviewSource).toContain('DataService.reparseAllCases');
  });
});
