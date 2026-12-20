import { describe, expect, it } from 'bun:test';
import type { LivingSpec } from '@studio/events';
import {
  applyRecommendedDecisionLocks,
  countDecisionProgress,
  eligibleRecommendedDecisions,
  executeBlueprintApprove,
} from './blueprintLogic.js';

function makeSpec(decisions: NonNullable<LivingSpec['techDecisions']>): LivingSpec {
  return {
    schemaVersion: 1,
    version: 1,
    taskId: 'task-1',
    title: 'Blueprint Test',
    thesis: { id: 'thesis', facet: 'brief', text: 'Demo', locked: false, struck: false },
    activeFacets: ['arch'],
    items: [],
    flowNodes: [],
    flowEdges: [],
    archNodes: [],
    archEdges: [],
    entities: [],
    entityEdges: [],
    excluded: [],
    techDecisions: decisions,
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
}

describe('blueprintLogic batch recommendation & approve guards', () => {
  it('locks only un-struck, unlocked decisions with one clear recommendation and no user conflict', () => {
    const decisions: NonNullable<LivingSpec['techDecisions']> = [
      {
        id: 'struck-rec',
        facet: 'arch',
        topic: 'Struck decision',
        question: 'Q',
        impact: 'I',
        options: [{ id: 'a', label: 'A', summary: 'S', recommended: true }],
        locked: false,
        struck: true,
      },
      {
        id: 'no-rec',
        facet: 'arch',
        topic: 'No recommendation',
        question: 'Q',
        impact: 'I',
        options: [
          { id: 'x', label: 'X', summary: 'S' },
          { id: 'y', label: 'Y', summary: 'S' },
        ],
        locked: false,
        struck: false,
      },
      {
        id: 'conflict',
        facet: 'arch',
        topic: 'User choice conflicts with rec',
        question: 'Q',
        impact: 'I',
        selectedOptionId: 'user',
        options: [
          { id: 'user', label: 'User', summary: 'S' },
          { id: 'model', label: 'Model', summary: 'S', recommended: true },
        ],
        locked: false,
        struck: false,
      },
      {
        id: 'empty-opts',
        facet: 'arch',
        topic: 'Empty options',
        question: 'Q',
        impact: 'I',
        options: [],
        locked: false,
        struck: false,
      },
      {
        id: 'already-locked',
        facet: 'arch',
        topic: 'Already locked',
        question: 'Q',
        impact: 'I',
        selectedOptionId: 'current',
        options: [{ id: 'current', label: 'Current', summary: 'S', recommended: true }],
        locked: true,
        struck: false,
      },
      {
        id: 'eligible',
        facet: 'arch',
        topic: 'Eligible recommendation',
        question: 'Q',
        impact: 'I',
        options: [
          { id: 'opt-1', label: 'One', summary: 'S', recommended: true },
          { id: 'opt-2', label: 'Two', summary: 'S' },
        ],
        locked: false,
        struck: false,
      },
    ];

    expect(eligibleRecommendedDecisions(decisions).map((d) => d.id)).toEqual(['eligible']);

    const applied = applyRecommendedDecisionLocks(decisions);
    expect(applied.count).toBe(1);
    expect(applied.lockedIds).toEqual(['eligible']);

    const byId = new Map(applied.nextDecisions.map((d) => [d.id, d]));
    expect(byId.get('struck-rec')?.struck).toBe(true);
    expect(byId.get('struck-rec')?.locked).toBe(false);
    expect(byId.get('no-rec')?.locked).toBe(false);
    expect(byId.get('no-rec')?.selectedOptionId).toBeUndefined();
    expect(byId.get('conflict')?.locked).toBe(false);
    expect(byId.get('conflict')?.selectedOptionId).toBe('user');
    expect(byId.get('empty-opts')?.locked).toBe(false);
    expect(byId.get('already-locked')?.selectedOptionId).toBe('current');
    expect(byId.get('eligible')?.locked).toBe(true);
    expect(byId.get('eligible')?.selectedOptionId).toBe('opt-1');

    // Struck items must not prevent active decisions from reaching all-locked.
    expect(
      countDecisionProgress([
        byId.get('struck-rec')!,
        byId.get('already-locked')!,
        byId.get('eligible')!,
      ]),
    ).toEqual({ activeTotal: 2, lockedCount: 2, allActiveLocked: true });
  });

  it('dispatches production only when persist succeeds on the current scope', async () => {
    const spec = makeSpec([
      {
        id: 'd1',
        facet: 'arch',
        topic: 'Runtime',
        question: 'Q',
        impact: 'I',
        selectedOptionId: 'bun',
        options: [{ id: 'bun', label: 'Bun', summary: 'Fast', recommended: true }],
        locked: true,
        struck: false,
      },
    ]);

    let starts = 0;
    let dispatches = 0;
    const failed = await executeBlueprintApprove({
      spec,
      persist: async () => ({ ok: false, reason: 'failed' }),
      isCurrentScope: () => true,
      onStartProduction: () => {
        starts += 1;
      },
      dispatchPrompt: () => {
        dispatches += 1;
      },
    });
    expect(failed.dispatched).toBe(false);
    expect(starts).toBe(0);
    expect(dispatches).toBe(0);

    const stale = await executeBlueprintApprove({
      spec,
      persist: async () => ({ ok: true, saved: spec }),
      isCurrentScope: () => false,
      onStartProduction: () => {
        starts += 1;
      },
      dispatchPrompt: () => {
        dispatches += 1;
      },
    });
    expect(stale.dispatched).toBe(false);
    expect(starts).toBe(0);
    expect(dispatches).toBe(0);

    const ok = await executeBlueprintApprove({
      spec,
      persist: async () => ({ ok: true, saved: spec }),
      isCurrentScope: () => true,
      onStartProduction: () => {
        starts += 1;
      },
      dispatchPrompt: () => {
        dispatches += 1;
      },
    });
    expect(ok.dispatched).toBe(true);
    expect(starts).toBe(1);
    expect(dispatches).toBe(1);
  });
});
