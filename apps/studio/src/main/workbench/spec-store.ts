import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { LivingSpec, SpecDocBlock, SpecFacetId, SpecLoadRequest } from '@studio/events';
import { emitSpecChanged, ensureSpecWatcher } from './spec-watcher.js';

const facetSchema = z.enum(['brief', 'copy', 'arch', 'data', 'sec', 'crossapp']);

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
  protocol: z.string().optional(),
});

const specTechDecisionOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  summary: z.string(),
  recommended: z.boolean().optional(),
});

const specTechDecisionSchema = z.object({
  id: z.string().min(1),
  facet: facetSchema,
  topic: z.string().min(1),
  question: z.string().min(1),
  impact: z.string(),
  options: z.array(specTechDecisionOptionSchema),
  selectedOptionId: z.string().optional(),
  locked: z.boolean(),
  struck: z.boolean(),
  mark: z.string().optional(),
  pin: z.number().int().positive().optional(),
  revised: z.boolean().optional(),
  answer: z.string().optional(),
  aiAnswer: z.string().optional(),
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

const specTableRowSchema = z.object({
  id: z.string().min(1),
  cells: z.array(z.string()),
  locked: z.boolean(),
  struck: z.boolean(),
  mark: z.string().optional(),
  pin: z.number().int().positive().optional(),
  revised: z.boolean().optional(),
  oldCells: z.array(z.string()).optional(),
  answer: z.string().optional(),
  aiAnswer: z.string().optional(),
});

const specDocBlockSchema = z.object({
  id: z.string().min(1),
  facet: facetSchema,
  kind: z.enum(['prose', 'table', 'callout']),
  title: z.string().optional(),
  tone: z.enum(['info', 'warn', 'constraint']).optional(),
  body: z.string().optional(),
  collapsedByDefault: z.boolean().optional(),
  columns: z.array(z.string()).optional(),
  rows: z.array(specTableRowSchema).optional(),
  locked: z.boolean(),
  struck: z.boolean(),
  mark: z.string().optional(),
  pin: z.number().int().positive().optional(),
  revised: z.boolean().optional(),
  oldText: z.string().optional(),
  answer: z.string().optional(),
  aiAnswer: z.string().optional(),
});

export const livingSpecSchema = z.object({
  schemaVersion: z.literal(1),
  taskId: z.string().min(1),
  title: z.string().min(1),
  version: z.number().int().positive(),
  thesis: specItemSchema,
  activeFacets: z.array(facetSchema),
  items: z.array(specItemSchema),
  blocks: z.array(specDocBlockSchema).optional(),
  flowNodes: z.array(specGraphNodeSchema),
  flowEdges: z.array(specGraphEdgeSchema),
  archNodes: z.array(specGraphNodeSchema),
  archEdges: z.array(specGraphEdgeSchema),
  crossAppNodes: z.array(specGraphNodeSchema).optional(),
  crossAppEdges: z.array(specGraphEdgeSchema).optional(),
  techDecisions: z.array(specTechDecisionSchema).optional(),
  entities: z.array(specEntitySchema),
  entityEdges: z.array(specGraphEdgeSchema),
  excluded: z.array(z.string()),
  updatedAt: z.string(),
});

function sanitizeTaskId(taskId: string): string {
  const cleaned = taskId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || `task-${randomUUID().slice(0, 8)}`;
}

function specDirFor(workspacePath: string, taskId: string): string {
  return join(workspacePath, '.onlook', 'specs', sanitizeTaskId(taskId));
}

function writeAtomic(filePath: string, content: string): void {
  let tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  if (existsSync(tmp)) {
    tmp = `${filePath}.${process.pid}.${Date.now()}-${randomUUID().slice(0, 6)}.tmp`;
  }
  try {
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, filePath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function unlinkSlice(filePath: string): void {
  try {
    rmSync(filePath, { force: true });
  } catch {
    // Best-effort cleanup of disabled slice.
  }
}

function formatItemLine(item: { label?: string; text: string; locked: boolean; struck: boolean; mark?: string; pin?: number }): string {
  const prefix = item.locked ? '[LOCKED] ' : item.struck ? '[EXCLUDED] ' : '';
  const tag = item.label ? `**${item.label}**: ` : '';
  const note = item.mark ? ` *(Mark #${item.pin ?? 0}: ${item.mark})*` : '';
  return `- ${prefix}${tag}${item.text}${note}`;
}

function formatBlockMarkdown(block: SpecDocBlock): string[] {
  const lines: string[] = [];
  if (block.kind === 'prose') {
    if (block.title) lines.push(`### ${block.title}`, '');
    if (block.body) lines.push(block.body, '');
    return lines;
  }
  if (block.kind === 'callout') {
    const label = block.title ? `**${block.title}**: ` : '';
    const body = (block.body ?? '').replace(/\n+/g, ' ');
    lines.push(`> ${label}${body}`, '');
    return lines;
  }
  if (block.kind === 'table' && block.columns && block.columns.length > 0) {
    if (block.title) lines.push(`### ${block.title}`, '');
    lines.push(`| ${block.columns.join(' | ')} |`);
    lines.push(`| ${block.columns.map(() => '---').join(' | ')} |`);
    for (const row of block.rows ?? []) {
      const cells = block.columns.map((_, idx) => (row.cells[idx] ?? '').replace(/\|/g, '\\|'));
      lines.push(`| ${cells.join(' | ')} |`);
    }
    lines.push('');
  }
  return lines;
}

function exportMarkdownSlices(dir: string, spec: LivingSpec): void {
  const facets = new Set<SpecFacetId>(spec.activeFacets);
  const blocksFor = (facet: SpecFacetId): string[] =>
    (spec.blocks ?? []).filter((b) => b.facet === facet).flatMap(formatBlockMarkdown);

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
      ...blocksFor('brief'),
      ...(spec.excluded.length > 0 ? ['## Excluded / Non-Goals', ...spec.excluded.map((e) => `- ~~${e}~~`), ''] : []),
    ].join('\n');
    writeAtomic(join(dir, 'brief.md'), md);
  } else {
    unlinkSlice(join(dir, 'brief.md'));
  }

  // copy.md
  if (facets.has('copy')) {
    const md = [
      `# ${spec.title} — Copy & Terms (v1.${spec.version})`,
      '',
      ...spec.items.filter((i) => i.facet === 'copy').map(formatItemLine),
      '',
      ...blocksFor('copy'),
    ].join('\n');
    writeAtomic(join(dir, 'copy.md'), md);
  } else {
    unlinkSlice(join(dir, 'copy.md'));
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
      ...blocksFor('arch'),
    ].join('\n');
    writeAtomic(join(dir, 'arch.md'), md);
  } else {
    unlinkSlice(join(dir, 'arch.md'));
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
      ...blocksFor('data'),
    ].join('\n');
    writeAtomic(join(dir, 'data.md'), md);
  } else {
    unlinkSlice(join(dir, 'data.md'));
  }

  // sec.md
  if (facets.has('sec')) {
    const md = [
      `# ${spec.title} — Security & Guardrails (v1.${spec.version})`,
      '',
      ...spec.items.filter((i) => i.facet === 'sec').map(formatItemLine),
      '',
      ...blocksFor('sec'),
    ].join('\n');
    writeAtomic(join(dir, 'sec.md'), md);
  } else {
    unlinkSlice(join(dir, 'sec.md'));
  }

  // crossapp.md
  if (spec.crossAppNodes && spec.crossAppNodes.length > 0) {
    const nodeDefs = spec.crossAppNodes.map((n) => {
      const safeTitle = n.title.replace(/"/g, "'");
      const sub = n.subtitle ? `<br/>${n.subtitle.replace(/"/g, "'")}` : '';
      return `  ${n.id}["${n.group ? `${n.group}: ` : ''}${safeTitle}${sub}"]`;
    });
    const edgeLines = (spec.crossAppEdges ?? []).map((e) => {
      const lblText = [e.protocol, e.label].filter(Boolean).join(' · ');
      const lbl = lblText ? `|"${lblText}"|` : '';
      return `  ${e.source} -->${lbl} ${e.target}`;
    });
    const md = [
      `# ${spec.title} — Cross-App Choreography (v1.${spec.version})`,
      '',
      '```mermaid',
      'flowchart LR',
      ...nodeDefs,
      ...edgeLines,
      '```',
      '',
      ...spec.items.filter((i) => i.facet === 'crossapp').map(formatItemLine),
      '',
      ...blocksFor('crossapp'),
    ].join('\n');
    writeAtomic(join(dir, 'crossapp.md'), md);
  } else {
    unlinkSlice(join(dir, 'crossapp.md'));
  }

  // decisions.md
  if (spec.techDecisions && spec.techDecisions.length > 0) {
    const lines = spec.techDecisions.map((d) => {
      const chosen = d.options.find((o) => o.id === d.selectedOptionId);
      const status = d.locked ? '[LOCKED]' : '[OPEN]';
      return [
        `## ${status} ${d.topic}`,
        `- **Question**: ${d.question}`,
        `- **Impact**: ${d.impact}`,
        `- **Decision**: ${chosen ? `**${chosen.label}** — ${chosen.summary}` : 'Pending alignment'}`,
        ...(d.mark ? [`- **Mark #${d.pin ?? 0}**: ${d.mark}`] : []),
        '',
      ].join('\n');
    });
    const md = [`# ${spec.title} — Technical Decisions (v1.${spec.version})`, '', ...lines].join('\n');
    writeAtomic(join(dir, 'decisions.md'), md);
  } else {
    unlinkSlice(join(dir, 'decisions.md'));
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
        text: 'Preserve existing application state, routes, and unrelated components outside the task scope.',
        locked: true,
        struck: false,
        aiAnswer: `Protected scope verified against ${clientFile}.`,
      },
      {
        id: 'bl-3',
        facet: 'brief',
        text: 'Surface deterministic empty, loading, and validation states without silent failures.',
        locked: false,
        struck: false,
        aiAnswer: 'Keeps user flows predictable across edge cases.',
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
        text: 'Changes saved and active',
        locked: false,
        struck: false,
        aiAnswer: 'Avoids casual phrasing and maps cleanly to inline status text.',
      },
      {
        id: 'cp-3',
        facet: 'copy',
        label: 'Fallback',
        text: 'Unable to complete action — review highlighted fields',
        locked: false,
        struck: false,
        aiAnswer: 'Explicit empty/error messaging prevents silent failures.',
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
        text: 'Identifiers remain immutable once persisted and are never reused after removal.',
        locked: true,
        struck: false,
        aiAnswer: 'Preserves referential consistency across revisions.',
      },
      {
        id: 'dl-2',
        facet: 'data',
        label: 'Retention',
        text: 'Bound transient client history buffers cleanly to avoid unbounded memory growth.',
        locked: false,
        struck: false,
        aiAnswer: 'Caps memory overhead for long-running sessions.',
      },
    ],
    blocks: [
      {
        id: 'blk-brief-prose',
        facet: 'brief',
        kind: 'prose',
        title: 'Product Narrative & Edge Cases',
        body: [
          `This task focuses on **${title}** with clear scope boundaries before any code generation begins. Long-form context is rendered in a calm editorial column (\`max-width: 68ch\`) with automatic progressive disclosure so primary diagrams stay scannable above the fold.`,
          `When requirements span multiple workflows, break rationale into concise paragraphs separated by blank lines. Inline formatting supports **bold emphasis** and \`code tokens\`, while every section remains clickable for inline redline review (\`Mark\`, \`Strike\`, \`Lock\`, or \`Ask\`).`,
          `Confirmed rules with a blue breathing indicator act as invariants during Design handoff and automated verification.`,
        ].join('\n\n'),
        collapsedByDefault: true,
        locked: false,
        struck: false,
        aiAnswer: 'Long-form sections collapse cleanly by default when exceeding editorial preview length.',
      },
      {
        id: 'blk-brief-callout',
        facet: 'brief',
        kind: 'callout',
        tone: 'info',
        title: 'Progressive Disclosure',
        body: 'Keep high-frequency rules as bullet invariants, long rationale inside collapsible **prose** blocks, and multi-attribute matrices inside scrollable **table** blocks.',
        locked: false,
        struck: false,
      },
      {
        id: 'blk-copy-matrix',
        facet: 'copy',
        kind: 'table',
        title: 'State & Copy Matrix',
        columns: ['State', 'Trigger', 'Primary Copy', 'Fallback'],
        rows: [
          {
            id: 'tr-1',
            cells: ['Default', 'Initial load', 'Ready for input', 'Show neutral skeleton'],
            locked: true,
            struck: false,
            aiAnswer: 'Locked baseline state for desktop and mobile viewports.',
          },
          {
            id: 'tr-2',
            cells: ['Active', 'User submits action', 'Changes saved and active', 'Keep previous state'],
            locked: false,
            struck: false,
          },
          {
            id: 'tr-3',
            cells: ['Validation', 'Missing required input', 'Review highlighted fields', 'Disable primary CTA'],
            locked: false,
            struck: false,
          },
        ],
        locked: false,
        struck: false,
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
      { id: 'ae-1', source: 'ar-1', target: 'ar-2', label: 'assets', protocol: 'HTTP' },
      { id: 'ae-2', source: 'ar-2', target: 'ar-3', label: 'watch', protocol: 'WS' },
    ],
    crossAppNodes: [
      { id: 'xa-1', facet: 'crossapp', title: 'Web / Mobile App', subtitle: 'client UI + local state', group: 'APP / CLIENT', kind: 'arch', locked: true, struck: false },
      { id: 'xa-2', facet: 'crossapp', title: 'API / BFF Gateway', subtitle: 'auth + idempotency key', group: 'API / BFF', kind: 'arch', locked: false, struck: false },
      { id: 'xa-3', facet: 'crossapp', title: 'Core Domain Service', subtitle: 'transaction + outbox', group: 'CORE DOMAIN', kind: 'arch', locked: true, struck: false },
      { id: 'xa-4', facet: 'crossapp', title: 'Outbox Worker', subtitle: 'retry + DLQ replay', group: 'ASYNC WORKER', kind: 'arch', locked: false, struck: false },
      { id: 'xa-5', facet: 'crossapp', title: 'External App / Channel', subtitle: 'webhook / ERP sync', group: 'EXTERNAL APP', kind: 'arch', locked: false, struck: false },
    ],
    crossAppEdges: [
      { id: 'xe-1', source: 'xa-1', target: 'xa-2', protocol: 'HTTP', label: 'command' },
      { id: 'xe-2', source: 'xa-2', target: 'xa-3', protocol: 'RPC', label: 'apply' },
      { id: 'xe-3', source: 'xa-3', target: 'xa-4', protocol: 'Event', label: 'outbox.emit' },
      { id: 'xe-4', source: 'xa-4', target: 'xa-5', protocol: 'Webhook', label: 'notify' },
    ],
    techDecisions: [
      {
        id: 'td-sync',
        facet: 'crossapp',
        topic: 'Cross-App Communication',
        question: 'How should state mutations propagate to downstream apps and external channels?',
        impact: 'Determines coupling, retry safety, and duplicate-delivery risk across apps.',
        options: [
          { id: 'outbox', label: 'Transactional Outbox + Event', summary: 'Write state & event atomically; async worker guarantees at-least-once delivery.', recommended: true },
          { id: 'sync-http', label: 'Direct Sync HTTP Call', summary: 'Simpler initial path, but partial failures leave cross-app state inconsistent.' },
        ],
        selectedOptionId: 'outbox',
        locked: true,
        struck: false,
      },
      {
        id: 'td-idemp',
        facet: 'data',
        topic: 'Idempotency & Concurrency',
        question: 'How are duplicate requests or retried webhooks deduplicated?',
        impact: 'Prevents double-writes and out-of-order overwrites under retries.',
        options: [
          { id: 'key-version', label: 'Idempotency Key + Version Check', summary: 'Unique (tenant, source, event_id) dedup table + optimistic version guard.', recommended: true },
          { id: 'client-lock', label: 'Client Disable Only', summary: 'Prevents accidental double-clicks only; unsafe for network retries.' },
        ],
        selectedOptionId: 'key-version',
        locked: false,
        struck: false,
      },
      {
        id: 'td-boundary',
        facet: 'arch',
        topic: 'Code Framework & Write Policy',
        question: 'Which architectural boundary governs AI edits during Production?',
        impact: 'Protects shared contracts and core runtime files from unintended refactors.',
        options: [
          { id: 'layered', label: 'Domain-First Layered Modules', summary: 'Isolate UI, orchestration, pure domain logic, and I/O adapters behind typed contracts.', recommended: true },
          { id: 'single-file', label: 'Single-Module Prototype', summary: 'Fastest for throwaway demos; harder to evolve across multiple apps.' },
        ],
        selectedOptionId: 'layered',
        locked: true,
        struck: false,
      },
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
  const canonicalTaskId = sanitizeTaskId(req.taskId);
  if (req.createIfMissing !== false) {
    ensureSpecWatcher(req.workspacePath);
  }
  const dir = join(req.workspacePath, '.onlook', 'specs', canonicalTaskId);
  const specFile = join(dir, 'spec.json');
  let corruptBackupName: string | undefined;
  if (existsSync(specFile)) {
    let rawText: string | undefined;
    try {
      rawText = readFileSync(specFile, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }
    if (rawText !== undefined) {
      let raw: unknown;
      let corrupt = false;
      try {
        raw = JSON.parse(rawText);
      } catch (err) {
        if (err instanceof SyntaxError) {
          corrupt = true;
        } else {
          throw err;
        }
      }
      if (!corrupt) {
        const parsed = livingSpecSchema.safeParse(raw);
        if (parsed.success) {
          return parsed.data as LivingSpec;
        }
      }
      if (req.createIfMissing !== false) {
        corruptBackupName = `spec.corrupt-${Date.now()}.json`;
        try {
          renameSync(specFile, join(dir, corruptBackupName));
        } catch {
          corruptBackupName = undefined;
        }
      }
    }
  }
  const seeded = buildStarterSpec({ ...req, taskId: canonicalTaskId });
  if (corruptBackupName) {
    seeded.thesis = {
      ...seeded.thesis,
      mark: `Recovered malformed spec.json; original backed up to ${corruptBackupName}.`,
      pin: 1,
    };
  }
  if (req.createIfMissing === false) {
    return seeded;
  }
  return saveLivingSpec(req.workspacePath, seeded);
}

export function formatSpecContextForTurn(workspacePath: string, taskId: string): string | undefined {
  const dir = specDirFor(workspacePath, taskId);
  const specFile = join(dir, 'spec.json');
  if (!existsSync(specFile)) return undefined;
  let spec: LivingSpec;
  try {
    const parsed = livingSpecSchema.safeParse(JSON.parse(readFileSync(specFile, 'utf8')));
    if (!parsed.success) return undefined;
    spec = parsed.data as LivingSpec;
  } catch {
    return undefined;
  }

  const lines: string[] = [`[Active Living Spec — ${spec.title} (v1.${spec.version}, task=${spec.taskId})]`];
  if (spec.thesis.locked && !spec.thesis.struck) {
    lines.push(`Locked Thesis: ${spec.thesis.text}`);
  }

  const lockedRules: string[] = [];
  for (const item of spec.items) {
    if (item.locked && !item.struck) {
      lockedRules.push(`${item.label ? `${item.label}: ` : ''}${item.text}`);
    }
  }
  for (const block of spec.blocks ?? []) {
    if (block.locked && !block.struck && block.title) {
      lockedRules.push(`Section "${block.title}" is LOCKED`);
    }
  }
  for (const ent of spec.entities) {
    const lockedFields = ent.fields.filter((f) => f.locked && !f.struck).map((f) => `${f.name}:${f.type}`);
    if (lockedFields.length > 0) {
      lockedRules.push(`Entity ${ent.name} locked fields: ${lockedFields.join(', ')}`);
    }
  }
  if (lockedRules.length > 0) {
    lines.push(`Locked Invariants (MUST preserve): ${lockedRules.slice(0, 12).join(' | ')}`);
  }

  const lockedDecisions = (spec.techDecisions ?? [])
    .filter((d) => d.locked && !d.struck)
    .map((d) => {
      const chosen = d.options.find((o) => o.id === d.selectedOptionId);
      return `${d.topic} => ${chosen ? `${chosen.label} (${chosen.summary})` : 'Locked'}`;
    });
  if (lockedDecisions.length > 0) {
    lines.push(`Locked Blueprint Decisions: ${lockedDecisions.join(' | ')}`);
  }

  const struckTexts = [
    ...spec.excluded,
    ...spec.items.filter((i) => i.struck).map((i) => i.text),
  ];
  if (struckTexts.length > 0) {
    lines.push(`Excluded Non-Goals (DO NOT implement): ${struckTexts.slice(0, 8).join(' | ')}`);
  }

  const redlines: string[] = [];
  const collectMark = (label: string, obj: { mark?: string; pin?: number }) => {
    if (obj.mark) redlines.push(`Mark #${obj.pin ?? 0} (${label}): ${obj.mark}`);
  };
  collectMark('Thesis', spec.thesis);
  spec.items.forEach((i) => collectMark(i.label ?? i.id, i));
  (spec.techDecisions ?? []).forEach((d) => collectMark(d.topic, d));
  spec.flowNodes.forEach((n) => collectMark(n.title, n));
  spec.archNodes.forEach((n) => collectMark(n.title, n));
  (spec.crossAppNodes ?? []).forEach((n) => collectMark(n.title, n));
  if (redlines.length > 0) {
    lines.push(`User Redline Annotations: ${redlines.slice(0, 8).join(' | ')}`);
  }

  return lines.join('\n');
}

export function saveLivingSpec(workspacePath: string, spec: LivingSpec): LivingSpec {
  const parsed = livingSpecSchema.parse(spec) as LivingSpec;
  const canonicalTaskId = sanitizeTaskId(parsed.taskId);
  const next: LivingSpec = { ...parsed, taskId: canonicalTaskId, updatedAt: new Date().toISOString() };
  const dir = join(workspacePath, '.onlook', 'specs', canonicalTaskId);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, 'spec.json'), JSON.stringify(next, null, 2));
  exportMarkdownSlices(dir, next);
  ensureSpecWatcher(workspacePath);
  emitSpecChanged({
    workspacePath,
    taskId: next.taskId,
    updatedAt: next.updatedAt,
  });
  return next;
}
