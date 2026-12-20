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
    techDecisions: [
      {
        id: 'td-1',
        facet: 'arch',
        topic: 'State Ownership',
        question: 'Where does cart state live?',
        impact: 'Controls persistence across reloads.',
        options: [{ id: 'local', label: 'Local Store', summary: 'Persist in localStorage' }],
        selectedOptionId: 'local',
        locked: true,
        struck: false,
      },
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
  it('never synthesizes fake enterprise decisions or contract blocks on a blank v1 spec', () => {
    const emptySpec: LivingSpec = {
      schemaVersion: 1,
      taskId: 'task-empty',
      title: 'Hello HTML',
      version: 1,
      thesis: { id: 'thesis', facet: 'brief', text: 'Simple static page', locked: false, struck: false },
      activeFacets: ['brief', 'copy'],
      items: [{ id: 'i1', facet: 'brief', text: 'Draft note', locked: false, struck: false }],
      flowNodes: [],
      flowEdges: [],
      archNodes: [],
      archEdges: [],
      entities: [],
      entityEdges: [],
      excluded: [],
      updatedAt: '2026-12-19T00:00:00.000Z',
    };
    const normalized = withBlueprintDefaults(emptySpec);
    expect(normalized.crossAppNodes).toEqual([]);
    expect(normalized.techDecisions).toEqual([]);
    expect(normalized.blocks).toEqual([]);
    expect(deriveSpecCriteria(normalized)).toEqual([]);
  });

  it('derives locked requirements and blueprint invariants on v1, and unstruck items on version > 1', () => {
    const derived = deriveSpecCriteria(withBlueprintDefaults(baseSpec()));
    const ids = derived.map((d) => d.id);
    expect(ids).toContain('spec:thesis');
    expect(ids).toContain('spec:item:i1');
    expect(ids).not.toContain('spec:item:i2');
    expect(ids).not.toContain('spec:item:i3');
    expect(derived.some((d) => d.source === 'requirements')).toBe(true);
    expect(derived.some((d) => d.source === 'blueprint' && d.category === 'Decision')).toBe(true);
    expect(derived.some((d) => d.source === 'blueprint' && d.category === 'Data Model')).toBe(true);

    const v2Derived = deriveSpecCriteria({ ...baseSpec(), version: 2 });
    const v2Ids = v2Derived.map((d) => d.id);
    expect(v2Ids).toContain('spec:item:i2');
    expect(v2Ids).not.toContain('spec:item:i3');
  });

  it('merges persisted sign-off statuses, stamps verifiedAtSha, and preserves manual acceptance criteria', () => {
    const derived = deriveSpecCriteria(baseSpec());
    const merged = mergeVerificationChecklist(derived, [
      { id: 'spec:thesis', text: 'old', target: 'both', status: 'passed', verifiedAtSha: 'main:1:2:0:a.ts:2:0' },
      { id: 'manual-1', text: 'Check Safari mobile viewport', target: 'mobile', status: 'failed' },
    ]);
    expect(merged.find((m) => m.id === 'spec:thesis')?.status).toBe('passed');
    expect(merged.find((m) => m.id === 'spec:thesis')?.verifiedAtSha).toBe('main:1:2:0:a.ts:2:0');
    expect(merged.find((m) => m.id === 'manual-1')?.source).toBe('manual');

    const stamped = applyVerificationStatusUpdate([], merged[0]!, 'passed', 'main:2:5:1:a.ts:5:1');
    expect(stamped[0]?.verifiedAtSha).toBe('main:2:5:1:a.ts:5:1');

    const failed = applyVerificationStatusUpdate(stamped, merged[0]!, 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.status).toBe('failed');
    expect(failed[0]?.verifiedAtSha).toBeUndefined();
  });

  it('parses /new-repo chat commands and ignores normal prompts', () => {
    expect(parseChatCreateRepoCommand('/new-repo cal-demo2 --private --desc "Calculator v2" --empty')).toEqual({
      name: 'cal-demo2',
      visibility: 'private',
      scaffold: 'empty',
      description: 'Calculator v2',
      openInStudio: true,
    });
    expect(
      parseChatCreateRepoCommand('/new-repo demo', {
        visibility: 'private',
        scaffold: 'empty',
        parentDir: '/test-home/code',
      }),
    ).toEqual({
      name: 'demo',
      visibility: 'private',
      scaffold: 'empty',
      parentDir: '/test-home/code',
      openInStudio: true,
    });
    expect(
      parseChatCreateRepoCommand('/new-repo demo --public --dir /test-home/other', {
        visibility: 'private',
        scaffold: 'empty',
        parentDir: '/test-home/code',
      }),
    ).toEqual({
      name: 'demo',
      visibility: 'public',
      scaffold: 'empty',
      parentDir: '/test-home/other',
      openInStudio: true,
    });
    expect(parseChatCreateRepoCommand('Help me design a settings screen')).toBeNull();
  });
});
