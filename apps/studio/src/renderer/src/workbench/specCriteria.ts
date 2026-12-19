import type {
  AcceptanceCriterion,
  LivingSpec,
  SpecDocBlock,
  SpecGraphNode,
  SpecTechDecision,
} from '@studio/events';

export const DEFAULT_CROSS_APP_NODES: SpecGraphNode[] = [
  { id: 'xa-1', facet: 'crossapp', title: 'Web / Mobile App', subtitle: 'UI shell + client cache', group: 'APP / CLIENT', kind: 'arch', locked: true, struck: false },
  { id: 'xa-2', facet: 'crossapp', title: 'API / BFF Gateway', subtitle: 'auth + idempotency key', group: 'API / BFF', kind: 'arch', locked: false, struck: false },
  { id: 'xa-3', facet: 'crossapp', title: 'Core Domain Service', subtitle: 'transaction + outbox', group: 'CORE DOMAIN', kind: 'arch', locked: true, struck: false },
  { id: 'xa-4', facet: 'crossapp', title: 'Async Worker', subtitle: 'retry + DLQ replay', group: 'ASYNC WORKER', kind: 'arch', locked: false, struck: false },
  { id: 'xa-5', facet: 'crossapp', title: 'External App / Channel', subtitle: 'webhook / downstream sync', group: 'EXTERNAL APP', kind: 'arch', locked: false, struck: false },
];

export const DEFAULT_CROSS_APP_EDGES = [
  { id: 'xe-1', source: 'xa-1', target: 'xa-2', protocol: 'HTTP', label: 'command' },
  { id: 'xe-2', source: 'xa-2', target: 'xa-3', protocol: 'RPC', label: 'apply' },
  { id: 'xe-3', source: 'xa-3', target: 'xa-4', protocol: 'Event', label: 'outbox.emit' },
  { id: 'xe-4', source: 'xa-4', target: 'xa-5', protocol: 'Webhook', label: 'sync' },
];

export const DEFAULT_DECISIONS: SpecTechDecision[] = [
  {
    id: 'td-sync',
    facet: 'crossapp',
    topic: 'Cross-App Propagation',
    question: 'How should changes propagate across linked apps and external systems?',
    impact: 'Controls coupling, partial-failure safety, and retry semantics.',
    options: [
      { id: 'outbox', label: 'Transactional Outbox + Event', summary: 'Commit domain state and event atomically; async worker guarantees retryable delivery.', recommended: true },
      { id: 'sync-http', label: 'Direct Sync HTTP', summary: 'Lower initial latency, but downstream outage breaks or diverges the primary write.' },
    ],
    selectedOptionId: 'outbox',
    locked: true,
    struck: false,
  },
  {
    id: 'td-idemp',
    facet: 'data',
    topic: 'Idempotency & Concurrency',
    question: 'How should duplicate commands or retried webhooks be guarded?',
    impact: 'Prevents double-writes and stale overwrites across parallel requests.',
    options: [
      { id: 'key-version', label: 'Idempotency Key + Version', summary: 'Deduplicate on (tenant, source, event_id) and guard updates with optimistic version.', recommended: true },
      { id: 'ui-lock', label: 'Client Disable Only', summary: 'Only guards rapid clicks; unsafe for network retries or multi-tab edits.' },
    ],
    selectedOptionId: 'key-version',
    locked: false,
    struck: false,
  },
  {
    id: 'td-framework',
    facet: 'arch',
    topic: 'Code Framework & Boundaries',
    question: 'Which module layout should AI follow while producing code?',
    impact: 'Separates UI iteration from pure domain logic and protected entry files.',
    options: [
      { id: 'layered', label: 'Domain-First Layered', summary: 'Pure engine + typed contract layer + thin UI shell + isolated I/O adapters.', recommended: true },
      { id: 'inline', label: 'Single-Module Prototype', summary: 'Fast for throwaway demos; harder to share or evolve across apps.' },
    ],
    selectedOptionId: 'layered',
    locked: true,
    struck: false,
  },
];

export const DEFAULT_CONTRACT_BLOCK: SpecDocBlock = {
  id: 'bp-contract-matrix',
  facet: 'crossapp',
  kind: 'table',
  title: 'Integration Contract Matrix',
  columns: ['Flow', 'Producer -> Consumer', 'Protocol', 'Idempotency & Retry', 'Failure Fallback'],
  rows: [
    { id: 'xtr-1', cells: ['Submit Command', 'App -> API Gateway', 'HTTP POST', 'Idempotency-Key header · 2x backoff', 'Preserve local draft + retry'], locked: true, struck: false },
    { id: 'xtr-2', cells: ['Apply Mutation', 'Gateway -> Core Domain', 'Internal RPC', 'Single DB transaction + version check', 'Return 409 conflict for reload'], locked: true, struck: false },
    { id: 'xtr-3', cells: ['Emit Domain Event', 'Core -> Async Worker', 'Outbox Event', 'At-least-once · FOR UPDATE SKIP LOCKED', 'Quarantine in DLQ after 5 tries'], locked: false, struck: false },
    { id: 'xtr-4', cells: ['Notify External App', 'Worker -> External', 'Webhook', 'HMAC signed · event_id dedup', 'Mark pending-sync + manual replay'], locked: false, struck: false },
  ],
  locked: false,
  struck: false,
};

export const DEFAULT_MODULE_BLOCK: SpecDocBlock = {
  id: 'bp-module-ownership',
  facet: 'arch',
  kind: 'table',
  title: 'Module Ownership & Write Policy',
  columns: ['Module / Path', 'Layer', 'AI Write Policy', 'Primary Contract'],
  rows: [
    { id: 'mtr-1', cells: ['src/ui/ · index.html', 'Presentation', 'Free Rewrite', 'Render pure state & dispatch typed actions'], locked: false, struck: false },
    { id: 'mtr-2', cells: ['src/domain/ · engine', 'Core Domain', 'Targeted Patch', 'Deterministic logic, zero DOM/network imports'], locked: true, struck: false },
    { id: 'mtr-3', cells: ['src/contracts/ · types', 'Shared Schema', 'Guarded (Lock)', 'Versioned payloads across client & server'], locked: true, struck: false },
    { id: 'mtr-4', cells: ['server · migrations/', 'Runtime / DB', 'Diff Guarded', 'No destructive edits or history rewrites'], locked: true, struck: false },
  ],
  locked: false,
  struck: false,
};

/** Augments older spec.json files in memory without mutating clean git workspaces on disk. */
export function withBlueprintDefaults(raw: LivingSpec): LivingSpec {
  const blocks = [...(raw.blocks ?? [])];
  if (!blocks.some((b) => b.facet === 'crossapp' && b.kind === 'table')) {
    blocks.push(DEFAULT_CONTRACT_BLOCK);
  }
  if (!blocks.some((b) => b.facet === 'arch' && b.kind === 'table')) {
    blocks.push(DEFAULT_MODULE_BLOCK);
  }
  return {
    ...raw,
    crossAppNodes: raw.crossAppNodes && raw.crossAppNodes.length > 0 ? raw.crossAppNodes : DEFAULT_CROSS_APP_NODES,
    crossAppEdges: raw.crossAppEdges && raw.crossAppEdges.length > 0 ? raw.crossAppEdges : DEFAULT_CROSS_APP_EDGES,
    techDecisions: raw.techDecisions && raw.techDecisions.length > 0 ? raw.techDecisions : DEFAULT_DECISIONS,
    blocks,
  };
}

export type CriterionSource = 'requirements' | 'blueprint' | 'manual';

export interface DerivedSpecCriterion {
  id: string;
  source: 'requirements' | 'blueprint';
  category: string;
  text: string;
}

export interface MergedVerificationItem {
  id: string;
  source: CriterionSource;
  category: string;
  text: string;
  target: AcceptanceCriterion['target'];
  status: AcceptanceCriterion['status'];
}

export const SPEC_CRITERION_PREFIX = 'spec:';

function isReqFacet(facet: string): boolean {
  return facet === 'brief' || facet === 'copy';
}

export function deriveSpecCriteria(spec: LivingSpec): DerivedSpecCriterion[] {
  const out: DerivedSpecCriterion[] = [];

  if (spec.thesis.locked && !spec.thesis.struck && spec.thesis.text.trim()) {
    out.push({
      id: `${SPEC_CRITERION_PREFIX}thesis`,
      source: 'requirements',
      category: 'Objective',
      text: spec.thesis.text.trim(),
    });
  }

  for (const decision of spec.techDecisions ?? []) {
    if (!decision.locked || decision.struck) continue;
    const chosen = decision.options.find((opt) => opt.id === decision.selectedOptionId);
    out.push({
      id: `${SPEC_CRITERION_PREFIX}decision:${decision.id}`,
      source: 'blueprint',
      category: 'Decision',
      text: chosen ? `${decision.topic}: ${chosen.label}` : `${decision.topic}: ${decision.question}`,
    });
  }

  for (const item of spec.items) {
    if (!item.locked || item.struck || !item.text.trim()) continue;
    const source: 'requirements' | 'blueprint' = isReqFacet(item.facet) ? 'requirements' : 'blueprint';
    const category = item.label?.trim() || (item.facet === 'copy' ? 'Copy' : item.facet === 'arch' ? 'Architecture' : item.facet === 'data' ? 'Data' : item.facet === 'crossapp' ? 'Cross-App' : item.facet === 'sec' ? 'Security' : 'Logic');
    out.push({
      id: `${SPEC_CRITERION_PREFIX}item:${item.id}`,
      source,
      category,
      text: item.text.trim(),
    });
  }

  for (const block of spec.blocks ?? []) {
    const source: 'requirements' | 'blueprint' = isReqFacet(block.facet) ? 'requirements' : 'blueprint';
    if (block.kind === 'table' && block.rows) {
      const cat = block.facet === 'crossapp' ? 'Contract' : block.facet === 'arch' ? 'Module' : block.facet === 'copy' ? 'Copy' : 'Rule';
      for (const row of block.rows) {
        if (!row.locked || row.struck) continue;
        const summary = row.cells.filter((c) => c.trim().length > 0).slice(0, 3).join(' · ');
        if (!summary) continue;
        out.push({
          id: `${SPEC_CRITERION_PREFIX}row:${block.id}:${row.id}`,
          source,
          category: cat,
          text: summary,
        });
      }
    } else if (block.locked && !block.struck && block.body?.trim()) {
      const firstLine = block.body.trim().split('\n')[0]?.trim() ?? '';
      if (!firstLine) continue;
      out.push({
        id: `${SPEC_CRITERION_PREFIX}block:${block.id}`,
        source,
        category: block.title?.trim() || (block.kind === 'callout' ? 'Constraint' : 'Narrative'),
        text: firstLine.length > 180 ? `${firstLine.slice(0, 177)}…` : firstLine,
      });
    }
  }

  for (const ent of spec.entities) {
    const lockedFields = ent.fields.filter((f) => f.locked && !f.struck);
    if (lockedFields.length === 0) continue;
    const summary = lockedFields.map((f) => `${f.name}: ${f.type}`).join(', ');
    out.push({
      id: `${SPEC_CRITERION_PREFIX}entity:${ent.id}`,
      source: 'blueprint',
      category: 'Data Model',
      text: `${ent.name} preserves ${summary}`,
    });
  }

  return out;
}

export function mergeVerificationChecklist(
  derived: readonly DerivedSpecCriterion[],
  saved: readonly AcceptanceCriterion[],
): MergedVerificationItem[] {
  const savedById = new Map<string, AcceptanceCriterion>();
  for (const entry of saved) {
    savedById.set(entry.id, entry);
  }

  const items: MergedVerificationItem[] = derived.map((d) => {
    const persisted = savedById.get(d.id);
    return {
      id: d.id,
      source: d.source,
      category: d.category,
      text: d.text,
      target: persisted?.target ?? 'both',
      status: persisted?.status ?? 'pending',
    };
  });

  for (const entry of saved) {
    if (entry.id.startsWith(SPEC_CRITERION_PREFIX)) continue;
    items.push({
      id: entry.id,
      source: 'manual',
      category: 'Manual',
      text: entry.text,
      target: entry.target,
      status: entry.status,
    });
  }

  return items;
}

export function applyVerificationStatusUpdate(
  existingSaved: readonly AcceptanceCriterion[],
  item: MergedVerificationItem,
  nextStatus: AcceptanceCriterion['status'],
): AcceptanceCriterion[] {
  const found = existingSaved.some((c) => c.id === item.id);
  if (found) {
    return existingSaved.map((c) => (c.id === item.id ? { ...c, status: nextStatus, text: item.text } : c));
  }
  return [
    ...existingSaved,
    {
      id: item.id,
      text: item.text,
      target: item.target,
      status: nextStatus,
    },
  ];
}
