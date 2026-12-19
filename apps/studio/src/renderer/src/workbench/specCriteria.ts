import type {
  AcceptanceCriterion,
  LivingSpec,
  SpecGraphEdge,
  SpecGraphNode,
  SpecTechDecision,
} from '@studio/events';

const DEFAULT_CROSS_APP_NODES: SpecGraphNode[] = [];
const DEFAULT_CROSS_APP_EDGES: SpecGraphEdge[] = [];
const DEFAULT_DECISIONS: SpecTechDecision[] = [];

/** Normalizes optional blueprint collections without synthesizing fake enterprise blocks or decisions. */
export function withBlueprintDefaults(raw: LivingSpec): LivingSpec {
  return {
    ...raw,
    crossAppNodes:
      raw.crossAppNodes && raw.crossAppNodes.length > 0
        ? raw.crossAppNodes
        : DEFAULT_CROSS_APP_NODES,
    crossAppEdges:
      raw.crossAppEdges && raw.crossAppEdges.length > 0
        ? raw.crossAppEdges
        : DEFAULT_CROSS_APP_EDGES,
    techDecisions:
      raw.techDecisions && raw.techDecisions.length > 0
        ? raw.techDecisions
        : DEFAULT_DECISIONS,
    blocks: [...(raw.blocks ?? [])],
  };
}

type CriterionSource = 'requirements' | 'blueprint' | 'manual';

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
  verifiedAtSha?: string;
}

const SPEC_CRITERION_PREFIX = 'spec:';

function isReqFacet(facet: string): boolean {
  return facet === 'brief' || facet === 'copy';
}

export function deriveSpecCriteria(spec: LivingSpec): DerivedSpecCriterion[] {
  const out: DerivedSpecCriterion[] = [];
  const shouldInclude = (locked: boolean, struck: boolean): boolean =>
    !struck && (locked || spec.version > 1);

  if (shouldInclude(spec.thesis.locked, spec.thesis.struck) && spec.thesis.text.trim()) {
    out.push({
      id: `${SPEC_CRITERION_PREFIX}thesis`,
      source: 'requirements',
      category: 'Objective',
      text: spec.thesis.text.trim(),
    });
  }

  for (const decision of spec.techDecisions ?? []) {
    if (!shouldInclude(decision.locked, decision.struck)) continue;
    const chosen = decision.options.find((opt) => opt.id === decision.selectedOptionId);
    out.push({
      id: `${SPEC_CRITERION_PREFIX}decision:${decision.id}`,
      source: 'blueprint',
      category: 'Decision',
      text: chosen ? `${decision.topic}: ${chosen.label}` : `${decision.topic}: ${decision.question}`,
    });
  }

  for (const item of spec.items) {
    if (!shouldInclude(item.locked, item.struck) || !item.text.trim()) continue;
    const source: 'requirements' | 'blueprint' = isReqFacet(item.facet) ? 'requirements' : 'blueprint';
    const category =
      item.label?.trim() ||
      (item.facet === 'copy'
        ? 'Copy'
        : item.facet === 'arch'
          ? 'Architecture'
          : item.facet === 'data'
            ? 'Data'
            : item.facet === 'crossapp'
              ? 'Cross-App'
              : item.facet === 'sec'
                ? 'Security'
                : 'Logic');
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
      const cat =
        block.facet === 'crossapp'
          ? 'Contract'
          : block.facet === 'arch'
            ? 'Module'
            : block.facet === 'copy'
              ? 'Copy'
              : 'Rule';
      for (const row of block.rows) {
        if (!shouldInclude(row.locked, row.struck)) continue;
        const summary = row.cells
          .filter((c) => c.trim().length > 0)
          .slice(0, 3)
          .join(' · ');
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
    const includedFields = ent.fields.filter((f) => shouldInclude(f.locked, f.struck));
    if (includedFields.length === 0) continue;
    const summary = includedFields.map((f) => `${f.name}: ${f.type}`).join(', ');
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
      ...(persisted?.verifiedAtSha ? { verifiedAtSha: persisted.verifiedAtSha } : {}),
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
      ...(entry.verifiedAtSha ? { verifiedAtSha: entry.verifiedAtSha } : {}),
    });
  }

  return items;
}

export function applyVerificationStatusUpdate(
  existingSaved: readonly AcceptanceCriterion[],
  item: MergedVerificationItem,
  nextStatus: AcceptanceCriterion['status'],
  verifiedAtSha?: string,
): AcceptanceCriterion[] {
  const stamp = nextStatus === 'passed' && verifiedAtSha ? { verifiedAtSha } : {};
  const found = existingSaved.some((c) => c.id === item.id);
  if (found) {
    return existingSaved.map((c) => {
      if (c.id !== item.id) return c;
      const { verifiedAtSha: _prevSha, ...rest } = c;
      return { ...rest, status: nextStatus, text: item.text, ...stamp };
    });
  }
  return [
    ...existingSaved,
    {
      id: item.id,
      text: item.text,
      target: item.target,
      status: nextStatus,
      ...stamp,
    },
  ];
}
