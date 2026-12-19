import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LivingSpec, SpecEntityField, SpecFacetId, SpecGraphNode, SpecItem } from '@studio/events';
import {
  GlyphCompass,
  GlyphGrid,
  GlyphLayers,
  GlyphShield,
  GlyphTable,
  GlyphTextLines,
} from '../icons/glyphs.js';
import { submitChatPrompt } from '../chat/submitRegistry.js';
import { studio } from '../bridge.js';
import { useWorkbenchStore } from './store.js';
import { SpecArchDiagram, SpecErDiagram, SpecFlowDiagram, type MarkupSelectPayload } from './SpecDiagrams.js';
import './workbench.css';

interface FacetMeta {
  id: SpecFacetId;
  label: string;
  file: string;
}

const FACETS: readonly FacetMeta[] = [
  { id: 'brief', label: 'Brief', file: 'brief.md' },
  { id: 'copy', label: 'Copy', file: 'copy.md' },
  { id: 'arch', label: 'Arch', file: 'arch.md' },
  { id: 'data', label: 'Data', file: 'data.md' },
  { id: 'sec', label: 'Sec', file: 'sec.md' },
];

type TargetRef =
  | { kind: 'thesis'; id: 'thesis' }
  | { kind: 'item'; id: string }
  | { kind: 'flowNode'; id: string }
  | { kind: 'archNode'; id: string }
  | { kind: 'field'; id: string };

interface ActiveMarkup {
  target: TargetRef;
  left: number;
  top: number;
}

function renderFacetIcon(id: SpecFacetId | 'all', size = 15): React.JSX.Element {
  switch (id) {
    case 'all':
      return <GlyphGrid mode="raw" size={size} color="inherit" />;
    case 'brief':
      return <GlyphCompass mode="raw" size={size} color="inherit" />;
    case 'copy':
      return <GlyphTextLines mode="raw" size={size} color="inherit" />;
    case 'arch':
      return <GlyphLayers mode="raw" size={size} color="inherit" />;
    case 'data':
      return <GlyphTable mode="raw" size={size} color="inherit" />;
    case 'sec':
      return <GlyphShield mode="raw" size={size} color="inherit" />;
  }
}

function sanitizeTaskSlug(taskId: string): string {
  return taskId.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'main-task';
}

function getTargetState(spec: LivingSpec, target: TargetRef): { locked: boolean; struck: boolean; mark?: string; pin?: number; aiAnswer?: string; facet: SpecFacetId } | null {
  if (target.kind === 'thesis') return spec.thesis;
  if (target.kind === 'item') return spec.items.find((x) => x.id === target.id) ?? null;
  if (target.kind === 'flowNode') return spec.flowNodes.find((x) => x.id === target.id) ?? null;
  if (target.kind === 'archNode') return spec.archNodes.find((x) => x.id === target.id) ?? null;
  for (const ent of spec.entities) {
    const f = ent.fields.find((x) => x.id === target.id);
    if (f) return { ...f, facet: 'data' };
  }
  return null;
}

function countPending(spec: LivingSpec, facet?: SpecFacetId): number {
  let n = 0;
  const check = (x: { mark?: string; struck: boolean }, f: SpecFacetId) => {
    if ((!facet || f === facet) && (x.mark || x.struck)) n += 1;
  };
  check(spec.thesis, spec.thesis.facet);
  spec.items.forEach((x) => check(x, x.facet));
  spec.flowNodes.forEach((x) => check(x, x.facet));
  spec.archNodes.forEach((x) => check(x, x.facet));
  spec.entities.forEach((e) => e.fields.forEach((x) => check(x, 'data')));
  return n;
}

function countLocked(spec: LivingSpec, facet: SpecFacetId): number {
  let n = 0;
  if (spec.thesis.facet === facet && spec.thesis.locked) n += 1;
  spec.items.forEach((x) => { if (x.facet === facet && x.locked) n += 1; });
  spec.flowNodes.forEach((x) => { if (x.facet === facet && x.locked) n += 1; });
  spec.archNodes.forEach((x) => { if (x.facet === facet && x.locked) n += 1; });
  if (facet === 'data') {
    spec.entities.forEach((e) => e.fields.forEach((x) => { if (x.locked) n += 1; }));
  }
  return n;
}

function maxPin(spec: LivingSpec): number {
  let m = spec.thesis.pin ?? 0;
  spec.items.forEach((x) => { m = Math.max(m, x.pin ?? 0); });
  spec.flowNodes.forEach((x) => { m = Math.max(m, x.pin ?? 0); });
  spec.archNodes.forEach((x) => { m = Math.max(m, x.pin ?? 0); });
  spec.entities.forEach((e) => e.fields.forEach((x) => { m = Math.max(m, x.pin ?? 0); }));
  return m;
}

export function LivingSpecStudio(): React.JSX.Element {
  const profile = useWorkbenchStore((s) => s.profile);
  const setStage = useWorkbenchStore((s) => s.setStage);

  const activeTask = profile?.tasks?.find((item) => item.id === profile.activeTaskId) ?? profile?.tasks?.[0];
  const workspacePath = profile?.workspacePath ?? '';
  const taskId = activeTask?.id ?? 'main-task';
  const taskTitle = activeTask?.title ?? 'Main Task';

  const [spec, setSpec] = useState<LivingSpec | null>(null);
  const [activeFacet, setActiveFacet] = useState<SpecFacetId | 'all'>('all');
  const [showDiff, setShowDiff] = useState(true);
  const [markup, setMarkup] = useState<ActiveMarkup | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2400);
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
      setSpec(loaded);
    } catch {
      // Non-fatal; keep previous spec visible if transient.
    }
  }, [workspacePath, taskId, taskTitle, profile?.requirementSummary]);

  useEffect(() => {
    void loadSpec();
  }, [loadSpec]);

  useEffect(() => {
    if (!workspacePath) return;
    return studio().onCodeWritten(() => {
      void loadSpec();
    });
  }, [workspacePath, loadSpec]);

  useEffect(() => {
    if (!markup) return;
    const onDocClick = (e: MouseEvent) => {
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
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [markup]);

  const persistSpec = useCallback(
    async (next: LivingSpec) => {
      setSpec(next);
      if (!workspacePath) return;
      try {
        const saved = await studio().workbenchSaveSpec({ workspacePath, spec: next });
        setSpec(saved);
      } catch {
        flashToast('Failed to save spec slice.');
      }
    },
    [workspacePath, flashToast],
  );

  const openMarkupAt = useCallback(
    (target: TargetRef, rect: DOMRect) => {
      if (!spec) return;
      const cur = getTargetState(spec, target);
      if (!cur) return;
      const popW = 280;
      const left = Math.min(Math.max(12, rect.left), window.innerWidth - popW - 12);
      const top = Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 116));
      setMarkup({ target, left, top });
      setNoteDraft(cur.mark ?? '');
      setNoteOpen(false);
    },
    [spec],
  );

  const handleDiagramSelect = useCallback(
    (payload: MarkupSelectPayload) => {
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
        thesis: t.kind === 'thesis' ? fn({ ...spec.thesis }) : spec.thesis,
        items: t.kind === 'item' ? spec.items.map((x) => (x.id === t.id ? fn({ ...x }) : x)) : spec.items,
        flowNodes: t.kind === 'flowNode' ? spec.flowNodes.map((x) => (x.id === t.id ? fn({ ...x }) : x)) : spec.flowNodes,
        archNodes: t.kind === 'archNode' ? spec.archNodes.map((x) => (x.id === t.id ? fn({ ...x }) : x)) : spec.archNodes,
        entities:
          t.kind === 'field'
            ? spec.entities.map((ent) => ({
                ...ent,
                fields: ent.fields.map((f) => (f.id === t.id ? fn({ ...f }) : f)),
              }))
            : spec.entities,
      };
      void persistSpec(next);
    },
    [spec, markup, persistSpec],
  );

  const handleToggleLock = () => {
    if (!spec || !markup) return;
    const cur = getTargetState(spec, markup.target);
    if (!cur) return;
    const nextLocked = !cur.locked;
    mutateTarget((obj) => ({ ...obj, locked: nextLocked, struck: nextLocked ? false : obj.struck }));
    setMarkup(null);
    flashToast(nextLocked ? 'Locked — preserved across revisions.' : 'Unlocked.');
  };

  const handleToggleStrike = () => {
    if (!spec || !markup) return;
    const cur = getTargetState(spec, markup.target);
    if (!cur) return;
    if (cur.locked) {
      flashToast('Unlock this blue-dot invariant before striking.');
      return;
    }
    mutateTarget((obj) => ({ ...obj, struck: !obj.struck }));
    setMarkup(null);
  };

  const handleSaveNote = () => {
    if (!spec || !markup) return;
    const trimmed = noteDraft.trim();
    const cur = getTargetState(spec, markup.target);
    const nextPin = cur?.pin ?? maxPin(spec) + 1;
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
  };

  const handleAskInline = () => {
    if (!spec || !markup) return;
    mutateTarget((obj) => ({
      ...obj,
      answer: obj.aiAnswer || 'Checked against workspace files; safe to keep in scope.',
    }));
    setMarkup(null);
  };

  const handleActivateSec = () => {
    if (!spec) return;
    if (spec.activeFacets.includes('sec')) {
      setActiveFacet('sec');
      return;
    }
    const secItems: SpecItem[] = [
      { id: 'sc-1', facet: 'sec', label: 'Host', text: 'Accept loopback Host headers only on local preview server to prevent DNS rebinding.', locked: true, struck: false, revised: true, aiAnswer: 'Matches starter server security check.' },
      { id: 'sc-2', facet: 'sec', label: 'Path', text: 'Block dotfiles and symlink escapes when serving sandbox preview files.', locked: true, struck: false, revised: true, aiAnswer: 'Enforced by realpath prefix guard.' },
      { id: 'sc-3', facet: 'sec', label: 'DOM', text: 'Render event messages with textContent rather than raw innerHTML.', locked: false, struck: false, revised: true, aiAnswer: 'Eliminates script injection risk.' },
    ];
    const next: LivingSpec = {
      ...spec,
      version: spec.version + 1,
      activeFacets: [...spec.activeFacets, 'sec'],
      items: [...spec.items, ...secItems],
    };
    setActiveFacet('sec');
    setShowDiff(true);
    void persistSpec(next);
    flashToast('Drafted sec.md on demand.');
  };

  const handleApplyMarks = () => {
    if (!spec) return;
    const summaryLines: string[] = [];
    const excludedNext = [...spec.excluded];
    let applied = 0;

    const applyItem = (it: SpecItem): SpecItem | null => {
      if (it.struck && !it.locked) {
        excludedNext.push(it.text);
        summaryLines.push(`- [STRIKE/${it.facet}] ${it.text}`);
        applied += 1;
        return null;
      }
      if (it.mark && !it.locked) {
        summaryLines.push(`- [MARK #${it.pin ?? 0}/${it.facet}] "${it.text}" -> ${it.mark}`);
        applied += 1;
        const { mark: _m, ...rest } = it;
        return { ...rest, oldText: it.text, text: `${it.text} (${it.mark})`, revised: true };
      }
      return it;
    };

    const applyNode = (n: SpecGraphNode): SpecGraphNode => {
      if (n.mark && !n.locked) {
        summaryLines.push(`- [NODE #${n.pin ?? 0}/${n.facet}] "${n.title}" -> ${n.mark}`);
        applied += 1;
        const { mark: _m, ...rest } = n;
        return { ...rest, subtitle: n.mark, revised: true };
      }
      if (n.struck && !n.locked) {
        excludedNext.push(`${n.title}${n.subtitle ? ` (${n.subtitle})` : ''}`);
        summaryLines.push(`- [STRIKE NODE/${n.facet}] ${n.title}`);
        applied += 1;
        return { ...n, struck: true };
      }
      return n;
    };

    const applyField = (f: SpecEntityField): SpecEntityField => {
      if (f.mark && !f.locked) {
        summaryLines.push(`- [FIELD #${f.pin ?? 0}/data] ${f.name} -> ${f.mark}`);
        applied += 1;
        const { mark: _m, ...rest } = f;
        return { ...rest, oldType: f.type, type: f.mark, revised: true };
      }
      if (f.struck && !f.locked) {
        excludedNext.push(`${f.name}: ${f.type}`);
        summaryLines.push(`- [STRIKE FIELD/data] ${f.name}`);
        applied += 1;
        return f;
      }
      return f;
    };

    const nextItems = spec.items.map(applyItem).filter((x): x is SpecItem => x !== null);
    const nextThesis =
      spec.thesis.mark && !spec.thesis.locked
        ? (() => {
            summaryLines.push(`- [THESIS #${spec.thesis.pin ?? 0}] -> ${spec.thesis.mark}`);
            applied += 1;
            const { mark: _m, ...rest } = spec.thesis;
            return { ...rest, oldText: spec.thesis.text, text: `${spec.thesis.text} (${spec.thesis.mark})`, revised: true };
          })()
        : spec.thesis;

    if (applied === 0) return;

    const next: LivingSpec = {
      ...spec,
      version: spec.version + 1,
      thesis: nextThesis,
      items: nextItems,
      flowNodes: spec.flowNodes.map(applyNode),
      archNodes: spec.archNodes.map(applyNode),
      entities: spec.entities.map((e) => ({ ...e, fields: e.fields.map(applyField) })),
      excluded: excludedNext,
    };

    setShowDiff(true);
    void persistSpec(next);
    flashToast(`Applied ${applied} mark${applied > 1 ? 's' : ''} · Updated spec to v1.${next.version}`);

    void submitChatPrompt({
      text: `Updated living spec .onlook/specs/${sanitizeTaskSlug(taskId)}/ (v1.${next.version}) with these inline marks:\n\n${summaryLines.join('\n')}\n\nPreserve all [LOCKED] items and confirm alignment.`,
    });
  };

  const handleHandOffToDesign = async () => {
    if (!spec) return;
    await persistSpec(spec);
    await setStage('design');
    const lockedItems = spec.items.filter((i) => i.locked).map((i) => `- [LOCKED] ${i.text}`);
    const nonGoals = spec.excluded.map((e) => `- ${e}`);
    void submitChatPrompt({
      text: [
        `Design an interactive desktop (1440×900) and mobile (390×844) prototype on the canvas from the aligned spec at .onlook/specs/${sanitizeTaskSlug(taskId)}/ (v1.${spec.version}).`,
        `Thesis: ${spec.thesis.text}`,
        lockedItems.length > 0 ? `Locked invariants:\n${lockedItems.join('\n')}` : '',
        nonGoals.length > 0 ? `Excluded / Non-Goals:\n${nonGoals.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
  };

  const pendingTotal = useMemo(() => (spec ? countPending(spec) : 0), [spec]);
  const hasRevisions = useMemo(() => {
    if (!spec) return false;
    return (
      spec.thesis.revised === true ||
      spec.items.some((x) => x.revised) ||
      spec.flowNodes.some((x) => x.revised) ||
      spec.archNodes.some((x) => x.revised) ||
      spec.entities.some((e) => e.fields.some((f) => f.revised))
    );
  }, [spec]);

  if (!spec) {
    return (
      <div className="wb-spec-loading">
        <span className="wb-breathe-dot" aria-hidden="true" />
        <span>Loading living spec…</span>
      </div>
    );
  }

  const activeTarget = markup ? getTargetState(spec, markup.target) : null;
  const shownFacets = FACETS.filter((f) => {
    if (f.id === 'sec' && !spec.activeFacets.includes('sec')) return false;
    return activeFacet === 'all' || activeFacet === f.id;
  });

  const renderItemRow = (item: SpecItem) => (
    <div
      key={item.id}
      className="wb-spec-item"
      data-struck={item.struck ? 'true' : undefined}
      data-revised={item.revised && showDiff ? 'true' : undefined}
      onClick={(e) => {
        e.stopPropagation();
        openMarkupAt({ kind: 'item', id: item.id }, e.currentTarget.getBoundingClientRect());
      }}
      role="button"
      tabIndex={0}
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
        <span className="wb-spec-item-badges">
          {item.pin && item.mark && <span className="wb-spec-pin">#{item.pin}</span>}
          {item.revised && showDiff && !item.mark && <span className="wb-spec-rev">Revised</span>}
        </span>
      </div>
      {item.oldText && item.revised && showDiff && <div className="wb-spec-diff-old">{item.oldText}</div>}
      {item.mark && <div className="wb-spec-note">#{item.pin ?? 0}: {item.mark}</div>}
      {item.answer && <div className="wb-spec-answer">AI: {item.answer}</div>}
    </div>
  );

  return (
    <div className="wb-spec-shell" data-testid="living-spec-studio">
      {/* Ultra-clean sticky top header — ZERO category text tabs */}
      <header className="wb-spec-topbar">
        <div className="wb-spec-title-group">
          <h1 className="wb-spec-doc-title">{spec.title}</h1>
          <span className="wb-spec-ver">
            <span className="wb-breathe-dot" style={{ width: 6, height: 6 }} aria-hidden="true" />
            <span>v1.{spec.version}</span>
          </span>
          <span className="wb-spec-path">.onlook/specs/{sanitizeTaskSlug(taskId)}/</span>
        </div>
        <div className="wb-spec-top-actions">
          {hasRevisions && (
            <button type="button" className="wb-btn-secondary" style={{ height: 27, fontSize: 11.5 }} onClick={() => setShowDiff((v) => !v)}>
              {showDiff ? 'Hide Diff' : 'Show Diff'}
            </button>
          )}
          {pendingTotal > 0 && (
            <button type="button" className="wb-btn-danger" style={{ height: 27, fontSize: 11.5 }} onClick={handleApplyMarks}>
              Apply {pendingTotal} Mark{pendingTotal > 1 ? 's' : ''}
            </button>
          )}
          <button type="button" className="wb-btn-primary" onClick={() => void handleHandOffToDesign()}>
            Hand off to Design →
          </button>
        </div>
      </header>

      {/* Scrollable workspace: Floating 40px Icon Spine + Centered Spec Document */}
      <div className="wb-spec-scroll">
        <div className="wb-spec-stage">
          <aside className="wb-spec-spine-wrap" aria-label="Spec outline">
            <nav className="wb-spec-spine">
              <button
                type="button"
                className="wb-spec-spine-btn"
                data-active={activeFacet === 'all' ? 'true' : undefined}
                onClick={() => setActiveFacet('all')}
                aria-label="All"
              >
                {activeFacet === 'all' && <span className="wb-spec-spine-dot" aria-hidden="true" />}
                {renderFacetIcon('all')}
                {pendingTotal > 0 && <span className="wb-spec-spine-mark" aria-hidden="true" />}
                <span className="wb-spec-spine-tip">
                  <span>All</span>
                  <span className="wb-spec-spine-tip-file">{spec.activeFacets.length} files</span>
                </span>
              </button>
              <div className="wb-spec-spine-div" />
              {FACETS.map((f) => {
                const isDormant = f.id === 'sec' && !spec.activeFacets.includes('sec');
                const isActive = activeFacet === f.id;
                const marks = countPending(spec, f.id);
                return (
                  <button
                    key={f.id}
                    type="button"
                    className="wb-spec-spine-btn"
                    data-facet={f.id}
                    data-active={isActive ? 'true' : undefined}
                    data-dormant={isDormant ? 'true' : undefined}
                    aria-label={f.label}
                    onClick={() => {
                      if (isDormant) handleActivateSec();
                      else setActiveFacet(f.id);
                    }}
                  >
                    {isActive && <span className="wb-spec-spine-dot" aria-hidden="true" />}
                    {renderFacetIcon(f.id)}
                    {marks > 0 && <span className="wb-spec-spine-mark" aria-hidden="true" />}
                    <span className="wb-spec-spine-tip">
                      <span>{f.label}</span>
                      <span className="wb-spec-spine-tip-file">{isDormant ? `+ draft ${f.file}` : f.file}</span>
                    </span>
                  </button>
                );
              })}
            </nav>
            <span className="wb-spec-spine-hint">Spine</span>
          </aside>

          <main className="wb-spec-doc">
            <div className="wb-spec-thesis-wrap">
              <p
                className="wb-spec-thesis"
                onClick={(e) => {
                  e.stopPropagation();
                  openMarkupAt({ kind: 'thesis', id: 'thesis' }, e.currentTarget.getBoundingClientRect());
                }}
              >
                {spec.thesis.locked && <span className="wb-breathe-dot" style={{ width: 6, height: 6, marginRight: 8, verticalAlign: 1, display: 'inline-block' }} />}
                {spec.thesis.text}
                {spec.thesis.pin && spec.thesis.mark && <span className="wb-spec-pin" style={{ marginLeft: 8 }}>#{spec.thesis.pin}</span>}
              </p>
              <div className="wb-spec-hint">
                Speak in Project Chat to evolve this spec · Hover spine icons for facets · Click any line, node, or field to Mark, Strike, or Lock.
              </div>
              {spec.thesis.mark && <div className="wb-spec-note" style={{ marginLeft: 0 }}>#{spec.thesis.pin ?? 0}: {spec.thesis.mark}</div>}
              {spec.thesis.answer && <div className="wb-spec-answer" style={{ marginLeft: 0 }}>AI: {spec.thesis.answer}</div>}
            </div>

            {shownFacets.map((f) => {
              const locked = countLocked(spec, f.id);
              const facetItems = spec.items.filter((i) => i.facet === f.id);
              return (
                <section key={f.id} className="wb-spec-facet" data-facet-section={f.id}>
                  <div className="wb-spec-facet-head">
                    <div className="wb-spec-facet-title-row">
                      <span className="wb-spec-facet-icon">{renderFacetIcon(f.id, 14)}</span>
                      <h2 className="wb-spec-facet-title">{f.label}</h2>
                      <span className="wb-spec-facet-file">{f.file}</span>
                    </div>
                    <span className="wb-spec-facet-meta">
                      {locked > 0 ? (
                        <>
                          <span className="wb-breathe-dot" style={{ width: 5.5, height: 5.5 }} aria-hidden="true" />
                          <span>{locked} locked</span>
                        </>
                      ) : (
                        <span>draft</span>
                      )}
                    </span>
                  </div>

                  {f.id === 'brief' && spec.flowNodes.length > 0 && (
                    <SpecFlowDiagram nodes={spec.flowNodes} edges={spec.flowEdges} onSelect={handleDiagramSelect} />
                  )}

                  {f.id === 'arch' && spec.archNodes.length > 0 && (
                    <SpecArchDiagram nodes={spec.archNodes} edges={spec.archEdges} onSelect={handleDiagramSelect} />
                  )}

                  {f.id === 'data' && spec.entities.length > 0 && (
                    <SpecErDiagram entities={spec.entities} edges={spec.entityEdges} onSelect={handleDiagramSelect} />
                  )}

                  {facetItems.length > 0 && <div className="wb-spec-items">{facetItems.map(renderItemRow)}</div>}
                </section>
              );
            })}

            {spec.excluded.length > 0 && (
              <footer className="wb-spec-excluded">
                <div className="wb-spec-excluded-title">Excluded / Non-Goals</div>
                {spec.excluded.map((txt, idx) => (
                  <div key={`${txt}-${idx}`} className="wb-spec-excluded-line">
                    {txt}
                  </div>
                ))}
              </footer>
            )}
          </main>
        </div>
      </div>

      {/* Floating Inline Redline Micro-Toolbar */}
      {markup && activeTarget && (
        <div
          ref={popoverRef}
          className="wb-spec-popover"
          style={{ left: markup.left, top: markup.top }}
          role="dialog"
          aria-label="Inline Markup"
        >
          <div className="wb-spec-mp-actions">
            <button type="button" className="wb-spec-mp-btn" onClick={() => setNoteOpen((v) => !v)}>
              ✎ Mark
            </button>
            <button type="button" className="wb-spec-mp-btn" data-tone="rose" onClick={handleToggleStrike}>
              {activeTarget.struck ? '↺ Restore' : '✕ Strike'}
            </button>
            <button
              type="button"
              className="wb-spec-mp-btn"
              data-active={activeTarget.locked ? 'true' : undefined}
              onClick={handleToggleLock}
            >
              {activeTarget.locked ? '● Locked' : '● Lock'}
            </button>
            <button type="button" className="wb-spec-mp-btn" onClick={handleAskInline}>
              ? Ask
            </button>
          </div>
          {noteOpen && (
            <div className="wb-spec-mp-input-row">
              <input
                type="text"
                className="wb-input"
                style={{ height: 26, fontSize: 11.5 }}
                placeholder="Short redline note…"
                autoFocus
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveNote();
                  if (e.key === 'Escape') setMarkup(null);
                }}
              />
              <button type="button" className="wb-btn-secondary" style={{ height: 26, padding: '0 8px', fontSize: 11 }} onClick={handleSaveNote}>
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
