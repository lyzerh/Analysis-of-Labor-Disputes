import type { ClaimSupportStatus } from '../../types';

const AMOUNT_PATTERN = /(?:人民币\s*)?([0-9][0-9,]*(?:\.\d+)?)\s*(万)?\s*元/;
const AMOUNT_GLOBAL_PATTERN = /(?:人民币\s*)?[0-9][0-9,]*(?:\.\d+)?\s*万?\s*元/g;
const REQUESTED_AMOUNT_PATTERN = /(?:请求|主张|要求)[^。；;]*?(?:人民币\s*)?([0-9][0-9,]*(?:\.\d+)?)\s*(万)?\s*元/;
const AWARDED_AMOUNT_GLOBAL_PATTERN = /(?:支付|支持|补缴|补发|判付)[^。；;]*?(?:人民币\s*)?([0-9][0-9,]*(?:\.\d+)?)\s*(万)?\s*元/g;
const AWARDED_NEGATION_PATTERN = /(?:无需|无须|不应|不予|免予|不用|不承担|驳回)/;

const parseMatchedAmount = (rawNumber: string, unit?: string): number | undefined => {
  const numeric = Number(rawNumber.replace(/,/g, ''));
  if (!Number.isFinite(numeric)) return undefined;
  const scaled = unit === '万' ? Math.round(numeric * 10000 * 100) / 100 : numeric;
  return Number.isFinite(scaled) ? scaled : undefined;
};

export class AmountResolver {
  public static countAmounts(text: string | undefined): number {
    if (!text) return 0;
    return (text.match(AMOUNT_GLOBAL_PATTERN) || []).length;
  }

  public static extractFirstAmount(text: string): number | undefined {
    const match = text.match(AMOUNT_PATTERN);
    if (!match) return undefined;
    return parseMatchedAmount(match[1], match[2]);
  }

  public static extractRequestedAmount(text: string): number | undefined {
    const match = text.match(REQUESTED_AMOUNT_PATTERN);
    if (!match) return undefined;
    return parseMatchedAmount(match[1], match[2]);
  }

  public static extractAmountNearAliases(text: string, aliases: string[]): number | undefined {
    const candidates = aliases
      .map((alias) => ({ alias, index: text.indexOf(alias) }))
      .filter((candidate) => candidate.index >= 0)
      .sort((left, right) => left.index - right.index || right.alias.length - left.alias.length);
    for (const { alias, index } of candidates) {
      const nearbyText = text.slice(index, index + alias.length + 48);
      const amount = this.extractFirstAmount(nearbyText);
      if (amount !== undefined) return amount;
    }
    return undefined;
  }

  public static extractAwardedAmount(text: string): number | undefined {
    for (const match of text.matchAll(AWARDED_AMOUNT_GLOBAL_PATTERN)) {
      const matchIndex = match.index ?? 0;
      const clauseStart = Math.max(
        text.lastIndexOf('。', matchIndex),
        text.lastIndexOf('；', matchIndex),
        text.lastIndexOf(';', matchIndex),
      ) + 1;
      const prefix = text.slice(clauseStart, matchIndex);
      if (AWARDED_NEGATION_PATTERN.test(prefix)) continue;
      const amount = parseMatchedAmount(match[1], match[2]);
      if (amount !== undefined) return amount;
    }
    return undefined;
  }

  public static resolveAmountOutcome(
    requestedAmount: number | undefined,
    awardedAmount: number | undefined,
  ): ClaimSupportStatus | undefined {
    if (requestedAmount === undefined || awardedAmount === undefined || !Number.isFinite(requestedAmount) || !Number.isFinite(awardedAmount) || requestedAmount <= 0 || awardedAmount < 0) {
      return undefined;
    }
    if (awardedAmount === 0) return 'not_supported';
    if (awardedAmount < requestedAmount) return 'partially_supported';
    return 'supported';
  }
}
