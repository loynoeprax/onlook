import type { LivingSpec } from '@studio/events';

type TechDecision = NonNullable<LivingSpec['techDecisions']>[number];

export type BlueprintPersistResult =
  | { ok: true; saved: LivingSpec }
  | { ok: false; reason: 'no-workspace' | 'stale' | 'failed' };

/**
 * Only unlocked, un-struck decisions with at least one option, exactly one
 * recommended option, and no conflicting manual selection qualify for batch
 * "Lock All Recommended".
 */
export function eligibleRecommendedDecisions(decisions: readonly TechDecision[]): TechDecision[] {
  return decisions.filter((decision) => {
    if (decision.locked || decision.struck || decision.options.length === 0) return false;
    const recommended = decision.options.filter((option) => option.recommended);
    if (recommended.length !== 1) return false;
    const recId = recommended[0]!.id;
    return !decision.selectedOptionId || decision.selectedOptionId === recId;
  });
}

export function applyRecommendedDecisionLocks(decisions: readonly TechDecision[]): {
  nextDecisions: TechDecision[];
  lockedIds: string[];
  count: number;
} {
  const eligibleMap = new Map<string, string>();
  for (const decision of eligibleRecommendedDecisions(decisions)) {
    const rec = decision.options.find((option) => option.recommended);
    if (rec) eligibleMap.set(decision.id, rec.id);
  }
  if (eligibleMap.size === 0) {
    return { nextDecisions: [...decisions], lockedIds: [], count: 0 };
  }
  const lockedIds: string[] = [];
  const nextDecisions = decisions.map((decision) => {
    const recId = eligibleMap.get(decision.id);
    if (!recId) return decision;
    lockedIds.push(decision.id);
    return {
      ...decision,
      selectedOptionId: recId,
      locked: true,
      struck: false,
    };
  });
  return { nextDecisions, lockedIds, count: lockedIds.length };
}

/**
 * Struck decisions are intentionally dismissed and must neither inflate the
 * denominator nor prevent remaining active decisions from reaching all-locked.
 */
export function countDecisionProgress(decisions: readonly TechDecision[]): {
  activeTotal: number;
  lockedCount: number;
  allActiveLocked: boolean;
} {
  const active = decisions.filter((decision) => !decision.struck);
  const lockedCount = active.filter((decision) => decision.locked).length;
  return {
    activeTotal: active.length,
    lockedCount,
    allActiveLocked: active.length > 0 && lockedCount === active.length,
  };
}

function buildBlueprintApprovalPrompt(spec: LivingSpec): string {
  const decisionLines = (spec.techDecisions ?? [])
    .filter((decision) => !decision.struck)
    .map((decision) => {
      const opt = decision.options.find((option) => option.id === decision.selectedOptionId);
      return `- [${decision.locked ? 'LOCKED' : 'OPEN'}] ${decision.topic}: ${opt ? `${opt.label} (${opt.summary})` : 'Unconfirmed'}`;
    });
  const xappLines = (spec.crossAppEdges ?? []).map(
    (edge) => `- ${edge.source} --[${edge.protocol ?? 'SYNC'} · ${edge.label ?? ''}]--> ${edge.target}`,
  );
  return [
    `Technical Blueprint approved for "${spec.title}" (v1.${spec.version}). Begin AI Production following these locked constraints:`,
    decisionLines.length > 0 ? `Decisions:\n${decisionLines.join('\n')}` : '',
    xappLines.length > 0 ? `Cross-App Flows:\n${xappLines.join('\n')}` : '',
    'Respect module write policies and Diff Guard boundaries. Report progress step by step.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function executeBlueprintApprove(params: {
  spec: LivingSpec;
  persist: (next: LivingSpec) => Promise<BlueprintPersistResult>;
  isCurrentScope: () => boolean;
  onStartProduction: () => void;
  dispatchPrompt: (prompt: string) => void;
}): Promise<{ dispatched: boolean; result: BlueprintPersistResult }> {
  const result = await params.persist(params.spec);
  if (!result.ok || !params.isCurrentScope()) {
    return { dispatched: false, result };
  }
  const prompt = buildBlueprintApprovalPrompt(result.saved);
  params.onStartProduction();
  params.dispatchPrompt(prompt);
  return { dispatched: true, result };
}
