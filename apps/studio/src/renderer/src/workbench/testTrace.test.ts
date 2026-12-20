import { describe, expect, it } from 'bun:test';
import type { DiscoveredTestFile, ToolCallView } from '@studio/events';
import { computeCriteriaCoverage, deriveAiVerificationSteps, didTestSuiteExecuteAndPass } from './testTrace.js';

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

  it('requires explicit @spec/[id] tags or >=2 meaningful domain token matches (or 1 token >=5 chars)', () => {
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
          {
            id: 'c2',
            title: '@spec spec:tagged renders summary header',
            filePath: 'test-calc.mjs',
            line: 24,
            assertions: 2,
            framework: 'node-script',
          },
        ],
      },
    ];
    const cov = computeCriteriaCoverage(
      [
        { id: 'spec:1', source: 'requirements', category: 'Logic', text: 'Prevent decimal arithmetic drift', target: 'both', status: 'pending' },
        { id: 'spec:weak', source: 'requirements', category: 'Logic', text: 'Prevent decimal overflow', target: 'both', status: 'pending' },
        { id: 'spec:single', source: 'requirements', category: 'Logic', text: 'User page division', target: 'both', status: 'pending' },
        { id: 'spec:tagged', source: 'requirements', category: 'Copy', text: 'Unrelated phrasing matched via explicit tag', target: 'both', status: 'pending' },
        { id: 'spec:2', source: 'blueprint', category: 'Deploy', text: 'Publish workflow check', target: 'both', status: 'pending' },
      ],
      files,
    );
    expect(cov.coveredCount).toBe(3);
    expect(cov.byCriterionId['spec:1']).toHaveLength(1);
    expect(cov.byCriterionId['spec:single']).toHaveLength(1);
    expect(cov.byCriterionId['spec:tagged']).toHaveLength(1);
    expect(cov.uncoveredIds).toEqual(['spec:weak', 'spec:2']);
  });

  it('requires real passing test-runner output before auto-signing criteria', () => {
    expect(didTestSuiteExecuteAndPass('v24.22.1\n')).toBe(false);
    expect(didTestSuiteExecuteAndPass('echo ok')).toBe(false);
    expect(didTestSuiteExecuteAndPass('✓ adds numbers [1ms]\n 1 pass\n 1 fail')).toBe(false);
    expect(didTestSuiteExecuteAndPass('✓ adds numbers [1ms]\n 1 pass\n 0 fail')).toBe(true);
    expect(didTestSuiteExecuteAndPass('ℹ tests 3\nℹ pass 3\nℹ fail 0')).toBe(true);
  });
});
