import type { CheerioAPI } from 'cheerio';
import type { AuditResult, Finding } from '../shared/audit.ts';
import type { StructuredEntity, StructuredEvidence } from '../shared/structured.ts';

const schemaDocs = 'https://schema.org/docs/gs.html';
type JsonRecord = Record<string, unknown>;

function record(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clean(value: unknown) {
  return typeof value === 'string' ? value.trim().slice(0, 500) : '';
}

function tokens(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).slice(0, 12).map(clean).filter(Boolean);
}

function absoluteId(value: unknown, base: string) {
  const id = clean(value);
  if (!id) return;
  if (id.startsWith('_:')) return id;
  try { return new URL(id, base).href; }
  catch { return undefined; }
}

function schemaFinding(url: string, code: string, title: string, evidence: string, remediation: string, confirmed = false): Finding {
  return {
    url, code, title, evidence, remediation, category: 'Structured data',
    severity: confirmed ? 'Medium' : 'Low',
    kind: confirmed ? 'Confirmed error' : 'Manual review',
    confidence: confirmed ? 'High' : 'Medium',
    explanation: confirmed ? 'The raw structured data failed the checked syntax requirement.' : 'The available structured data evidence warrants a review.',
    impact: 'Search systems may have difficulty understanding the affected entities or markup.',
    reference: schemaDocs,
  };
}

export function inspectStructuredData($: CheerioAPI, url: string) {
  const scripts = $('script[type]').filter((_, node) => $(node).attr('type')?.trim().toLowerCase() === 'application/ld+json');
  const microdata = $('[itemscope][itemtype]');
  const rdfa = $('[typeof]');
  const evidence: StructuredEvidence = {
    jsonLd: { blocks: scripts.length, parsed: 0, invalid: [], unexpected: [] },
    entities: [],
    microdata: microdata.slice(0, 50).map((_, node) => clean($(node).attr('itemtype'))).get(),
    rdfa: rdfa.slice(0, 50).map((_, node) => clean($(node).attr('typeof'))).get(),
    limited: scripts.length > 30 || microdata.length > 50 || rdfa.length > 50,
  };
  const findings: Finding[] = [];
  const declared = new Set<string>();
  const references = new Set<string>();
  let breadcrumbs = 0;
  let visited = 0;

  scripts.slice(0, 30).each((offset, node) => {
    const text = $(node).text().trim();
    if (text.length > 250_000) { evidence.limited = true; return; }
    let data: unknown;
    try { data = JSON.parse(text); }
    catch { evidence.jsonLd.invalid.push(offset + 1); return; }
    if (!record(data) && !Array.isArray(data)) { evidence.jsonLd.unexpected.push(offset + 1); return; }
    evidence.jsonLd.parsed++;
    const queue: { value: unknown; parent?: StructuredEntity }[] = [{ value: data }];
    while (queue.length && visited++ < 2_000) {
      const { value, parent } = queue.pop()!;
      if (Array.isArray(value)) {
        for (const item of value.slice(-200).reverse()) queue.push({ value: item, parent });
        if (value.length > 200) evidence.limited = true;
        continue;
      }
      if (!record(value)) continue;
      const types = tokens(value['@type']);
      const id = absoluteId(value['@id'], url);
      const keys = Object.keys(value);
      const referenceOnly = Boolean(id) && keys.every(key => key === '@id' || key === '@context');
      if (id) {
        if (referenceOnly) {
          references.add(id);
          if (parent && parent.references.length < 12 && !parent.references.includes(id)) parent.references.push(id);
        } else declared.add(id);
      }
      let entity = parent;
      if (types.length || (id && !referenceOnly)) {
        if (evidence.entities.length < 80) {
          entity = { ...(id ? { id } : {}), types, ...(clean(value.name) ? { name: clean(value.name) } : {}), references: [] };
          evidence.entities.push(entity);
        } else {
          entity = undefined;
          evidence.limited = true;
        }
        if (types.some(type => /^(?:https?:\/\/schema\.org\/)?BreadcrumbList$/.test(type)) && !value.itemListElement) breadcrumbs++;
      }
      const children = keys.filter(key => key !== '@context' && (record(value[key]) || Array.isArray(value[key])));
      for (const key of children.slice(0, 100).reverse()) queue.push({ value: value[key], parent: entity });
      if (children.length > 100) evidence.limited = true;
    }
    if (queue.length) evidence.limited = true;
  });
  if (evidence.jsonLd.invalid.length) findings.push(schemaFinding(url, 'schema-invalid-json', 'Malformed JSON-LD',
    `Invalid JSON in script blocks ${evidence.jsonLd.invalid.join(', ')}.`, 'Correct JSON syntax in the indicated script blocks.', true));
  if (evidence.jsonLd.unexpected.length) findings.push(schemaFinding(url, 'schema-jsonld-shape', 'Unexpected JSON-LD root',
    `Script blocks ${evidence.jsonLd.unexpected.join(', ')} contain a scalar value.`, 'Use a JSON-LD node object or array of nodes.', true));
  if (breadcrumbs) findings.push(schemaFinding(url, 'schema-breadcrumb-items', 'BreadcrumbList is missing itemListElement',
    `${breadcrumbs} markup nodes omit itemListElement.`, 'Check the intended breadcrumb markup and supply the ordered list of items.'));
  const local = [...references].filter(id => (id.startsWith(url + '#') || id.startsWith('_:')) && !declared.has(id));
  if (local.length && !evidence.limited) findings.push(schemaFinding(url, 'schema-unresolved-id', 'Local entity references need review',
    local.slice(0, 12).join(' | '), 'Check that same-document references identify entities defined in the page markup.'));
  evidence.referencedIds = [...references].slice(0, 80);
  return { evidence, findings };
}

export function inspectStructuredRelationships(audits: AuditResult[]) {
  const identities = new Map<string, Map<string, Set<string>>>();
  for (const audit of audits) {
    for (const entity of audit.structured?.entities ?? []) {
      if (!entity.id || entity.id.startsWith('_:') || !entity.name) continue;
      const names = identities.get(entity.id) ?? new Map<string, Set<string>>();
      const key = entity.name.toLowerCase().replace(/\s+/g, ' ');
      const sources = names.get(key) ?? new Set<string>();
      sources.add(audit.finalUrl);
      names.set(key, sources);
      identities.set(entity.id, names);
    }
  }
  const byUrl = new Map(audits.map(audit => [audit.finalUrl, audit]));
  const bySource = new Map<string, { ids: string[]; affected: Set<string> }>();
  for (const [id, names] of identities) {
    if (names.size < 2) continue;
    const sources = [...new Set([...names.values()].flatMap(urls => [...urls]))];
    if (sources.length < 2) continue;
    const source = sources[0];
    const group = bySource.get(source) ?? { ids: [], affected: new Set<string>() };
    group.ids.push(id);
    for (const url of sources) group.affected.add(url);
    bySource.set(source, group);
  }
  for (const [source, group] of bySource) {
    byUrl.get(source)?.findings.push({
      ...schemaFinding(source, 'schema-entity-name-conflict', 'Entity identifiers use different names',
        `${group.ids.length} reused IDs with different observed names: ${group.ids.slice(0, 12).join(' | ')}`,
        'Review the names and identifiers together. Intentional language variations can explain differences.'),
      affectedPages: [...group.affected],
      affectedTargets: [...group.affected],
    });
  }

  for (const audit of byUrl.values()) {
    if (!audit.structured?.referencedIds?.length) continue;
    const origin = new URL(audit.finalUrl).origin;
    const unresolved = audit.structured.referencedIds.filter(id => {
      if (id.startsWith('_:')) return false;
      const target = new URL(id);
      if (target.origin !== origin || !target.hash || target.username || target.password) return false;
      target.hash = '';
      if (target.href === audit.finalUrl) return false; // Already checked at document level.
      const evidence = byUrl.get(target.href)?.structured;
      return evidence && !evidence.limited && !evidence.jsonLd.invalid.length
        && !evidence.microdata.length && !evidence.rdfa.length
        && !evidence.entities.some(entity => entity.id === id);
    });
    if (unresolved.length) audit.findings.push({
      ...schemaFinding(audit.finalUrl, 'schema-cross-page-reference', 'Cross-page entity references need review',
        `${unresolved.length} referenced IDs were absent from the observed destination JSON-LD.`,
        'Verify the referenced identifiers and entity declarations across both documents.'),
      affectedTargets: unresolved,
    });
  }

}
