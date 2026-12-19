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
    const flowSection = nodeDefs.length > 0
      ? ['## Flow', '```mermaid', 'flowchart LR', ...nodeDefs, ...flowLines, '```', '']
      : [];
    const md = [
      `# ${spec.title} — Brief (v1.${spec.version})`,
      '',
      `> ${spec.thesis.locked ? '[LOCKED] ' : ''}${spec.thesis.text}`,
      '',
      ...flowSection,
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
    const archDiagram = nodeDefs.length > 0
      ? ['```mermaid', 'flowchart LR', ...nodeDefs, ...edges, '```', '']
      : [];
    const md = [
      `# ${spec.title} — Architecture (v1.${spec.version})`,
      '',
      ...archDiagram,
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
    const erDiagram = erLines.length > 0
      ? ['```mermaid', 'erDiagram', ...erLines, '```', '']
      : [];
    const md = [
      `# ${spec.title} — Data Model (v1.${spec.version})`,
      '',
      ...erDiagram,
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
    `Clarify the core user flow, interface copy, and file scope for "${title}" before implementation.`;

  return {
    schemaVersion: 1,
    taskId: req.taskId,
    title,
    version: 1,
    thesis: {
      id: 'thesis',
      facet: 'brief',
      text: thesisText,
      locked: false,
      struck: false,
      aiAnswer: `Blank Living Spec ready (${clientFile}, ${serverFile}) — summarize constraints from chat or scan workspace with AI.`,
    },
    activeFacets: ['brief', 'copy', 'arch'],
    items: [],
    blocks: [],
    flowNodes: [],
    flowEdges: [],
    archNodes: [],
    archEdges: [],
    crossAppNodes: [],
    crossAppEdges: [],
    techDecisions: [],
    entities: [],
    entityEdges: [],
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

function isUntouchedStarterDraft(spec: LivingSpec): boolean {
  if (spec.version > 1) return false;
  if (spec.excluded.length > 0) return false;
  if (spec.thesis.locked || spec.thesis.struck || Boolean(spec.thesis.mark?.trim())) return false;
  if (spec.items.some((item) => item.locked || item.struck || Boolean(item.mark?.trim()))) return false;
  if (
    (spec.blocks ?? []).some(
      (block) =>
        block.locked ||
        block.struck ||
        Boolean(block.mark?.trim()) ||
        (block.rows ?? []).some((row) => row.locked || row.struck || Boolean(row.mark?.trim())),
    )
  ) {
    return false;
  }
  if ((spec.techDecisions ?? []).some((d) => d.locked || d.struck || Boolean(d.mark?.trim()))) return false;
  if (spec.entities.some((ent) => ent.fields.some((f) => f.locked || f.struck || Boolean(f.mark?.trim())))) {
    return false;
  }
  if (spec.flowNodes.some((n) => n.locked || n.struck || Boolean(n.mark?.trim()))) return false;
  if (spec.archNodes.some((n) => n.locked || n.struck || Boolean(n.mark?.trim()))) return false;
  if ((spec.crossAppNodes ?? []).some((n) => n.locked || n.struck || Boolean(n.mark?.trim()))) return false;
  return true;
}

export function formatSpecContextForTurn(spec: LivingSpec): string;
export function formatSpecContextForTurn(workspacePath: string, taskId: string): string | undefined;
export function formatSpecContextForTurn(
  specOrWorkspacePath: LivingSpec | string,
  taskId?: string,
): string | undefined {
  let spec: LivingSpec;
  if (typeof specOrWorkspacePath === 'string') {
    const dir = specDirFor(specOrWorkspacePath, taskId ?? 'task-default');
    const specFile = join(dir, 'spec.json');
    if (!existsSync(specFile)) return undefined;
    try {
      const parsed = livingSpecSchema.safeParse(JSON.parse(readFileSync(specFile, 'utf8')));
      if (!parsed.success) return undefined;
      spec = parsed.data as LivingSpec;
    } catch {
      return undefined;
    }
  } else {
    spec = specOrWorkspacePath;
  }

  if (isUntouchedStarterDraft(spec)) {
    return '';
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
    for (const row of block.rows ?? []) {
      if (row.locked && !row.struck) {
        const summary = row.cells.filter((c) => c.trim().length > 0).slice(0, 3).join(' · ');
        if (summary) lockedRules.push(summary);
      }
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
  (spec.blocks ?? []).forEach((b) => {
    collectMark(b.title ?? b.id, b);
    (b.rows ?? []).forEach((r) => collectMark(r.cells[0] ?? r.id, r));
  });
  (spec.techDecisions ?? []).forEach((d) => collectMark(d.topic, d));
  spec.flowNodes.forEach((n) => collectMark(n.title, n));
  spec.archNodes.forEach((n) => collectMark(n.title, n));
  (spec.crossAppNodes ?? []).forEach((n) => collectMark(n.title, n));
  spec.entities.forEach((e) => e.fields.forEach((f) => collectMark(`${e.name}.${f.name}`, f)));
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
