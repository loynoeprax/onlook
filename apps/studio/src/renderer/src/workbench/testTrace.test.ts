import { describe, expect, it } from 'bun:test';
import type { DiscoveredTestFile, ToolCallView } from '@studio/events';
import { computeCriteriaCoverage, deriveAiVerificationSteps } from './testTrace.js';

function makeCall(overrides: Partial<ToolCallView>): ToolCallView {
  return {
    toolCallId: 'c1',
    name: 'read_file',
    kind: 'read',
    title: 'Read file',
    status: 'completed',
    displayStatus: 'completed',
    startedAt: 1000,
    ...overrides,
  };
}

describe('testTrace helpers', () => {
  it('projects browser verification tools and test shell commands while ignoring unrelated reads', () => {
    const steps = deriveAiVerificationSteps([
      makeCall({ toolCallId: 'r1', name: 'read_file', kind: 'read' }),
      makeCall({
        toolCallId: 'v1',
        name: 'mcp__studio__capture_frame',
        kind: 'other',
        title: 'Capture Desktop Frame',
        images: [{ id: 'img-1', kind: 'image' } as never],
      }),
      makeCall({
        toolCallId: 'v2',
        name: 'mcp__studio__evaluate_in_frame',
        kind: 'other',
        title: 'Check console errors',
        result: '{"errorCount": 0}',
      }),
      makeCall({
        toolCallId: 'v3',
        name: 'bash',
        kind: 'execute',
        title: 'Run tests',
        input: { command: 'node test-calc.mjs' },
      }),
    ]);

    expect(steps.map((s) => s.id)).toEqual(['v1', 'v2', 'v3']);
    expect(steps[0]?.category).toBe('visual');
    expect(steps[1]?.consoleErrorCount).toBe(0);
    expect(steps[2]?.category).toBe('command');
  });

  it('links locked criteria to matching discovered test cases', () => {
    const files: DiscoveredTestFile[] = [
      {
        filePath: 'test-calc.mjs',
        framework: 'node-script',
        runCommand: "node 'test-calc.mjs'",
        cases: [
          {
            id: 'c1',
            title: 'Exact decimal arithmetic and division by zero',
            filePath: 'test-calc.mjs',
            line: 10,
            assertions: 5,
            framework: 'node-script',
          },
        ],
      },
    ];
    const cov = computeCriteriaCoverage(
      [
        { id: 'spec:1', source: 'requirements', category: 'Logic', text: 'Prevent decimal drift', target: 'both', status: 'pending' },
        { id: 'spec:2', source: 'blueprint', category: 'Deploy', text: 'Publish workflow check', target: 'both', status: 'pending' },
      ],
      files,
    );
    expect(cov.coveredCount).toBe(1);
    expect(cov.byCriterionId['spec:1']).toHaveLength(1);
    expect(cov.uncoveredIds).toEqual(['spec:2']);
  });
});
