import { describe, expect, it } from 'bun:test';
import type { LivingSpec } from '@studio/events';
import { parseChatCreateRepoCommand } from './chatRepoCommand.js';
import {
  applyVerificationStatusUpdate,
  deriveSpecCriteria,
  mergeVerificationChecklist,
  withBlueprintDefaults,
} from './specCriteria.js';

function baseSpec(): LivingSpec {
  return {
    schemaVersion: 1,
    taskId: 'task-1',
    title: 'Checkout Flow',
    version: 1,
    thesis: {
      id: 'thesis',
      facet: 'brief',
      text: 'Ensure idempotent checkout submission across web and ERP.',
      locked: true,
      struck: false,
    },
    activeFacets: ['brief', 'copy', 'arch', 'data'],
    items: [
      { id: 'i1', facet: 'brief', label: 'Scope', text: 'Preserve cart state on transient error.', locked: true, struck: false },
      { id: 'i2', facet: 'brief', label: 'Draft', text: 'Optional animation polish.', locked: false, struck: false },
      { id: 'i3', facet: 'copy', label: 'Excluded', text: 'Legacy banner copy.', locked: true, struck: true },
    ],
    flowNodes: [],
    flowEdges: [],
    archNodes: [],
    archEdges: [],
    entities: [
      {
        id: 'e1',
        name: 'Order',
        scope: 'db',
        fields: [
          { id: 'f1', name: 'id', type: 'string', pk: true, locked: true, struck: false },
          { id: 'f2', name: 'note', type: 'string', locked: false, struck: false },
        ],
      },
    ],
    entityEdges: [],
    excluded: [],
    updatedAt: '2026-12-19T00:00:00.000Z',
  };
}

describe('specCriteria & chatRepoCommand', () => {
  it('derives locked requirements and blueprint invariants while skipping unlocked/struck items', () => {
    const derived = deriveSpecCriteria(withBlueprintDefaults(baseSpec()));
    const ids = derived.map((d) => d.id);
    expect(ids).toContain('spec:thesis');
    expect(ids).toContain('spec:item:i1');
    expect(ids).not.toContain('spec:item:i2');
    expect(ids).not.toContain('spec:item:i3');
    expect(derived.some((d) => d.source === 'requirements')).toBe(true);
    expect(derived.some((d) => d.source === 'blueprint' && d.category === 'Decision')).toBe(true);
    expect(derived.some((d) => d.source === 'blueprint' && d.category === 'Data Model')).toBe(true);
  });

  it('merges persisted sign-off statuses and preserves manual acceptance criteria', () => {
    const derived = deriveSpecCriteria(baseSpec());
    const merged = mergeVerificationChecklist(derived, [
      { id: 'spec:thesis', text: 'old', target: 'both', status: 'passed' },
      { id: 'manual-1', text: 'Check Safari mobile viewport', target: 'mobile', status: 'failed' },
    ]);
    expect(merged.find((m) => m.id === 'spec:thesis')?.status).toBe('passed');
    expect(merged.find((m) => m.id === 'manual-1')?.source).toBe('manual');

    const updated = applyVerificationStatusUpdate([], merged[0]!, 'failed');
    expect(updated).toHaveLength(1);
    expect(updated[0]?.status).toBe('failed');
  });

  it('parses /new-repo chat commands and ignores normal prompts', () => {
    expect(parseChatCreateRepoCommand('/new-repo cal-demo2 --private --desc "Calculator v2" --empty')).toEqual({
      name: 'cal-demo2',
      visibility: 'private',
      scaffold: 'empty',
      description: 'Calculator v2',
      openInStudio: true,
    });
    expect(parseChatCreateRepoCommand('Help me design a settings screen')).toBeNull();
  });
});
