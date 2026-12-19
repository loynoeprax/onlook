import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  LivingSpec,
  SpecDocBlock,
  SpecEntityField,
  SpecGraphNode,
  SpecItem,
  SpecTableRow,
  SpecTechDecision,
} from '@studio/events';
import {
  GlyphGrid,
  GlyphLayers,
  GlyphPlay,
  GlyphShield,
  GlyphSparkles,
  GlyphTable,
} from '../icons/glyphs.js';
import { submitChatPrompt } from '../chat/submitRegistry.js';
import { studio } from '../bridge.js';
import { useWorkbenchStore } from './store.js';
import { RailCrossAppGlyph, RailDecisionsGlyph } from './RailGlyphs.js';
import {
  SpecArchDiagram,
  SpecCrossAppDiagram,
  SpecErDiagram,
  type MarkupSelectPayload,
} from './SpecDiagrams.js';
import './workbench.css';

type BlueprintFacet = 'all' | 'decisions' | 'crossapp' | 'arch' | 'data' | 'sec';

type BpTargetRef =
  | { kind: 'decision'; id: string }
  | { kind: 'item'; id: string }
  | { kind: 'block'; id: string }
  | { kind: 'tableRow'; blockId: string; id: string }
  | { kind: 'crossAppNode'; id: string }
  | { kind: 'archNode'; id: string }
  | { kind: 'field'; id: string };

interface ActiveMarkup {
  target: BpTargetRef;
  left: number;
  top: number;
}

const DEFAULT_CROSS_APP_NODES: SpecGraphNode[] = [
  { id: 'xa-1', facet: 'crossapp', title: 'Web / Mobile App', subtitle: 'UI shell + client cache', group: 'APP / CLIENT', kind: 'arch', locked: true, struck: false },
  { id: 'xa-2', facet: 'crossapp', title: 'API / BFF Gateway', subtitle: 'auth + idempotency key', group: 'API / BFF', kind: 'arch', locked: false, struck: false },
  { id: 'xa-3', facet: 'crossapp', title: 'Core Domain Service', subtitle: 'transaction + outbox', group: 'CORE DOMAIN', kind: 'arch', locked: true, struck: false },
  { id: 'xa-4', facet: 'crossapp', title: 'Async Worker', subtitle: 'retry + DLQ replay', group: 'ASYNC WORKER', kind: 'arch', locked: false, struck: false },
  { id: 'xa-5', facet: 'crossapp', title: 'External App / Channel', subtitle: 'webhook / downstream sync', group: 'EXTERNAL APP', kind: 'arch', locked: false, struck: false },
];

const DEFAULT_CROSS_APP_EDGES = [
  { id: 'xe-1', source: 'xa-1', target: 'xa-2', protocol: 'HTTP', label: 'command' },
  { id: 'xe-2', source: 'xa-2', target: 'xa-3', protocol: 'RPC', label: 'apply' },
  { id: 'xe-3', source: 'xa-3', target: 'xa-4', protocol: 'Event', label: 'outbox.emit' },
  { id: 'xe-4', source: 'xa-4', target: 'xa-5', protocol: 'Webhook', label: 'sync' },
];

const DEFAULT_DECISIONS: SpecTechDecision[] = [
  {
    id: 'td-sync',
    facet: 'crossapp',
    topic: 'Cross-App Propagation',
    question: 'How should changes propagate across linked apps and external systems?',
    impact: 'Controls coupling, partial-failure safety, and retry semantics.',
    options: [
      { id: 'outbox', label: 'Transactional Outbox + Event', summary: 'Commit domain state and event atomically; async worker guarantees retryable delivery.', recommended: true },
      { id: 'sync-http', label: 'Direct Sync HTTP', summary: 'Lower initial latency, but downstream outage breaks or diverges the primary write.' },
    ],
    selectedOptionId: 'outbox',
    locked: true,
    struck: false,
  },
  {
    id: 'td-idemp',
    facet: 'data',
    topic: 'Idempotency & Concurrency',
    question: 'How should duplicate commands or retried webhooks be guarded?',
    impact: 'Prevents double-writes and stale overwrites across parallel requests.',
    options: [
      { id: 'key-version', label: 'Idempotency Key + Version', summary: 'Deduplicate on (tenant, source, event_id) and guard updates with optimistic version.', recommended: true },
      { id: 'ui-lock', label: 'Client Disable Only', summary: 'Only guards rapid clicks; unsafe for network retries or multi-tab edits.' },
    ],
    selectedOptionId: 'key-version',
    locked: false,
    struck: false,
  },
  {
    id: 'td-framework',
    facet: 'arch',
    topic: 'Code Framework & Boundaries',
    question: 'Which module layout should AI follow while producing code?',
    impact: 'Separates UI iteration from pure domain logic and protected entry files.',
    options: [
      { id: 'layered', label: 'Domain-First Layered', summary: 'Pure engine + typed contract layer + thin UI shell + isolated I/O adapters.', recommended: true },
      { id: 'inline', label: 'Single-Module Prototype', summary: 'Fast for throwaway demos; harder to share or evolve across apps.' },
    ],
    selectedOptionId: 'layered',
    locked: true,
    struck: false,
  },
];

const DEFAULT_CONTRACT_BLOCK: SpecDocBlock = {
  id: 'bp-contract-matrix',
  facet: 'crossapp',
  kind: 'table',
  title: 'Integration Contract Matrix',
  columns: ['Flow', 'Producer -> Consumer', 'Protocol', 'Idempotency & Retry', 'Failure Fallback'],
  rows: [
    { id: 'xtr-1', cells: ['Submit Command', 'App -> API Gateway', 'HTTP POST', 'Idempotency-Key header · 2x backoff', 'Preserve local draft + retry'], locked: true, struck: false },
    { id: 'xtr-2', cells: ['Apply Mutation', 'Gateway -> Core Domain', 'Internal RPC', 'Single DB transaction + version check', 'Return 409 conflict for reload'], locked: true, struck: false },
    { id: 'xtr-3', cells: ['Emit Domain Event', 'Core -> Async Worker', 'Outbox Event', 'At-least-once · FOR UPDATE SKIP LOCKED', 'Quarantine in DLQ after 5 tries'], locked: false, struck: false },
    { id: 'xtr-4', cells: ['Notify External App', 'Worker -> External', 'Webhook', 'HMAC signed · event_id dedup', 'Mark pending-sync + manual replay'], locked: false, struck: false },
  ],
  locked: false,
  struck: false,
};

const DEFAULT_MODULE_BLOCK: SpecDocBlock = {
  id: 'bp-module-ownership',
  facet: 'arch',
  kind: 'table',
  title: 'Module Ownership & Write Policy',
  columns: ['Module / Path', 'Layer', 'AI Write Policy', 'Primary Contract'],
  rows: [
    { id: 'mtr-1', cells: ['src/ui/ · index.html', 'Presentation', 'Free Rewrite', 'Render pure state & dispatch typed actions'], locked: false, struck: false },
    { id: 'mtr-2', cells: ['src/domain/ · engine', 'Core Domain', 'Targeted Patch', 'Deterministic logic, zero DOM/network imports'], locked: true, struck: false },
    { id: 'mtr-3', cells: ['src/contracts/ · types', 'Shared Schema', 'Guarded (Lock)', 'Versioned payloads across client & server'], locked: true, struck: false },
    { id: 'mtr-4', cells: ['server · migrations/', 'Runtime / DB', 'Diff Guarded', 'No destructive edits or history rewrites'], locked: true, struck: false },
  ],
  locked: false,
  struck: false,
};

/** Augments older spec.json files in memory without mutating clean git workspaces on disk. */
function withBlueprintDefaults(raw: LivingSpec): LivingSpec {
  const blocks = [...(raw.blocks ?? [])];
  if (!blocks.some((b) => b.facet === 'crossapp' && b.kind === 'table')) {
    blocks.push(DEFAULT_CONTRACT_BLOCK);
  }
  if (!blocks.some((b) => b.facet === 'arch' && b.kind === 'table')) {
    blocks.push(DEFAULT_MODULE_BLOCK);
  }
  return {
    ...raw,
    crossAppNodes: raw.crossAppNodes && raw.crossAppNodes.length > 0 ? raw.crossAppNodes : DEFAULT_CROSS_APP_NODES,
    crossAppEdges: raw.crossAppEdges && raw.crossAppEdges.length > 0 ? raw.crossAppEdges : DEFAULT_CROSS_APP_EDGES,
    techDecisions: raw.techDecisions && raw.techDecisions.length > 0 ? raw.techDecisions : DEFAULT_DECISIONS,
    blocks,
  };
}

function getBpTargetState(spec: LivingSpec, target: BpTargetRef): { locked: boolean; struck: boolean; mark?: string; pin?: number; aiAnswer?: string } | null {
  if (target.kind === 'decision') return (spec.techDecisions ?? []).find((d) => d.id === target.id) ?? null;
  if (target.kind === 'item') return spec.items.find((x) => x.id === target.id) ?? null;
  if (target.kind === 'block') return (spec.blocks ?? []).find((x) => x.id === target.id) ?? null;
  if (target.kind === 'tableRow') {
    const blk = (spec.blocks ?? []).find((b) => b.id === target.blockId);
    return blk?.rows?.find((r) => r.id === target.id) ?? null;
  }
  if (target.kind === 'crossAppNode') return (spec.crossAppNodes ?? []).find((n) => n.id === target.id) ?? null;
  if (target.kind === 'archNode') return spec.archNodes.find((n) => n.id === target.id) ?? null;
  for (const ent of spec.entities) {
    const f = ent.fields.find((x) => x.id === target.id);
    if (f) return f;
  }
  return null;
}

function maxBpPin(spec: LivingSpec): number {
  let m = 0;
  (spec.techDecisions ?? []).forEach((d) => { m = Math.max(m, d.pin ?? 0); });
  (spec.crossAppNodes ?? []).forEach((n) => { m = Math.max(m, n.pin ?? 0); });
  spec.archNodes.forEach((n) => { m = Math.max(m, n.pin ?? 0); });
  spec.items.forEach((i) => { m = Math.max(m, i.pin ?? 0); });
  (spec.blocks ?? []).forEach((b) => {
    m = Math.max(m, b.pin ?? 0);
    (b.rows ?? []).forEach((r) => { m = Math.max(m, r.pin ?? 0); });
  });
  spec.entities.forEach((e) => e.fields.forEach((f) => { m = Math.max(m, f.pin ?? 0); }));
  return m;
}

export function BuildBlueprintStudio({
  onStartProduction,
}: {
  onStartProduction: () => void;
}): React.JSX.Element {
  const profile = useWorkbenchStore((s) => s.profile);
  const activeTask = profile?.tasks?.find((t) => t.id === profile.activeTaskId) ?? profile?.tasks?.[0];
  const workspacePath = profile?.workspacePath ?? '';
  const taskId = activeTask?.id ?? 'main-task';
  const taskTitle = activeTask?.title ?? 'Main Task';

  const [spec, setSpec] = useState<LivingSpec | null>(null);
  const [activeFacet, setActiveFacet] = useState<BlueprintFacet>('all');
  const [markup, setMarkup] = useState<ActiveMarkup | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const toastRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastRef.current) clearTimeout(toastRef.current);
    toastRef.current = setTimeout(() => setToast(null), 2400);
  }, []);

  const loadSpec = useCallback(async () => {
    if (!workspacePath) return;
    try {
      const loaded = await studio().workbenchGetSpec({
        workspacePath,
        taskId,
        taskTitle,
        ...(profile?.requirementSummary ? { summaryHint: profile.requirementSummary } : {}),
      });
      setSpec(withBlueprintDefaults(loaded));
    } catch {
      // Non-fatal; keep previous view.
    }
  }, [workspacePath, taskId, taskTitle, profile?.requirementSummary]);

  useEffect(() => {
    void loadSpec();
  }, [loadSpec]);

  useEffect(() => {
    if (!markup) return;
    const onDoc = (e: MouseEvent) => {
      if (popoverRef.current?.contains(e.target as Node)) return;
      setMarkup(null);
      setNoteOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMarkup(null);
        setNoteOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [markup]);

  const persist = useCallback(
    async (next: LivingSpec) => {
      setSpec(next);
      if (!workspacePath) return;
      try {
        const saved = await studio().workbenchSaveSpec({ workspacePath, spec: next });
        setSpec(withBlueprintDefaults(saved));
      } catch {
        flashToast('Failed to persist blueprint.');
      }
    },
    [workspacePath, flashToast],
  );

  const openMarkupAt = useCallback(
    (target: BpTargetRef, rect: DOMRect) => {
      if (!spec) return;
      const cur = getBpTargetState(spec, target);
      if (!cur) return;
      const left = Math.min(Math.max(12, rect.left), window.innerWidth - 292);
      const top = Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 116));
      setMarkup({ target, left, top });
      setNoteDraft(cur.mark ?? '');
      setNoteOpen(false);
    },
    [spec],
  );

  const handleDiagramSelect = useCallback(
    (payload: MarkupSelectPayload) => {
      if (payload.kind === 'flowNode') return;
      openMarkupAt({ kind: payload.kind, id: payload.id }, payload.anchorRect);
    },
    [openMarkupAt],
  );

  const mutateTarget = useCallback(
    (fn: <T extends { locked: boolean; struck: boolean; mark?: string; pin?: number; answer?: string; aiAnswer?: string }>(obj: T) => T) => {
      if (!spec || !markup) return;
      const t = markup.target;
      const next: LivingSpec = {
        ...spec,
        techDecisions: t.kind === 'decision'
          ? (spec.techDecisions ?? []).map((d) => (d.id === t.id ? fn({ ...d }) : d))
          : spec.techDecisions,
        crossAppNodes: t.kind === 'crossAppNode'
          ? (spec.crossAppNodes ?? []).map((n) => (n.id === t.id ? fn({ ...n }) : n))
          : spec.crossAppNodes,
        archNodes: t.kind === 'archNode'
          ? spec.archNodes.map((n) => (n.id === t.id ? fn({ ...n }) : n))
          : spec.archNodes,
        items: t.kind === 'item'
          ? spec.items.map((i) => (i.id === t.id ? fn({ ...i }) : i))
          : spec.items,
        blocks: t.kind === 'block'
          ? (spec.blocks ?? []).map((b) => (b.id === t.id ? fn({ ...b }) : b))
          : t.kind === 'tableRow'
            ? (spec.blocks ?? []).map((b) =>
                b.id === t.blockId
                  ? { ...b, rows: (b.rows ?? []).map((r) => (r.id === t.id ? fn({ ...r }) : r)) }
                  : b,
              )
            : spec.blocks,
        entities: t.kind === 'field'
          ? spec.entities.map((ent) => ({
              ...ent,
              fields: ent.fields.map((f: SpecEntityField) => (f.id === t.id ? fn({ ...f }) : f)),
            }))
          : spec.entities,
      };
      void persist(next);
    },
    [spec, markup, persist],
  );

  const handleSelectOption = (decisionId: string, optionId: string) => {
    if (!spec) return;
    const next: LivingSpec = {
      ...spec,
      techDecisions: (spec.techDecisions ?? []).map((d) =>
        d.id === decisionId ? { ...d, selectedOptionId: optionId, locked: true, struck: false } : d,
      ),
    };
    void persist(next);
    flashToast('Technical decision locked.');
  };

  const handleActivateSec = () => {
    if (!spec) return;
    if (spec.activeFacets.includes('sec')) {
      setActiveFacet('sec');
      return;
    }
    const secItems: SpecItem[] = [
      { id: 'sc-1', facet: 'sec', label: 'Auth', text: 'Verify tenant & identity scope at API gateway; never trust client-supplied tenant IDs.', locked: true, struck: false },
      { id: 'sc-2', facet: 'sec', label: 'Webhook', text: 'Validate HMAC signature and replay window on all inbound cross-app callbacks.', locked: true, struck: false },
      { id: 'sc-3', facet: 'sec', label: 'Data', text: 'Reject unguarded destructive migrations and preserve audit history across retries.', locked: false, struck: false },
    ];
    setActiveFacet('sec');
    void persist({
      ...spec,
      version: spec.version + 1,
      activeFacets: [...spec.activeFacets, 'sec'],
      items: [...spec.items, ...secItems],
    });
    flashToast('Drafted Security & Reliability guardrails.');
  };

  const handleRefineWithAi = () => {
    if (!spec) return;
    void submitChatPrompt({
      text: [
        `Review and refine the Technical Blueprint for "${spec.title}" (v1.${spec.version}):`,
        '- Validate cross-app choreography, sync vs async boundaries, idempotency keys, and failure fallbacks.',
        '- Check code framework layers, protected modules, and database schema / PK-FK constraints.',
        '- Propose concrete open technical decisions we should confirm before writing code.',
      ].join('\n'),
    });
    flashToast('Sent blueprint review request to Project Chat.');
  };

  const handleApproveAndStart = async () => {
    if (!spec) return;
    await persist(spec);
    const decisionLines = (spec.techDecisions ?? []).map((d) => {
      const opt = d.options.find((o) => o.id === d.selectedOptionId);
      return `- [${d.locked ? 'LOCKED' : 'OPEN'}] ${d.topic}: ${opt ? `${opt.label} (${opt.summary})` : 'Unconfirmed'}`;
    });
    const xappLines = (spec.crossAppEdges ?? []).map((e) => `- ${e.source} --[${e.protocol ?? 'SYNC'} · ${e.label ?? ''}]--> ${e.target}`);
    onStartProduction();
    void submitChatPrompt({
      text: [
        `Technical Blueprint approved for "${spec.title}" (v1.${spec.version}). Begin AI Production following these locked constraints:`,
        decisionLines.length > 0 ? `Decisions:\n${decisionLines.join('\n')}` : '',
        xappLines.length > 0 ? `Cross-App Flows:\n${xappLines.join('\n')}` : '',
        'Respect module write policies and Diff Guard boundaries. Report progress step by step.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
  };

  const decisions = spec?.techDecisions ?? [];
  const lockedDecisionsCount = decisions.filter((d) => d.locked).length;
  const allDecisionsLocked = decisions.length > 0 && lockedDecisionsCount === decisions.length;
  const archItems = spec?.items.filter((i) => i.facet === 'arch') ?? [];
  const dataItems = spec?.items.filter((i) => i.facet === 'data') ?? [];
  const secItems = spec?.items.filter((i) => i.facet === 'sec') ?? [];
  const contractTables = useMemo(
    () => (spec?.blocks ?? []).filter((b) => b.facet === 'crossapp' && b.kind === 'table'),
    [spec?.blocks],
  );
  const moduleTables = useMemo(
    () => (spec?.blocks ?? []).filter((b) => b.facet === 'arch' && b.kind === 'table'),
    [spec?.blocks],
  );

  if (!spec) {
    return (
      <div className="wb-spec-loading">
        <span className="wb-breathe-dot" aria-hidden="true" />
        <span>Loading technical blueprint…</span>
      </div>
    );
  }

  const activeTarget = markup ? getBpTargetState(spec, markup.target) : null;
  const showSec = spec.activeFacets.includes('sec') && (activeFacet === 'all' || activeFacet === 'sec');

  const renderTableCard = (block: SpecDocBlock) => {
    if (!block.columns || block.columns.length === 0) return null;
    const rows = block.rows ?? [];
    return (
      <div key={block.id} className="wb-spec-table-card">
        <div className="wb-spec-table-head">
          <span className="wb-spec-prose-heading">{block.title ?? 'Contract Matrix'}</span>
          <span className="wb-spec-table-meta wb-mono">{rows.length} × {block.columns.length}</span>
        </div>
        <div className="wb-spec-table-wrap">
          <table className="wb-spec-table">
            <thead>
              <tr>
                {block.columns.map((col, idx) => (
                  <th key={idx} className={idx === 0 ? 'wb-spec-table-sticky' : undefined}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row: SpecTableRow) => (
                <tr
                  key={row.id}
                  data-struck={row.struck ? 'true' : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    openMarkupAt({ kind: 'tableRow', blockId: block.id, id: row.id }, e.currentTarget.getBoundingClientRect());
                  }}
                >
                  {block.columns!.map((_, colIdx) => (
                    <td key={colIdx} className={colIdx === 0 ? 'wb-spec-table-sticky' : undefined}>
                      <div className="wb-spec-table-cell">
                        {colIdx === 0 && (
                          <span
                            className={row.locked ? 'wb-breathe-dot' : 'wb-spec-quiet-dot'}
                            style={row.locked ? { width: 5.5, height: 5.5 } : undefined}
                          />
                        )}
                        <span>{row.cells[colIdx] ?? '—'}</span>
                        {colIdx === block.columns!.length - 1 && row.pin && row.mark && (
                          <span className="wb-spec-pin">#{row.pin}</span>
                        )}
                      </div>
                      {colIdx === 0 && row.mark && (
                        <div className="wb-spec-table-note">#{row.pin ?? 0}: {row.mark}</div>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div className="wb-spec-shell" data-testid="build-blueprint-studio">
      {/* Compact Technical Blueprint Action Strip */}
      <div className="wb-bp-head-bar">
        <div className="wb-spec-title-group">
          <span className="wb-spec-doc-title">{spec.title}</span>
          <span className={allDecisionsLocked ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-warn'}>
            {allDecisionsLocked ? (
              <span className="wb-breathe-dot" style={{ width: 5.5, height: 5.5 }} />
            ) : null}
            <span>{lockedDecisionsCount} / {decisions.length} decisions locked</span>
          </span>
        </div>
        <div className="wb-spec-top-actions">
          <Tooltip content="Ask AI to refine technical blueprint" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              aria-label="Ask AI to refine blueprint"
              onClick={handleRefineWithAi}
            >
              <GlyphSparkles mode="raw" size={15} color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content="Approve Blueprint & Start AI Production" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              data-tone="primary"
              aria-label="Approve Blueprint & Start AI Production"
              data-testid="bp-approve-start-btn"
              onClick={() => void handleApproveAndStart()}
            >
              <GlyphPlay mode="raw" size={15} color="inherit" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Scrollable Technical Blueprint with Floating Spine */}
      <div className="wb-spec-scroll">
        <div className="wb-spec-stage">
          <aside className="wb-spec-spine-wrap" aria-label="Blueprint outline">
            <nav className="wb-spec-spine">
              <button
                type="button"
                className="wb-spec-spine-btn"
                data-active={activeFacet === 'all' ? 'true' : undefined}
                aria-label="All"
                onClick={() => setActiveFacet('all')}
              >
                {activeFacet === 'all' && <span className="wb-spec-spine-dot" aria-hidden="true" />}
                <GlyphGrid mode="raw" size={15} color="inherit" />
                <span className="wb-spec-spine-tip">All</span>
              </button>
              <div className="wb-spec-spine-div" />
              {[
                { id: 'decisions' as const, label: 'Decisions', icon: <RailDecisionsGlyph size={15} /> },
                { id: 'crossapp' as const, label: 'Cross-App', icon: <RailCrossAppGlyph size={15} /> },
                { id: 'arch' as const, label: 'Framework', icon: <GlyphLayers mode="raw" size={15} color="inherit" /> },
                { id: 'data' as const, label: 'Data', icon: <GlyphTable mode="raw" size={15} color="inherit" /> },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="wb-spec-spine-btn"
                  data-active={activeFacet === item.id ? 'true' : undefined}
                  aria-label={item.label}
                  onClick={() => setActiveFacet(item.id)}
                >
                  {activeFacet === item.id && <span className="wb-spec-spine-dot" aria-hidden="true" />}
                  {item.icon}
                  <span className="wb-spec-spine-tip">{item.label}</span>
                </button>
              ))}
              <button
                type="button"
                className="wb-spec-spine-btn"
                data-active={activeFacet === 'sec' ? 'true' : undefined}
                data-dormant={!spec.activeFacets.includes('sec') ? 'true' : undefined}
                aria-label="Security"
                onClick={handleActivateSec}
              >
                {activeFacet === 'sec' && <span className="wb-spec-spine-dot" aria-hidden="true" />}
                <GlyphShield mode="raw" size={15} color="inherit" />
                <span className="wb-spec-spine-tip">
                  {spec.activeFacets.includes('sec') ? 'Security' : 'Draft Security'}
                </span>
              </button>
            </nav>
            <span className="wb-spec-spine-hint">Tech</span>
          </aside>

          <main className="wb-spec-doc">
            {/* 1. Technical Decisions Gate */}
            {(activeFacet === 'all' || activeFacet === 'decisions') && (
              <section className="wb-spec-facet" data-testid="bp-decisions-section">
                <div className="wb-spec-facet-head">
                  <div className="wb-spec-facet-title-row">
                    <span className="wb-spec-facet-icon"><RailDecisionsGlyph size={14} /></span>
                    <h2 className="wb-spec-facet-title">Technical Decisions Gate</h2>
                  </div>
                  <span className="wb-spec-facet-meta">
                    {lockedDecisionsCount} / {decisions.length} locked
                  </span>
                </div>
                <div className="wb-bp-decision-list">
                  {decisions.map((dec) => (
                    <div
                      key={dec.id}
                      className="wb-bp-decision-card"
                      data-locked={dec.locked ? 'true' : undefined}
                    >
                      <div className="wb-bp-decision-top">
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                          <span className={dec.locked ? 'wb-breathe-dot' : 'wb-spec-quiet-dot'} style={dec.locked ? { width: 6, height: 6 } : undefined} />
                          <span className="wb-bp-decision-topic">{dec.topic}</span>
                          {dec.pin && dec.mark && <span className="wb-spec-pin">#{dec.pin}</span>}
                        </div>
                        <button
                          type="button"
                          className="wb-spec-prose-toggle"
                          onClick={(e) => {
                            e.stopPropagation();
                            openMarkupAt({ kind: 'decision', id: dec.id }, e.currentTarget.getBoundingClientRect());
                          }}
                        >
                          Mark
                        </button>
                      </div>
                      <div className="wb-bp-decision-q">{dec.question}</div>
                      <div className="wb-bp-decision-impact">{dec.impact}</div>
                      <div className="wb-bp-options-grid">
                        {dec.options.map((opt) => {
                          const isSelected = dec.selectedOptionId === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              className="wb-bp-option-btn"
                              data-selected={isSelected ? 'true' : undefined}
                              onClick={() => handleSelectOption(dec.id, opt.id)}
                            >
                              <div className="wb-bp-option-top">
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  <span className={isSelected ? 'wb-breathe-dot' : 'wb-spec-quiet-dot'} style={isSelected ? { width: 5.5, height: 5.5 } : undefined} />
                                  <span className="wb-bp-option-label">{opt.label}</span>
                                </span>
                                {opt.recommended && <span className="wb-badge wb-badge-ok" style={{ padding: '1px 5px', fontSize: 9.5 }}>Recommended</span>}
                              </div>
                              <div className="wb-bp-option-sum">{opt.summary}</div>
                            </button>
                          );
                        })}
                      </div>
                      {dec.mark && <div className="wb-spec-note" style={{ marginLeft: 0 }}>#{dec.pin ?? 0}: {dec.mark}</div>}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 2. Cross-App & Integration Flows */}
            {(activeFacet === 'all' || activeFacet === 'crossapp') && (
              <section className="wb-spec-facet" data-testid="bp-crossapp-section">
                <div className="wb-spec-facet-head">
                  <div className="wb-spec-facet-title-row">
                    <span className="wb-spec-facet-icon"><RailCrossAppGlyph size={14} /></span>
                    <h2 className="wb-spec-facet-title">Cross-App &amp; Integration Flows</h2>
                  </div>
                  <span className="wb-spec-facet-meta">sync slate · async blue</span>
                </div>
                <SpecCrossAppDiagram
                  nodes={spec.crossAppNodes ?? []}
                  edges={spec.crossAppEdges ?? []}
                  onSelect={handleDiagramSelect}
                />
                {contractTables.map(renderTableCard)}
              </section>
            )}

            {/* 3. Code & Module Framework */}
            {(activeFacet === 'all' || activeFacet === 'arch') && (
              <section className="wb-spec-facet" data-testid="bp-arch-section">
                <div className="wb-spec-facet-head">
                  <div className="wb-spec-facet-title-row">
                    <span className="wb-spec-facet-icon"><GlyphLayers mode="raw" size={14} color="inherit" /></span>
                    <h2 className="wb-spec-facet-title">Code Framework &amp; Module Boundaries</h2>
                  </div>
                  <span className="wb-spec-facet-meta">{archItems.length} rules</span>
                </div>
                {spec.archNodes.length > 0 && (
                  <SpecArchDiagram
                    nodes={spec.archNodes}
                    edges={spec.archEdges}
                    onSelect={handleDiagramSelect}
                  />
                )}
                {moduleTables.map(renderTableCard)}
                {archItems.length > 0 && (
                  <div className="wb-spec-items">
                    {archItems.map((item) => (
                      <div
                        key={item.id}
                        className="wb-spec-item"
                        data-struck={item.struck ? 'true' : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                        }}
                      >
                        <div className="wb-spec-item-row">
                          <div className="wb-spec-item-main">
                            <span className={item.locked ? 'wb-breathe-dot wb-spec-bullet' : 'wb-spec-quiet-dot wb-spec-bullet'} />
                            {item.label && <span className="wb-spec-item-label">{item.label}</span>}
                            <span className="wb-spec-item-text">{item.text}</span>
                          </div>
                          {item.pin && item.mark && <span className="wb-spec-pin">#{item.pin}</span>}
                        </div>
                        {item.mark && <div className="wb-spec-note">#{item.pin ?? 0}: {item.mark}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* 4. Data Architecture */}
            {(activeFacet === 'all' || activeFacet === 'data') && (
              <section className="wb-spec-facet" data-testid="bp-data-section">
                <div className="wb-spec-facet-head">
                  <div className="wb-spec-facet-title-row">
                    <span className="wb-spec-facet-icon"><GlyphTable mode="raw" size={14} color="inherit" /></span>
                    <h2 className="wb-spec-facet-title">Data Architecture &amp; Invariants</h2>
                  </div>
                  <span className="wb-spec-facet-meta">{spec.entities.length} entities</span>
                </div>
                {spec.entities.length > 0 && (
                  <SpecErDiagram
                    entities={spec.entities}
                    edges={spec.entityEdges}
                    onSelect={handleDiagramSelect}
                  />
                )}
                {dataItems.length > 0 && (
                  <div className="wb-spec-items">
                    {dataItems.map((item) => (
                      <div
                        key={item.id}
                        className="wb-spec-item"
                        data-struck={item.struck ? 'true' : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                        }}
                      >
                        <div className="wb-spec-item-row">
                          <div className="wb-spec-item-main">
                            <span className={item.locked ? 'wb-breathe-dot wb-spec-bullet' : 'wb-spec-quiet-dot wb-spec-bullet'} />
                            {item.label && <span className="wb-spec-item-label">{item.label}</span>}
                            <span className="wb-spec-item-text">{item.text}</span>
                          </div>
                          {item.pin && item.mark && <span className="wb-spec-pin">#{item.pin}</span>}
                        </div>
                        {item.mark && <div className="wb-spec-note">#{item.pin ?? 0}: {item.mark}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* 5. Security & Reliability (on-demand) */}
            {showSec && (
              <section className="wb-spec-facet" data-testid="bp-sec-section">
                <div className="wb-spec-facet-head">
                  <div className="wb-spec-facet-title-row">
                    <span className="wb-spec-facet-icon"><GlyphShield mode="raw" size={14} color="inherit" /></span>
                    <h2 className="wb-spec-facet-title">Security &amp; Reliability</h2>
                  </div>
                  <span className="wb-spec-facet-meta">{secItems.length} rules</span>
                </div>
                <div className="wb-spec-items">
                  {secItems.map((item) => (
                    <div
                      key={item.id}
                      className="wb-spec-item"
                      data-struck={item.struck ? 'true' : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                      }}
                    >
                      <div className="wb-spec-item-row">
                        <div className="wb-spec-item-main">
                          <span className={item.locked ? 'wb-breathe-dot wb-spec-bullet' : 'wb-spec-quiet-dot wb-spec-bullet'} />
                          {item.label && <span className="wb-spec-item-label">{item.label}</span>}
                          <span className="wb-spec-item-text">{item.text}</span>
                        </div>
                      </div>
                      {item.mark && <div className="wb-spec-note">#{item.pin ?? 0}: {item.mark}</div>}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </main>
        </div>
      </div>

      {/* Inline Redline Popover */}
      {markup && activeTarget && (
        <div
          ref={popoverRef}
          className="wb-spec-popover"
          style={{ left: markup.left, top: markup.top }}
          role="dialog"
          aria-label="Blueprint Inline Markup"
        >
          <div className="wb-spec-mp-actions">
            <button type="button" className="wb-spec-mp-btn" onClick={() => setNoteOpen((v) => !v)}>
              ✎ Mark
            </button>
            <button
              type="button"
              className="wb-spec-mp-btn"
              data-tone="rose"
              onClick={() => {
                if (activeTarget.locked) {
                  flashToast('Unlock this invariant before striking.');
                  return;
                }
                mutateTarget((obj) => ({ ...obj, struck: !obj.struck }));
                setMarkup(null);
              }}
            >
              {activeTarget.struck ? '↺ Restore' : '✕ Strike'}
            </button>
            <button
              type="button"
              className="wb-spec-mp-btn"
              data-active={activeTarget.locked ? 'true' : undefined}
              onClick={() => {
                const nextLocked = !activeTarget.locked;
                mutateTarget((obj) => ({ ...obj, locked: nextLocked, struck: nextLocked ? false : obj.struck }));
                setMarkup(null);
              }}
            >
              {activeTarget.locked ? '● Locked' : '● Lock'}
            </button>
            <button
              type="button"
              className="wb-spec-mp-btn"
              onClick={() => {
                mutateTarget((obj) => ({ ...obj, answer: obj.aiAnswer || 'Verified against current module boundaries.' }));
                setMarkup(null);
              }}
            >
              ? Ask
            </button>
          </div>
          {noteOpen && (
            <div className="wb-spec-mp-input-row">
              <input
                type="text"
                className="wb-input"
                style={{ height: 26, fontSize: 11.5 }}
                placeholder="Technical redline note…"
                autoFocus
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const trimmed = noteDraft.trim();
                    const nextPin = activeTarget.pin ?? maxBpPin(spec) + 1;
                    mutateTarget((obj) => {
                      if (!trimmed) {
                        const rest = { ...obj };
                        delete rest.mark;
                        return rest;
                      }
                      return { ...obj, mark: trimmed, pin: nextPin };
                    });
                    setMarkup(null);
                    setNoteOpen(false);
                  }
                  if (e.key === 'Escape') setMarkup(null);
                }}
              />
              <button
                type="button"
                className="wb-btn-secondary"
                style={{ height: 26, padding: '0 8px', fontSize: 11 }}
                onClick={() => {
                  const trimmed = noteDraft.trim();
                  const nextPin = activeTarget.pin ?? maxBpPin(spec) + 1;
                  mutateTarget((obj) => {
                    if (!trimmed) {
                      const rest = { ...obj };
                      delete rest.mark;
                      return rest;
                    }
                    return { ...obj, mark: trimmed, pin: nextPin };
                  });
                  setMarkup(null);
                  setNoteOpen(false);
                }}
              >
                Save
              </button>
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="wb-spec-toast" role="status">
          <span className="wb-breathe-dot" aria-hidden="true" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
