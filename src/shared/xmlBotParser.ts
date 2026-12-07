import type { QuantisContractType } from './types.ts';

export interface ParsedXmlBotSummary {
  valid: boolean;
  fileName: string;
  botName: string;
  symbol: string | null;
  contractType: QuantisContractType | null;
  barrier: string | null;
  stake: number | null;
  duration: number | null;
  durationUnit: 't' | 's' | 'm' | null;
  martingaleDetected: boolean;
  suggestedMartingaleMultiplier: number | null;
  warnings: string[];
  error?: string;
}

const MAX_XML_BYTES = 256 * 1024;

const SUPPORTED_CONTRACTS = new Set<QuantisContractType>([
  'DIGITOVER',
  'DIGITUNDER',
  'DIGITMATCH',
  'DIGITDIFF',
  'DIGITEVEN',
  'DIGITODD',
  'CALL',
  'PUT',
]);

function extractFieldValue(xml: string, fieldName: string): string | null {
  const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(
    `<field\\s+[^>]*name=["']${escaped}["'][^>]*>([^<]*)<\\/field>`,
    'i'
  );
  const match = regex.exec(xml);
  return match && match[1] ? match[1].trim() : null;
}

function extractFirstNumberNear(xml: string, keywordRegex: RegExp): number | null {
  const idx = xml.search(keywordRegex);
  if (idx < 0) return null;
  const slice = xml.slice(idx, idx + 400);
  const numMatch = /<field\s+[^>]*name=["']NUM["'][^>]*>([0-9]+(?:\.[0-9]+)?)<\/field>/i.exec(slice);
  if (!numMatch) return null;
  const parsed = Number(numMatch[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseDerivXmlBot(rawXml: string, fileName = 'strategy.xml'): ParsedXmlBotSummary {
  const cleanName = String(fileName || 'strategy.xml').slice(0, 120);
  if (typeof rawXml !== 'string' || !rawXml.trim()) {
    return {
      valid: false,
      fileName: cleanName,
      botName: cleanName.replace(/\.xml$/i, '') || 'Imported XML Bot',
      symbol: null,
      contractType: null,
      barrier: null,
      stake: null,
      duration: null,
      durationUnit: null,
      martingaleDetected: false,
      suggestedMartingaleMultiplier: null,
      warnings: [],
      error: 'XML file is empty.',
    };
  }

  const byteLen = new TextEncoder().encode(rawXml).length;
  if (byteLen > MAX_XML_BYTES) {
    return {
      valid: false,
      fileName: cleanName,
      botName: cleanName.replace(/\.xml$/i, '') || 'Imported XML Bot',
      symbol: null,
      contractType: null,
      barrier: null,
      stake: null,
      duration: null,
      durationUnit: null,
      martingaleDetected: false,
      suggestedMartingaleMultiplier: null,
      warnings: [],
      error: `XML file exceeds maximum allowed size (${MAX_XML_BYTES / 1024} KB).`,
    };
  }

  // Strict XXE & external entity rejection
  if (/<!\s*(DOCTYPE|ENTITY|NOTATION|ELEMENT|ATTLIST)/i.test(rawXml) || /\b(SYSTEM|PUBLIC)\b/i.test(rawXml)) {
    return {
      valid: false,
      fileName: cleanName,
      botName: cleanName.replace(/\.xml$/i, '') || 'Imported XML Bot',
      symbol: null,
      contractType: null,
      barrier: null,
      stake: null,
      duration: null,
      durationUnit: null,
      martingaleDetected: false,
      suggestedMartingaleMultiplier: null,
      warnings: [],
      error: 'XML security policy violation: DOCTYPE, ENTITY, and external SYSTEM/PUBLIC references are strictly prohibited.',
    };
  }

  if (!/<xml[\s>]/i.test(rawXml) || !/<\/xml>/i.test(rawXml)) {
    return {
      valid: false,
      fileName: cleanName,
      botName: cleanName.replace(/\.xml$/i, '') || 'Imported XML Bot',
      symbol: null,
      contractType: null,
      barrier: null,
      stake: null,
      duration: null,
      durationUnit: null,
      martingaleDetected: false,
      suggestedMartingaleMultiplier: null,
      warnings: [],
      error: 'Invalid Deriv Bot XML: missing root <xml>...</xml> Blockly structure.',
    };
  }

  const warnings: string[] = [];

  const symbol =
    extractFieldValue(rawXml, 'SYMBOL_LIST') ||
    extractFieldValue(rawXml, 'UNDERLYING_LIST') ||
    null;

  const rawType =
    (extractFieldValue(rawXml, 'TYPE_LIST') ||
      extractFieldValue(rawXml, 'TRADETYPE_LIST') ||
      extractFieldValue(rawXml, 'PURCHASE_LIST') ||
      '')?.toUpperCase() || '';

  let contractType: QuantisContractType | null = null;
  if (SUPPORTED_CONTRACTS.has(rawType as QuantisContractType)) {
    contractType = rawType as QuantisContractType;
  } else if (rawType) {
    warnings.push(`Unsupported contract type "${rawType}" mapped as manual selection required.`);
  }

  const barrierRaw =
    extractFieldValue(rawXml, 'PREDICTION') ||
    extractFieldValue(rawXml, 'BARRIER') ||
    null;
  const barrier = barrierRaw && /^[0-9]$/.test(barrierRaw) ? barrierRaw : null;

  const stake = extractFirstNumberNear(rawXml, /name=["']AMOUNT["']|trade_definition_tradeoptions/i);
  const duration = extractFirstNumberNear(rawXml, /name=["']DURATION["']|DURATIONTYPE_LIST/i);
  const rawUnit = (extractFieldValue(rawXml, 'DURATIONTYPE_LIST') || '').toLowerCase();
  const durationUnit: 't' | 's' | 'm' | null =
    rawUnit === 't' || rawUnit === 's' || rawUnit === 'm' ? rawUnit : null;

  const martingaleDetected = /martingale|multiplier|loss_recovery|double/i.test(rawXml);
  if (martingaleDetected) {
    warnings.push(
      'XML references Martingale or loss-scaling variables. Martingale stays OFF until explicitly enabled and capped (<= 5 steps) in Quantis Bot Risk Controls.'
    );
  }

  if (/<block\s+[^>]*type=["'](?:procedures_defnoreturn|controls_for|lists_|text_|math_random)/i.test(rawXml)) {
    warnings.push(
      'Custom procedural/loop Blockly blocks in legacy XML are not executed verbatim; review mapped symbol, contract type, stake, and risk bounds before running.'
    );
  }

  const botName =
    extractFieldValue(rawXml, 'BOT_NAME') ||
    cleanName.replace(/\.xml$/i, '').replace(/[_-]+/g, ' ').slice(0, 80) ||
    'Imported Deriv XML Bot';

  return {
    valid: true,
    fileName: cleanName,
    botName,
    symbol,
    contractType,
    barrier,
    stake: stake && stake > 0 ? stake : null,
    duration: duration && duration > 0 ? Math.round(duration) : null,
    durationUnit,
    martingaleDetected,
    suggestedMartingaleMultiplier: martingaleDetected ? 2.0 : null,
    warnings,
  };
}
