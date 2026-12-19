import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { LivingSpec, SpecFacetId, SpecLoadRequest } from '@studio/events';

const facetSchema = z.enum(['brief', 'copy', 'arch', 'data', 'sec']);

const specItemSchema = z.object({
  id: z.string().min(1),
  facet: facetSchema,
  label: z.string().optional(),
  text: z.string(),
  locked: z.boolean(),
  struck: z.boolean(),
  mark: z.string().optional(),
  pin: z.number().int().positive().optional(),
  revised: z.boolean().optional(),
  oldText: z.string().optional(),
  answer: z.string().optional(),
  aiAnswer: z.string().optional(),
});

const specGraphNodeSchema = z.object({
  id: z.string().min(1),
  facet: facetSchema,
  title: z.string(),
  subtitle: z.string().optional(),
  group: z.string().optional(),
  kind: z.enum(['flow', 'arch']).optional(),
  locked: z.boolean(),
  struck: z.boolean(),
  mark: z.string().optional(),
  pin: z.number().int().positive().optional(),
  revised: z.boolean().optional(),
  aiAnswer: z.string().optional(),
});

const specGraphEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().optional(),
  targetHandle: z.string().optional(),
  label: z.string().optional(),
});

const specEntityFieldSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.string(),
  pk: z.boolean().optional(),
  fk: z.boolean().optional(),
  locked: z.boolean(),
  struck: z.boolean(),
  mark: z.string().optional(),
  pin: z.number().int().positive().optional(),
  revised: z.boolean().optional(),
  oldType: z.string().optional(),
  aiAnswer: z.string().optional(),
});

const specEntitySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scope: z.string(),
  fields: z.array(specEntityFieldSchema),
});

const livingSpecSchema = z.object({
  schemaVersion: z.literal(1),
  taskId: z.string().min(1),
  title: z.string().min(1),
  version: z.number().int().positive(),
  thesis: specItemSchema,
  activeFacets: z.array(facetSchema),
  items: z.array(specItemSchema),
  flowNodes: z.array(specGraphNodeSchema),
  flowEdges: z.array(specGraphEdgeSchema),
  archNodes: z.array(specGraphNodeSchema),
  archEdges: z.array(specGraphEdgeSchema),
  entities: z.array(specEntitySchema),
  entityEdges: z.array(specGraphEdgeSchema),
  excluded: z.array(z.string()),
  updatedAt: z.string(),
});

function sanitizeTaskId(taskId: string): string {
  const cleaned = taskId.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'main-task';
}

function specDirFor(workspacePath: string, taskId: string): string {
  return join(workspacePath, '.onlook', 'specs', sanitizeTaskId(taskId));
}

function writeAtomic(filePath: string, content: string): void {
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

function formatItemLine(item: { label?: string; text: string; locked: boolean; struck: boolean; mark?: string; pin?: number }): string {
  const prefix = item.locked ? '[LOCKED] ' : item.struck ? '[EXCLUDED] ' : '';
  const tag = item.label ? `**${item.label}**: ` : '';
  const note = item.mark ? ` *(Mark #${item.pin ?? 0}: ${item.mark})*` : '';
  return `- ${prefix}${tag}${item.text}${note}`;
}

function exportMarkdownSlices(dir: string, spec: LivingSpec): void {
  const facets = new Set<SpecFacetId>(spec.activeFacets);

  // brief.md
  if (facets.has('brief')) {
    const flowLines = spec.flowEdges.map((e) => {
      const lbl = e.label ? `|"${e.label}"|` : '';
      return `  ${e.source} -->${lbl} ${e.target}`;
    });
    const nodeDefs = spec.flowNodes.map((n) => {
      const safeTitle = n.title.replace(/"/g, "'");
      const sub = n.subtitle ? `<br/>${n.subtitle.replace(/"/g, "'")}` : '';
      return `  ${n.id}["${safeTitle}${sub}"]`;
    });
    const md = [
      `# ${spec.title} — Brief (v1.${spec.version})`,
      '',
      `> ${spec.thesis.locked ? '[LOCKED] ' : ''}${spec.thesis.text}`,
      '',
      '## Flow',
      '```mermaid',
      'flowchart LR',
      ...nodeDefs,
      ...flowLines,
      '```',
      '',
      '## Logic',
      ...spec.items.filter((i) => i.facet === 'brief').map(formatItemLine),
      '',
      ...(spec.excluded.length > 0 ? ['## Excluded / Non-Goals', ...spec.excluded.map((e) => `- ~~${e}~~`), ''] : []),
    ].join('\n');
    writeAtomic(join(dir, 'brief.md'), md);
  }

  // copy.md
  if (facets.has('copy')) {
    const md = [
      `# ${spec.title} — Copy & Terms (v1.${spec.version})`,
      '',
      ...spec.items.filter((i) => i.facet === 'copy').map(formatItemLine),
      '',
    ].join('\n');
    writeAtomic(join(dir, 'copy.md'), md);
  }

  // arch.md
  if (facets.has('arch')) {
    const nodeDefs = spec.archNodes.map((n) => {
      const safeTitle = n.title.replace(/"/g, "'");
      const sub = n.subtitle ? `<br/>${n.subtitle.replace(/"/g, "'")}` : '';
      return `  ${n.id}["${safeTitle}${sub}"]`;
    });
    const edges = spec.archEdges.map((e) => {
      const lbl = e.label ? `|"${e.label}"|` : '';
      return `  ${e.source} -->${lbl} ${e.target}`;
    });
    const md = [
      `# ${spec.title} — Architecture (v1.${spec.version})`,
      '',
      '```mermaid',
      'flowchart LR',
      ...nodeDefs,
      ...edges,
      '```',
      '',
      '## Boundaries & Decisions',
      ...spec.items.filter((i) => i.facet === 'arch').map(formatItemLine),
      '',
    ].join('\n');
    writeAtomic(join(dir, 'arch.md'), md);
  }

  // data.md
  if (facets.has('data')) {
    const erLines: string[] = [];
    for (const ent of spec.entities) {
      erLines.push(`  ${ent.name} {`);
      for (const f of ent.fields) {
        const cleanType = f.type.replace(/[^a-zA-Z0-9_]/g, '_') || 'string';
        const keyFlag = f.pk ? ' PK' : f.fk ? ' FK' : '';
        erLines.push(`    ${cleanType} ${f.name}${keyFlag}`);
      }
      erLines.push('  }');
    }
    for (const edge of spec.entityEdges) {
      const src = spec.entities.find((e) => e.id === edge.source)?.name ?? edge.source;
      const dst = spec.entities.find((e) => e.id === edge.target)?.name ?? edge.target;
      erLines.push(`  ${src} ||--o{ ${dst} : "${edge.label ?? 'relates'}"`);
    }
    const md = [
      `# ${spec.title} — Data Model (v1.${spec.version})`,
      '',
      '```mermaid',
      'erDiagram',
      ...erLines,
      '```',
      '',
      '## Invariants & Rules',
      ...spec.items.filter((i) => i.facet === 'data').map(formatItemLine),
      '',
    ].join('\n');
    writeAtomic(join(dir, 'data.md'), md);
  }

  // sec.md
  if (facets.has('sec')) {
    const md = [
      `# ${spec.title} — Security & Guardrails (v1.${spec.version})`,
      '',
      ...spec.items.filter((i) => i.facet === 'sec').map(formatItemLine),
      '',
    ].join('\n');
    writeAtomic(join(dir, 'sec.md'), md);
  }
}

function detectPrimaryEntry(workspacePath: string): { clientFile: string; serverFile: string } {
  try {
    const entries = readdirSync(workspacePath);
    const clientFile = entries.includes('index.html')
      ? 'index.html'
      : entries.includes('src')
        ? 'src/'
        : 'app';
    const serverFile = entries.includes('server.mjs')
      ? 'server.mjs'
      : entries.includes('server.ts')
        ? 'server.ts'
        : entries.includes('package.json')
          ? 'package.json'
          : 'local runtime';
    return { clientFile, serverFile };
  } catch {
    return { clientFile: 'index.html', serverFile: 'server.mjs' };
  }
}

function buildStarterSpec(req: SpecLoadRequest): LivingSpec {
  const { clientFile, serverFile } = detectPrimaryEntry(req.workspacePath);
  const title = req.taskTitle?.trim() || 'Main Task';
  const thesisText =
    req.summaryHint?.trim() ||
    `Align product logic, copy, architecture boundaries, and data invariants for "${title}" before moving to the Design canvas.`;

  return {
    schemaVersion: 1,
    taskId: req.taskId,
    title,
    version: 1,
    thesis: {
      id: 'thesis',
      facet: 'brief',
      text: thesisText,
      locked: true,
      struck: false,
      aiAnswer: `Derived from task objective and workspace scan (${clientFile}, ${serverFile}).`,
    },
    activeFacets: ['brief', 'copy', 'arch', 'data'],
    items: [
      {
        id: 'bl-1',
        facet: 'brief',
        text: 'Execute primary user action immediately with clear inline feedback and no blocking modal dialog.',
        locked: false,
        struck: false,
        aiAnswer: 'Reversible client-side interactions stay faster without extra confirmation modals.',
      },
      {
        id: 'bl-2',
        facet: 'brief',
        text: 'Preserve existing session uptime, connection heartbeat, and unrelated view state.',
        locked: true,
        struck: false,
        aiAnswer: `Protected scope verified against ${clientFile}.`,
      },
      {
        id: 'bl-3',
        facet: 'brief',
        text: 'Record previous state value and UTC timestamp in the event stream before applying mutations.',
        locked: false,
        struck: false,
        aiAnswer: 'Keeps lightweight auditability without introducing backend database migrations.',
      },
      {
        id: 'cp-1',
        facet: 'copy',
        label: 'Action',
        text: title.length <= 24 ? title : 'Run Action',
        locked: false,
        struck: false,
        aiAnswer: 'Concise verb-noun wording aligned with enterprise UI standards.',
      },
      {
        id: 'cp-2',
        facet: 'copy',
        label: 'Confirmed',
        text: 'State updated — awaiting next event',
        locked: false,
        struck: false,
        aiAnswer: 'Avoids casual phrasing and maps cleanly to inline status text.',
      },
      {
        id: 'cp-3',
        facet: 'copy',
        label: 'Fallback',
        text: 'Action unavailable while session is reconnecting',
        locked: false,
        struck: false,
        aiAnswer: 'Explicit empty/offline messaging prevents silent failures.',
      },
      {
        id: 'al-1',
        facet: 'arch',
        label: 'Ownership',
        text: `Keep UI state inside ${clientFile} view module; avoid introducing new runtime dependencies.`,
        locked: false,
        struck: false,
        aiAnswer: 'Minimal blast radius keeps dev reloads instant.',
      },
      {
        id: 'al-2',
        facet: 'arch',
        label: 'Boundary',
        text: `Do not add mutating routes to ${serverFile} unless multi-tab persistence is approved.`,
        locked: true,
        struck: false,
        aiAnswer: 'Starter runtime serves static assets and reload events only.',
      },
      {
        id: 'al-3',
        facet: 'arch',
        label: 'Guard',
        text: 'Apply idempotent interaction lock so rapid repeated clicks emit only one telemetry event.',
        locked: false,
        struck: false,
        aiAnswer: 'Prevents duplicate audit records during click bursts.',
      },
      {
        id: 'dl-1',
        facet: 'data',
        label: 'Invariant',
        text: 'Audit counters increment monotonically and are never cleared when display metrics reset.',
        locked: true,
        struck: false,
        aiAnswer: 'Preserves consistent telemetry history across resets.',
      },
      {
        id: 'dl-2',
        facet: 'data',
        label: 'Retention',
        text: 'Bound in-memory TelemetryEvent buffer to the latest 100 entries.',
        locked: false,
        struck: false,
        aiAnswer: 'Caps memory overhead for long-running preview sessions.',
      },
    ],
    flowNodes: [
      { id: 'bf-1', facet: 'brief', title: 'User Trigger', subtitle: 'click action', kind: 'flow', locked: false, struck: false, aiAnswer: 'Entry point mapped from user intent.' },
      { id: 'bf-2', facet: 'brief', title: 'Validate Policy', subtitle: 'client-only', kind: 'flow', locked: false, struck: false, aiAnswer: 'Default sandbox policy executes locally.' },
      { id: 'bf-3', facet: 'brief', title: 'Apply Mutation', subtitle: 'state update', kind: 'flow', locked: true, struck: false, aiAnswer: 'Core state transition locked as invariant.' },
      { id: 'bf-4', facet: 'brief', title: 'Log & Feedback', subtitle: 'inline copy', kind: 'flow', locked: false, struck: false, aiAnswer: 'Emits typed event and updates status caption.' },
    ],
    flowEdges: [
      { id: 'fe-1', source: 'bf-1', target: 'bf-2', label: 'trigger' },
      { id: 'fe-2', source: 'bf-2', target: 'bf-3', label: 'valid' },
      { id: 'fe-3', source: 'bf-3', target: 'bf-4', label: 'done' },
    ],
    archNodes: [
      { id: 'ar-1', facet: 'arch', title: 'Client View Store', subtitle: clientFile, group: 'Browser', kind: 'arch', locked: false, struck: false, aiAnswer: 'Holds display state and ring buffer in browser runtime.' },
      { id: 'ar-2', facet: 'arch', title: 'Local Runtime', subtitle: serverFile, group: 'Host', kind: 'arch', locked: true, struck: false, aiAnswer: 'Read-only static host with WebSocket live reload.' },
      { id: 'ar-3', facet: 'arch', title: 'Diff Guard Sandbox', subtitle: 'src/__studio_preview__/', group: 'Isolation', kind: 'arch', locked: true, struck: false, aiAnswer: 'Prevents destructive overwrites on root repository.' },
    ],
    archEdges: [
      { id: 'ae-1', source: 'ar-1', target: 'ar-2', label: 'assets' },
      { id: 'ae-2', source: 'ar-2', target: 'ar-3', label: 'watch' },
    ],
    entities: [
      {
        id: 'ent-session',
        name: 'SessionState',
        scope: 'in-memory',
        fields: [
          { id: 'df-1', name: 'id', type: 'string', pk: true, locked: true, struck: false, aiAnswer: 'Primary session identifier.' },
          { id: 'df-2', name: 'heartbeats', type: 'int >= 0', locked: true, struck: false, aiAnswer: 'Non-negative display counter.' },
          { id: 'df-3', name: 'resets_count', type: 'int >= 0', locked: false, struck: false, aiAnswer: 'Monotonic reset counter.' },
          { id: 'df-4', name: 'last_reset_at', type: 'ISO-8601?', locked: false, struck: false, aiAnswer: 'UTC timestamp for deterministic logs.' },
        ],
      },
      {
        id: 'ent-event',
        name: 'TelemetryEvent',
        scope: 'ring buffer',
        fields: [
          { id: 'df-5', name: 'event_id', type: 'string', pk: true, locked: true, struck: false, aiAnswer: 'Unique event record key.' },
          { id: 'df-6', name: 'session_id', type: 'string', fk: true, locked: true, struck: false, aiAnswer: 'Foreign key to SessionState.id.' },
          { id: 'df-7', name: 'event_type', type: "'ping'|'reset'", locked: false, struck: false, aiAnswer: 'Discriminated event union.' },
          { id: 'df-8', name: 'prev_value', type: 'int', locked: false, struck: false, aiAnswer: 'Snapshot captured before mutation.' },
        ],
      },
    ],
    entityEdges: [
      {
        id: 'ee-1',
        source: 'ent-session',
        target: 'ent-event',
        sourceHandle: 'df-1-source',
        targetHandle: 'df-6-target',
        label: '1 : N',
      },
    ],
    excluded: [],
    updatedAt: new Date().toISOString(),
  };
}

export function getLivingSpec(req: SpecLoadRequest): LivingSpec {
  const dir = specDirFor(req.workspacePath, req.taskId);
  const specFile = join(dir, 'spec.json');
  if (existsSync(specFile)) {
    try {
      const raw = JSON.parse(readFileSync(specFile, 'utf8'));
      const parsed = livingSpecSchema.safeParse(raw);
      if (parsed.success) {
        return parsed.data as LivingSpec;
      }
    } catch {
      // Fall through to re-seed cleanly if corrupt.
    }
  }
  const seeded = buildStarterSpec(req);
  return saveLivingSpec(req.workspacePath, seeded);
}

export function saveLivingSpec(workspacePath: string, spec: LivingSpec): LivingSpec {
  const parsed = livingSpecSchema.parse(spec) as LivingSpec;
  const next: LivingSpec = { ...parsed, updatedAt: new Date().toISOString() };
  const dir = specDirFor(workspacePath, next.taskId);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, 'spec.json'), JSON.stringify(next, null, 2));
  exportMarkdownSlices(dir, next);
  return next;
}
