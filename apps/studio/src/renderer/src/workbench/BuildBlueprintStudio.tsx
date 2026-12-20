import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  LivingSpec,
  SpecDocBlock,
  SpecEntityField,
  SpecTableRow,
} from '@studio/events';
import {
  GlyphGrid,
  GlyphLayers,
  GlyphPlay,
  GlyphShield,
  GlyphSparkles,
  GlyphTable,
} from '../icons/glyphs.js';
import { studio } from '../bridge.js';
import { useWorkbenchStore } from './store.js';
import { RailCrossAppGlyph, RailDecisionsGlyph } from './RailGlyphs.js';
import {
  SpecArchDiagram,
  SpecCrossAppDiagram,
  SpecErDiagram,
  type MarkupSelectPayload,
} from './SpecDiagrams.js';
import { withBlueprintDefaults } from './specCriteria.js';
import {
  applyRecommendedDecisionLocks,
  countDecisionProgress,
  eligibleRecommendedDecisions,
  executeBlueprintApprove,
  type BlueprintPersistResult,
} from './blueprintLogic.js';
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

function dispatchBlueprintPrompt(prompt: string): void {
  window.dispatchEvent(
    new CustomEvent('seaotter:send-chat-prompt', {
      detail: { prompt },
    }),
  );
}

function describeBlueprintTarget(
  spec: LivingSpec,
  target: BpTargetRef,
): { label: string; text: string } | null {
  if (target.kind === 'decision') {
    const dec = (spec.techDecisions ?? []).find((d) => d.id === target.id);
    if (!dec) return null;
    return { label: `Technical decision id="${dec.id}" (${dec.topic})`, text: dec.question };
  }
  if (target.kind === 'item') {
    const item = spec.items.find((x) => x.id === target.id);
    if (!item) return null;
    return { label: `Item id="${item.id}" (facet="${item.facet}")`, text: item.text };
  }
  if (target.kind === 'block') {
    const blk = (spec.blocks ?? []).find((x) => x.id === target.id);
    if (!blk) return null;
    return { label: `Block id="${blk.id}" (facet="${blk.facet}")`, text: blk.body ?? blk.title ?? blk.id };
  }
  if (target.kind === 'tableRow') {
    const blk = (spec.blocks ?? []).find((b) => b.id === target.blockId);
    const row = blk?.rows?.find((r) => r.id === target.id);
    if (!blk || !row) return null;
    return { label: `Table row id="${row.id}" in block="${blk.id}"`, text: row.cells.join(' | ') };
  }
  if (target.kind === 'crossAppNode') {
    const node = (spec.crossAppNodes ?? []).find((n) => n.id === target.id);
    if (!node) return null;
    return { label: `Cross-App node id="${node.id}"`, text: `${node.title}${node.subtitle ? ` — ${node.subtitle}` : ''}` };
  }
  if (target.kind === 'archNode') {
    const node = spec.archNodes.find((n) => n.id === target.id);
    if (!node) return null;
    return { label: `Architecture node id="${node.id}"`, text: `${node.title}${node.subtitle ? ` — ${node.subtitle}` : ''}` };
  }
  for (const ent of spec.entities) {
    const f = ent.fields.find((x) => x.id === target.id);
    if (f) return { label: `Entity "${ent.name}" field id="${f.id}"`, text: `${f.name}: ${f.type}` };
  }
  return null;
}

async function fetchBlueprintSpec(
  workspacePath: string,
  taskId: string,
  taskTitle: string,
  summaryHint: string | undefined,
): Promise<LivingSpec | null> {
  try {
    return await studio().workbenchGetSpec({
      workspacePath,
      taskId,
      taskTitle,
      ...(summaryHint ? { summaryHint } : {}),
    });
  } catch {
    return null;
  }
}

async function saveBlueprintSpec(workspacePath: string, spec: LivingSpec): Promise<LivingSpec | null> {
  try {
    return await studio().workbenchSaveSpec({ workspacePath, spec });
  } catch {
    return null;
  }
}

export function BuildBlueprintStudio({
  onStartProduction,
}: {
  onStartProduction: () => void;
}): React.JSX.Element {
  const profile = useWorkbenchStore((s) => s.profile);
  const activeTask = profile?.tasks?.find((t) => t.id === profile.activeTaskId) ?? profile?.tasks?.[0];
  const workspacePath = profile?.workspacePath ?? '';
  const taskId = activeTask?.id ?? 'task-default';
  const taskTitle = activeTask?.title ?? 'Main Task';
  const requirementSummary = profile?.requirementSummary;
  const scopeKey = `${workspacePath}::${taskId}`;

  const [spec, setSpec] = useState<LivingSpec | null>(null);
  const [activeFacet, setActiveFacet] = useState<BlueprintFacet>('all');
  const [markup, setMarkup] = useState<ActiveMarkup | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const toastRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentScopeRef = useRef(scopeKey);
  const lastSavedSpecRef = useRef<LivingSpec | null>(null);
  const saveSeqRef = useRef(0);
  const approvingRef = useRef(false);

  useEffect(() => {
    currentScopeRef.current = scopeKey;
    lastSavedSpecRef.current = null;
    saveSeqRef.current += 1;
    approvingRef.current = false;
    setIsSaving(false);
    return () => {
      currentScopeRef.current = '';
    };
  }, [scopeKey]);

  useEffect(() => {
    return () => {
      if (toastRef.current) {
        clearTimeout(toastRef.current);
        toastRef.current = null;
      }
    };
  }, []);

  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastRef.current) clearTimeout(toastRef.current);
    toastRef.current = setTimeout(() => setToast(null), 2400);
  }, []);

  const loadSpec = useCallback(async () => {
    if (!workspacePath) return;
    const expectedScope = scopeKey;
    const loaded = await fetchBlueprintSpec(workspacePath, taskId, taskTitle, requirementSummary);
    if (loaded && currentScopeRef.current === expectedScope) {
      const normalized = withBlueprintDefaults(loaded);
      lastSavedSpecRef.current = normalized;
      setSpec(normalized);
    }
  }, [workspacePath, taskId, taskTitle, requirementSummary, scopeKey]);

  useEffect(() => {
    if (!workspacePath) return;
    let cancelled = false;
    const expectedScope = scopeKey;
    void fetchBlueprintSpec(workspacePath, taskId, taskTitle, requirementSummary).then((loaded) => {
      if (!cancelled && loaded && currentScopeRef.current === expectedScope) {
        const normalized = withBlueprintDefaults(loaded);
        lastSavedSpecRef.current = normalized;
        setSpec(normalized);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [workspacePath, taskId, taskTitle, requirementSummary, scopeKey]);

  useEffect(() => {
    if (!workspacePath) return;
    const offCode = studio().onCodeWritten(() => {
      void loadSpec();
    });
    const offSpec = studio().onSpecChanged((ev) => {
      if (ev.workspacePath === workspacePath && (!ev.taskId || ev.taskId === taskId)) {
        void loadSpec();
      }
    });
    return () => {
      offCode();
      offSpec();
    };
  }, [workspacePath, taskId, loadSpec]);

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
    async (next: LivingSpec): Promise<BlueprintPersistResult> => {
      if (!workspacePath) {
        flashToast('No active workspace — blueprint was not saved.');
        return { ok: false, reason: 'no-workspace' };
      }
      const expectedScope = scopeKey;
      const seq = saveSeqRef.current + 1;
      saveSeqRef.current = seq;
      const fallback = lastSavedSpecRef.current;
      setSpec(next);
      setIsSaving(true);
      const saved = await saveBlueprintSpec(workspacePath, next);
      if (currentScopeRef.current !== expectedScope) {
        return { ok: false, reason: 'stale' };
      }
      if (seq !== saveSeqRef.current) {
        return { ok: false, reason: 'stale' };
      }
      setIsSaving(false);
      if (!saved) {
        if (fallback) {
          setSpec(fallback);
        }
        flashToast('Failed to persist blueprint. Changes were reverted.');
        return { ok: false, reason: 'failed' };
      }
      const normalized = withBlueprintDefaults(saved);
      lastSavedSpecRef.current = normalized;
      setSpec(normalized);
      return { ok: true, saved: normalized };
    },
    [workspacePath, scopeKey, flashToast],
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

  const handleSelectOption = async (decisionId: string, optionId: string) => {
    if (!spec) return;
    const next: LivingSpec = {
      ...spec,
      techDecisions: (spec.techDecisions ?? []).map((d) =>
        d.id === decisionId ? { ...d, selectedOptionId: optionId, locked: true, struck: false } : d,
      ),
    };
    const res = await persist(next);
    if (res.ok) {
      flashToast('Technical decision locked.');
    }
  };

  const handleLockAllRecommended = async () => {
    if (!spec) return;
    const locked = applyRecommendedDecisionLocks(spec.techDecisions ?? []);
    if (locked.count === 0) return;
    const res = await persist({ ...spec, techDecisions: locked.nextDecisions });
    if (res.ok) {
      flashToast(`Locked ${locked.count} recommended decision${locked.count === 1 ? '' : 's'}.`);
    }
  };

  const handleActivateSec = async () => {
    if (!spec) return;
    if (spec.activeFacets.includes('sec')) {
      setActiveFacet('sec');
      return;
    }
    setActiveFacet('sec');
    const res = await persist({
      ...spec,
      activeFacets: [...spec.activeFacets, 'sec'],
    });
    if (!res.ok) return;
    dispatchBlueprintPrompt(
      `Inspect the files in this workspace and call save_living_spec (taskId: "${taskId}") to populate accurate security & reliability guardrails (facet: "sec") matching the actual codebase.`,
    );
    flashToast('Requesting AI to populate Security & Reliability guardrails.');
  };

  const handleScanWorkspaceWithAi = () => {
    dispatchBlueprintPrompt(
      'Inspect the files in this workspace and call save_living_spec to populate an accurate Technical Blueprint (technical decisions, module boundaries, cross-app flows if any, and data entities) matching the actual codebase.',
    );
    flashToast('Scanning workspace with AI — watch the chat panel for updates.');
  };

  const handleRefineWithAi = () => {
    if (!spec) return;
    dispatchBlueprintPrompt(
      [
        `Review and refine the Technical Blueprint for "${spec.title}" (taskId: "${taskId}", v1.${spec.version}) and persist updates via save_living_spec:`,
        '- Inspect actual files, runtime boundaries, and module layout in this workspace.',
        '- Populate or refine concrete technical decisions, architecture nodes, and data entities.',
      ].join('\n'),
    );
    flashToast('Sent blueprint review request to Project Chat.');
  };

  const handleApproveAndStart = async () => {
    if (!spec || approvingRef.current) return;
    const expectedScope = scopeKey;
    approvingRef.current = true;
    await executeBlueprintApprove({
      spec,
      persist,
      isCurrentScope: () => currentScopeRef.current === expectedScope,
      onStartProduction,
      dispatchPrompt: dispatchBlueprintPrompt,
    }).catch(() => undefined);
    if (currentScopeRef.current === expectedScope) {
      approvingRef.current = false;
    }
  };

  const decisions = spec?.techDecisions ?? [];
  const { activeTotal: activeDecisionsCount, lockedCount: lockedDecisionsCount, allActiveLocked: allDecisionsLocked } =
    countDecisionProgress(decisions);
  const eligibleRecommendedCount = eligibleRecommendedDecisions(decisions).length;
  const archItems = spec?.items.filter((i) => i.facet === 'arch') ?? [];
  const dataItems = spec?.items.filter((i) => i.facet === 'data') ?? [];
  const secItems = spec?.items.filter((i) => i.facet === 'sec') ?? [];
  const contractTables = useMemo(
    () => (spec?.blocks ?? []).filter((b) => b.facet === 'crossapp' && b.kind === 'table'),
    [spec],
  );
  const moduleTables = useMemo(
    () => (spec?.blocks ?? []).filter((b) => b.facet === 'arch' && b.kind === 'table'),
    [spec],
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
            <span>{lockedDecisionsCount} / {activeDecisionsCount} decisions locked</span>
          </span>
        </div>
        <div className="wb-spec-top-actions">
          <button
            type="button"
            className="wb-btn-secondary"
            style={{ height: 28, padding: '0 10px', fontSize: 11.5, gap: 5 }}
            onClick={handleScanWorkspaceWithAi}
          >
            <GlyphSparkles mode="raw" size={13} color="inherit" />
            <span>Scan Workspace with AI</span>
          </button>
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
              disabled={isSaving}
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
                onClick={() => void handleActivateSec()}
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
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    {eligibleRecommendedCount > 0 && (
                      <button
                        type="button"
                        className="wb-btn-secondary"
                        style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                        data-testid="bp-lock-all-recommended"
                        disabled={isSaving}
                        onClick={() => void handleLockAllRecommended()}
                      >
                        Lock All Recommended ({eligibleRecommendedCount})
                      </button>
                    )}
                  </div>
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
                          className="wb-btn-secondary"
                          style={{ height: 22, padding: '0 8px', fontSize: 10.5 }}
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
                              onClick={() => void handleSelectOption(dec.id, opt.id)}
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
                        role="button"
                        tabIndex={0}
                        className="wb-spec-item"
                        data-struck={item.struck ? 'true' : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                          }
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
                        role="button"
                        tabIndex={0}
                        className="wb-spec-item"
                        data-struck={item.struck ? 'true' : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                          }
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
                      role="button"
                      tabIndex={0}
                      className="wb-spec-item"
                      data-struck={item.struck ? 'true' : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
                        }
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
                const described = describeBlueprintTarget(spec, markup.target);
                setMarkup(null);
                if (!described) return;
                dispatchBlueprintPrompt(
                  `Evaluate this Technical Blueprint item against the workspace codebase (taskId: "${taskId}"):\n- Target: ${described.label}\n- Statement: "${described.text}"\n\nCall save_living_spec to update its aiAnswer (and answer) field with a concise assessment.`,
                );
                flashToast('Sent inline question to AI chat.');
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
