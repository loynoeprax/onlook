import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LivingSpec, SpecDocBlock, SpecFacetId, SpecItem } from '@studio/events';
import {
  GlyphChevronDown,
  GlyphCompass,
  GlyphDiff,
  GlyphGrid,
  GlyphLayers,
  GlyphShield,
  GlyphSparkles,
  GlyphStageDesign,
  GlyphTable,
  GlyphTextLines,
} from '../icons/glyphs.js';
import { studio } from '../bridge.js';
import { useProductionStore } from './productionStore.js';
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
];

type TargetRef =
  | { kind: 'thesis'; id: 'thesis' }
  | { kind: 'item'; id: string }
  | { kind: 'block'; id: string }
  | { kind: 'tableRow'; blockId: string; id: string }
  | { kind: 'flowNode'; id: string }
  | { kind: 'archNode'; id: string }
  | { kind: 'field'; id: string };

/** Safe React inline formatter for **bold** and `code` tokens (no HTML injection). */
function renderInlineRichText(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx} className="wb-spec-inline-bold">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={idx} className="wb-spec-inline-code">{part.slice(1, -1)}</code>;
    }
    return <span key={idx}>{part}</span>;
  });
}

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
    case 'crossapp':
      return <GlyphLayers mode="raw" size={size} color="inherit" />;
  }
}

function sanitizeTaskSlug(taskId: string): string {
  return taskId.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'task-default';
}

function dispatchLivingSpecPrompt(prompt: string): void {
  window.dispatchEvent(
    new CustomEvent('seaotter:send-chat-prompt', {
      detail: { prompt },
    }),
  );
}

function describeSpecTarget(
  spec: LivingSpec,
  target: TargetRef,
): { label: string; text: string } | null {
  if (target.kind === 'thesis') {
    return { label: 'Thesis (id="thesis")', text: spec.thesis.text };
  }
  if (target.kind === 'item') {
    const item = spec.items.find((x) => x.id === target.id);
    if (!item) return null;
    return {
      label: `Item id="${item.id}" (facet="${item.facet}"${item.label ? `, label="${item.label}"` : ''})`,
      text: item.text,
    };
  }
  if (target.kind === 'block') {
    const blk = (spec.blocks ?? []).find((x) => x.id === target.id);
    if (!blk) return null;
    return {
      label: `Block id="${blk.id}" (facet="${blk.facet}", kind="${blk.kind}")`,
      text: blk.body?.trim() || blk.title?.trim() || blk.id,
    };
  }
  if (target.kind === 'tableRow') {
    const blk = (spec.blocks ?? []).find((x) => x.id === target.blockId);
    const row = blk?.rows?.find((r) => r.id === target.id);
    if (!blk || !row) return null;
    return {
      label: `Table row id="${row.id}" in block id="${blk.id}" (facet="${blk.facet}")`,
      text: row.cells.join(' | '),
    };
  }
  if (target.kind === 'flowNode') {
    const node = spec.flowNodes.find((x) => x.id === target.id);
    if (!node) return null;
    return {
      label: `Flow node id="${node.id}"`,
      text: `${node.title}${node.subtitle ? ` — ${node.subtitle}` : ''}`,
    };
  }
  if (target.kind === 'archNode') {
    const node = spec.archNodes.find((x) => x.id === target.id);
    if (!node) return null;
    return {
      label: `Architecture node id="${node.id}"`,
      text: `${node.title}${node.subtitle ? ` — ${node.subtitle}` : ''}`,
    };
  }
  for (const ent of spec.entities) {
    const f = ent.fields.find((x) => x.id === target.id);
    if (f) {
      return {
        label: `Entity "${ent.name}" field id="${f.id}"`,
        text: `${f.name}: ${f.type}`,
      };
    }
  }
  return null;
}

function getTargetState(spec: LivingSpec, target: TargetRef): { locked: boolean; struck: boolean; mark?: string; pin?: number; aiAnswer?: string; facet: SpecFacetId } | null {
  if (target.kind === 'thesis') return spec.thesis;
  if (target.kind === 'item') return spec.items.find((x) => x.id === target.id) ?? null;
  if (target.kind === 'block') return (spec.blocks ?? []).find((x) => x.id === target.id) ?? null;
  if (target.kind === 'tableRow') {
    const blk = (spec.blocks ?? []).find((x) => x.id === target.blockId);
    const row = blk?.rows?.find((r) => r.id === target.id);
    return blk && row ? { ...row, facet: blk.facet } : null;
  }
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
  (spec.blocks ?? []).forEach((b) => {
    check(b, b.facet);
    (b.rows ?? []).forEach((r) => check(r, b.facet));
  });
  spec.flowNodes.forEach((x) => check(x, x.facet));
  spec.archNodes.forEach((x) => check(x, x.facet));
  spec.entities.forEach((e) => e.fields.forEach((x) => check(x, 'data')));
  return n;
}

function countFacetEntries(spec: LivingSpec, facet: SpecFacetId): number {
  let n = 0;
  if (spec.thesis.facet === facet && spec.thesis.text.trim().length > 0) n += 1;
  spec.items.forEach((x) => { if (x.facet === facet) n += 1; });
  (spec.blocks ?? []).forEach((b) => { if (b.facet === facet) n += 1; });
  spec.flowNodes.forEach((x) => { if (x.facet === facet) n += 1; });
  spec.archNodes.forEach((x) => { if (x.facet === facet) n += 1; });
  if (facet === 'data') n += spec.entities.length;
  return n;
}

function countLocked(spec: LivingSpec, facet: SpecFacetId): number {
  let n = 0;
  if (spec.thesis.facet === facet && spec.thesis.locked) n += 1;
  spec.items.forEach((x) => { if (x.facet === facet && x.locked) n += 1; });
  (spec.blocks ?? []).forEach((b) => {
    if (b.facet === facet && b.locked) n += 1;
    (b.rows ?? []).forEach((r) => { if (b.facet === facet && r.locked) n += 1; });
  });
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
  (spec.blocks ?? []).forEach((b) => {
    m = Math.max(m, b.pin ?? 0);
    (b.rows ?? []).forEach((r) => { m = Math.max(m, r.pin ?? 0); });
  });
  spec.flowNodes.forEach((x) => { m = Math.max(m, x.pin ?? 0); });
  spec.archNodes.forEach((x) => { m = Math.max(m, x.pin ?? 0); });
  spec.entities.forEach((e) => e.fields.forEach((x) => { m = Math.max(m, x.pin ?? 0); }));
  return m;
}

async function fetchLivingSpec(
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

async function saveLivingSpecSlice(workspacePath: string, spec: LivingSpec): Promise<LivingSpec | null> {
  try {
    return await studio().workbenchSaveSpec({ workspacePath, spec });
  } catch {
    return null;
  }
}

export function LivingSpecStudio(): React.JSX.Element {
  const profile = useWorkbenchStore((s) => s.profile);
  const saveProfile = useWorkbenchStore((s) => s.saveProfile);
  const setStage = useWorkbenchStore((s) => s.setStage);

  const activeTask = profile?.tasks?.find((item) => item.id === profile.activeTaskId) ?? profile?.tasks?.[0];
  const workspacePath = profile?.workspacePath ?? '';
  const taskId = activeTask?.id ?? 'task-default';
  const taskTitle = activeTask?.title ?? 'Main Task';
  const requirementSummary = profile?.requirementSummary;
  const scopeKey = `${workspacePath}::${taskId}`;

  const [spec, setSpec] = useState<LivingSpec | null>(null);
  const [activeFacet, setActiveFacet] = useState<SpecFacetId | 'all'>('all');
  const [showDiff, setShowDiff] = useState(true);
  const [collapsedFacets, setCollapsedFacets] = useState<Record<string, boolean>>({});
  const [expandedBlocks, setExpandedBlocks] = useState<Record<string, boolean>>({});
  const [markup, setMarkup] = useState<ActiveMarkup | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const currentScopeRef = useRef(scopeKey);
  const prodWorkspacePath = useProductionStore((s) => s.workspacePath);
  const prodStreaming = useProductionStore((s) => s.isStreaming);
  const isSpecGenerating = Boolean(workspacePath) && prodWorkspacePath === workspacePath && prodStreaming;
  const isSpecEmpty =
    spec !== null &&
    spec.items.length === 0 &&
    (spec.blocks ?? []).length === 0 &&
    spec.flowNodes.length === 0 &&
    spec.archNodes.length === 0 &&
    spec.entities.length === 0;

  useEffect(() => {
    currentScopeRef.current = scopeKey;
    return () => {
      currentScopeRef.current = '';
    };
  }, [scopeKey]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2400);
  }, []);

  const loadSpec = useCallback(async () => {
    if (!workspacePath) return;
    const expectedScope = scopeKey;
    const loaded = await fetchLivingSpec(workspacePath, taskId, taskTitle, requirementSummary);
    if (loaded && currentScopeRef.current === expectedScope) {
      setSpec(loaded);
    }
  }, [workspacePath, taskId, taskTitle, requirementSummary, scopeKey]);

  useEffect(() => {
    if (!workspacePath) return;
    let cancelled = false;
    const expectedScope = scopeKey;
    void fetchLivingSpec(workspacePath, taskId, taskTitle, requirementSummary).then((loaded) => {
      if (!cancelled && loaded && currentScopeRef.current === expectedScope) {
        setSpec(loaded);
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
      const expectedScope = scopeKey;
      const saved = await saveLivingSpecSlice(workspacePath, next);
      if (currentScopeRef.current !== expectedScope) return;
      if (!saved) {
        flashToast('Failed to save spec slice.');
        return;
      }
      setSpec(saved);
      const summary = saved.thesis.text.trim();
      const currentProfile = useWorkbenchStore.getState().profile;
      if (
        summary &&
        currentProfile?.workspacePath === workspacePath &&
        summary !== (currentProfile.requirementSummary ?? '').trim()
      ) {
        void saveProfile({ requirementSummary: summary });
      }
    },
    [workspacePath, scopeKey, flashToast, saveProfile],
  );

  const openMarkupAt = useCallback(
    (target: TargetRef, rect: DOMRect) => {
      if (!spec) return;
      const cur = getTargetState(spec, target);
      if (!cur) return;
      const popW = 280;
      const left = Math.min(Math.max(12, rect.left), window.innerWidth - popW - 12);
      const aboveTop = rect.top - 48;
      const top = aboveTop >= 60 ? aboveTop : Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 116));
      setMarkup({ target, left, top });
      setNoteDraft(cur.mark ?? '');
      setNoteOpen(false);
    },
    [spec],
  );

  const handleDiagramSelect = useCallback(
    (payload: MarkupSelectPayload) => {
      if (payload.kind === 'crossAppNode') return;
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
        blocks:
          t.kind === 'block'
            ? (spec.blocks ?? []).map((b) => (b.id === t.id ? fn({ ...b }) : b))
            : t.kind === 'tableRow'
              ? (spec.blocks ?? []).map((b) =>
                  b.id === t.blockId
                    ? { ...b, rows: (b.rows ?? []).map((r) => (r.id === t.id ? fn({ ...r }) : r)) }
                    : b,
                )
              : spec.blocks,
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

  const handleScanWorkspaceWithAi = () => {
    dispatchLivingSpecPrompt(
      'Inspect the files in this workspace and call save_living_spec to populate an accurate Living Spec (product brief, UI copy, technical architecture boundaries, and data entities) matching the actual codebase.',
    );
    flashToast('Scanning workspace with AI — watch the chat panel for updates.');
  };

  const handleAskInline = () => {
    if (!spec || !markup) return;
    const described = describeSpecTarget(spec, markup.target);
    setMarkup(null);
    if (!described) return;
    dispatchLivingSpecPrompt(
      `Evaluate this Living Spec item against the workspace files (taskId: "${taskId}"):\n- Target: ${described.label}\n- Text: "${described.text}"\n\nCall save_living_spec to update its aiAnswer (and answer) field with a concise, accurate assessment grounded in the actual codebase.`,
    );
    flashToast('Sent inline question to AI chat.');
  };

  const handleActivateSec = () => {
    if (!spec) return;
    if (spec.activeFacets.includes('sec')) {
      setActiveFacet('sec');
      return;
    }
    const next: LivingSpec = {
      ...spec,
      activeFacets: [...spec.activeFacets, 'sec'],
    };
    setActiveFacet('sec');
    void persistSpec(next);
    dispatchLivingSpecPrompt(
      `Inspect the files in this workspace and call save_living_spec (taskId: "${taskId}") to populate accurate security & reliability rules (facet: "sec") matching the actual codebase.`,
    );
    flashToast('Requesting AI to populate security rules from workspace.');
  };

  const handleApplyMarks = () => {
    if (!spec) return;
    const revisionLines: string[] = [];

    if (spec.thesis.mark?.trim() && !spec.thesis.locked) {
      revisionLines.push(
        `- #${String(spec.thesis.pin ?? 1)} [thesis id="thesis", facet="${spec.thesis.facet}"] Current: "${spec.thesis.text}" -> Revision note: "${spec.thesis.mark.trim()}"`,
      );
    }

    for (const it of spec.items) {
      if (it.locked) continue;
      if (it.struck) {
        revisionLines.push(
          `- [STRIKE item id="${it.id}", facet="${it.facet}"] Remove item and add to excluded: "${it.text}"`,
        );
      } else if (it.mark?.trim()) {
        revisionLines.push(
          `- #${String(it.pin ?? 0)} [item id="${it.id}", facet="${it.facet}"] Current: "${it.text}" -> Revision note: "${it.mark.trim()}"`,
        );
      }
    }

    for (const b of spec.blocks ?? []) {
      if (!b.locked) {
        if (b.struck) {
          revisionLines.push(
            `- [STRIKE block id="${b.id}", facet="${b.facet}"] Remove block "${b.title ?? b.id}" and add to excluded`,
          );
        } else if (b.mark?.trim()) {
          revisionLines.push(
            `- #${String(b.pin ?? 0)} [block id="${b.id}", facet="${b.facet}"] Current "${b.title ?? b.id}": "${(b.body ?? '').slice(0, 140)}" -> Revision note: "${b.mark.trim()}"`,
          );
        }
      }
      for (const r of b.rows ?? []) {
        if (r.locked) continue;
        if (r.struck) {
          revisionLines.push(
            `- [STRIKE tableRow id="${r.id}" in block="${b.id}", facet="${b.facet}"] Remove row: "${r.cells.join(' | ')}"`,
          );
        } else if (r.mark?.trim()) {
          revisionLines.push(
            `- #${String(r.pin ?? 0)} [tableRow id="${r.id}" in block="${b.id}", facet="${b.facet}"] Current: "${r.cells.join(' | ')}" -> Revision note: "${r.mark.trim()}"`,
          );
        }
      }
    }

    for (const n of spec.flowNodes) {
      if (n.locked) continue;
      if (n.struck) {
        revisionLines.push(`- [STRIKE flowNode id="${n.id}"] Remove node "${n.title}"`);
      } else if (n.mark?.trim()) {
        revisionLines.push(
          `- #${String(n.pin ?? 0)} [flowNode id="${n.id}"] Current: "${n.title}${n.subtitle ? ` (${n.subtitle})` : ''}" -> Revision note: "${n.mark.trim()}"`,
        );
      }
    }

    for (const n of spec.archNodes) {
      if (n.locked) continue;
      if (n.struck) {
        revisionLines.push(`- [STRIKE archNode id="${n.id}"] Remove node "${n.title}"`);
      } else if (n.mark?.trim()) {
        revisionLines.push(
          `- #${String(n.pin ?? 0)} [archNode id="${n.id}"] Current: "${n.title}${n.subtitle ? ` (${n.subtitle})` : ''}" -> Revision note: "${n.mark.trim()}"`,
        );
      }
    }

    for (const ent of spec.entities) {
      for (const f of ent.fields) {
        if (f.locked) continue;
        if (f.struck) {
          revisionLines.push(
            `- [STRIKE entityField entity="${ent.name}" id="${f.id}"] Remove field "${f.name}: ${f.type}"`,
          );
        } else if (f.mark?.trim()) {
          revisionLines.push(
            `- #${String(f.pin ?? 0)} [entityField entity="${ent.name}" id="${f.id}"] Current: "${f.name}: ${f.type}" -> Revision note: "${f.mark.trim()}"`,
          );
        }
      }
    }

    if (revisionLines.length === 0) return;

    dispatchLivingSpecPrompt(
      [
        `Apply the following redline revisions to Living Spec "${spec.title}" (taskId: "${taskId}", .onlook/specs/${sanitizeTaskSlug(taskId)}/) by calling save_living_spec:`,
        '',
        revisionLines.join('\n'),
        '',
        'Rewrite each targeted statement cleanly to incorporate the revision note (do not simply append the raw note in parentheses), clear resolved `mark` fields, move struck entries into `excluded`, and preserve all `locked: true` invariants.',
      ].join('\n'),
    );
    flashToast('Sent redline revisions to AI chat.');
  };

  const handleHandOffToDesign = async () => {
    if (!spec) return;
    await persistSpec(spec);
    await setStage('design');
    const lockedItems = spec.items.filter((i) => i.locked).map((i) => `- [LOCKED] ${i.text}`);
    const nonGoals = spec.excluded.map((e) => `- ${e}`);
    dispatchLivingSpecPrompt(
      [
        `Design an interactive desktop (1440×900) and mobile (390×844) prototype on the canvas from the aligned spec at .onlook/specs/${sanitizeTaskSlug(taskId)}/ (v1.${spec.version}).`,
        `Thesis: ${spec.thesis.text}`,
        lockedItems.length > 0 ? `Locked invariants:\n${lockedItems.join('\n')}` : '',
        nonGoals.length > 0 ? `Excluded / Non-Goals:\n${nonGoals.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  };

  const pendingTotal = useMemo(() => (spec ? countPending(spec) : 0), [spec]);
  const hasRevisions = useMemo(() => {
    if (!spec) return false;
    return (
      spec.thesis.revised === true ||
      spec.items.some((x) => x.revised) ||
      (spec.blocks ?? []).some((b) => b.revised || (b.rows ?? []).some((r) => r.revised)) ||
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

  const renderDocBlock = (block: SpecDocBlock) => {
    if (block.kind === 'prose') {
      const body = block.body ?? '';
      const paragraphs = body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
      const isLong = body.length > 320 || block.collapsedByDefault === true;
      const isExpanded = expandedBlocks[block.id] ?? !isLong;

      return (
        <div
          key={block.id}
          role="button"
          tabIndex={0}
          className="wb-spec-prose"
          data-struck={block.struck ? 'true' : undefined}
          data-revised={block.revised && showDiff ? 'true' : undefined}
          onClick={(e) => {
            e.stopPropagation();
            openMarkupAt({ kind: 'block', id: block.id }, e.currentTarget.getBoundingClientRect());
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openMarkupAt({ kind: 'block', id: block.id }, e.currentTarget.getBoundingClientRect());
            }
          }}
        >
          {block.title && (
            <div className="wb-spec-prose-head">
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <span className={block.locked ? 'wb-breathe-dot' : 'wb-spec-quiet-dot'} style={block.locked ? { width: 6, height: 6 } : undefined} />
                <span className="wb-spec-prose-heading">{block.title}</span>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {block.pin && block.mark && <span className="wb-spec-pin">#{block.pin}</span>}
                {block.revised && showDiff && !block.mark && <span className="wb-spec-rev">Revised</span>}
                {isLong && (
                  <button
                    type="button"
                    className="wb-spec-prose-toggle"
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedBlocks((prev) => ({ ...prev, [block.id]: !isExpanded }));
                    }}
                  >
                    {isExpanded ? 'Collapse' : 'Read full'}
                  </button>
                )}
              </div>
            </div>
          )}
          <div className={isExpanded ? 'wb-spec-prose-body' : 'wb-spec-prose-body wb-spec-prose-clamped'}>
            {paragraphs.map((p, idx) => (
              <p key={idx} className="wb-spec-prose-p">{renderInlineRichText(p)}</p>
            ))}
          </div>
          {block.mark && <div className="wb-spec-note" style={{ marginLeft: 0 }}>#{block.pin ?? 0}: {block.mark}</div>}
          {block.answer && <div className="wb-spec-answer" style={{ marginLeft: 0 }}>AI: {block.answer}</div>}
        </div>
      );
    }

    if (block.kind === 'callout') {
      return (
        <div
          key={block.id}
          role="button"
          tabIndex={0}
          className="wb-spec-callout"
          data-tone={block.tone ?? 'info'}
          data-struck={block.struck ? 'true' : undefined}
          onClick={(e) => {
            e.stopPropagation();
            openMarkupAt({ kind: 'block', id: block.id }, e.currentTarget.getBoundingClientRect());
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openMarkupAt({ kind: 'block', id: block.id }, e.currentTarget.getBoundingClientRect());
            }
          }}
        >
          <div className="wb-spec-callout-head">
            <span className="wb-spec-callout-title">{block.title ?? 'Note'}</span>
            {block.pin && block.mark && <span className="wb-spec-pin">#{block.pin}</span>}
          </div>
          {block.body && <div className="wb-spec-callout-body">{renderInlineRichText(block.body)}</div>}
          {block.mark && <div className="wb-spec-note" style={{ marginLeft: 0 }}>#{block.pin ?? 0}: {block.mark}</div>}
          {block.answer && <div className="wb-spec-answer" style={{ marginLeft: 0 }}>AI: {block.answer}</div>}
        </div>
      );
    }

    if (block.kind === 'table' && block.columns && block.columns.length > 0) {
      const rows = block.rows ?? [];
      return (
        <div key={block.id} className="wb-spec-table-card">
          <div className="wb-spec-table-head">
            <span className="wb-spec-prose-heading">{block.title ?? 'Specification Matrix'}</span>
            <span className="wb-spec-table-meta wb-mono">{rows.length} × {block.columns.length}</span>
          </div>
          <div className="wb-spec-table-wrap">
            <table className="wb-spec-table">
              <thead>
                <tr>
                  {block.columns.map((col, idx) => (
                    <th key={idx} className={idx === 0 ? 'wb-spec-table-sticky' : undefined}>
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.id}
                    data-struck={row.struck ? 'true' : undefined}
                    data-revised={row.revised && showDiff ? 'true' : undefined}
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
                          <span>{renderInlineRichText(row.cells[colIdx] ?? '—')}</span>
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
    }

    return null;
  };

  return (
    <div className="wb-spec-shell" data-testid="living-spec-studio">
      {/* Ultra-clean sticky top header — ZERO repo paths or bulky text buttons */}
      <header className="wb-spec-topbar">
        <div className="wb-spec-title-group">
          <h1 className="wb-spec-doc-title">{spec.title}</h1>
          <span className="wb-spec-ver">
            <span className="wb-breathe-dot" style={{ width: 6, height: 6 }} aria-hidden="true" />
            <span>v1.{spec.version}</span>
          </span>
        </div>
        <div className="wb-spec-top-actions">
          {!isSpecEmpty && (
            <button
              type="button"
              className="wb-btn-secondary"
              style={{ height: 28, padding: '0 10px', fontSize: 11.5, gap: 5 }}
              data-testid="spec-scan-workspace-ai"
              onClick={handleScanWorkspaceWithAi}
            >
              <GlyphSparkles mode="raw" size={13} color="inherit" />
              <span>Scan Workspace with AI</span>
            </button>
          )}
          {hasRevisions && (
            <Tooltip content={showDiff ? 'Hide Revision Diff' : 'Show Revision Diff'} placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                data-active={showDiff ? 'true' : undefined}
                aria-label={showDiff ? 'Hide Revision Diff' : 'Show Revision Diff'}
                onClick={() => setShowDiff((v) => !v)}
              >
                <GlyphDiff mode="raw" size={16} color="inherit" />
              </button>
            </Tooltip>
          )}
          {pendingTotal > 0 && (
            <Tooltip content={`Apply ${pendingTotal} redline mark${pendingTotal > 1 ? 's' : ''}`} placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                data-tone="danger"
                aria-label={`Apply ${pendingTotal} marks`}
                onClick={handleApplyMarks}
              >
                <GlyphSparkles mode="raw" size={15} color="inherit" />
                <span className="wb-stage-icon-count">{pendingTotal}</span>
              </button>
            </Tooltip>
          )}
          <Tooltip content="Hand off Spec to Design canvas" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              data-tone="primary"
              aria-label="Hand off Spec to Design canvas"
              title="Hand off to Design"
              onClick={() => void handleHandOffToDesign()}
            >
              <GlyphStageDesign mode="raw" size={16} color="inherit" />
            </button>
          </Tooltip>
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
                </span>
              </button>
              <div className="wb-spec-spine-div" />
              {FACETS.map((f) => {
                const isDormant = f.id === 'sec' && !spec.activeFacets.includes('sec');
                const isActive = activeFacet === f.id;
                const marks = countPending(spec, f.id);
                const entries = countFacetEntries(spec, f.id);
                return (
                  <button
                    key={f.id}
                    type="button"
                    className="wb-spec-spine-btn"
                    data-facet={f.id}
                    data-active={isActive ? 'true' : undefined}
                    data-dormant={isDormant ? 'true' : undefined}
                    data-populated={entries > 0 ? 'true' : undefined}
                    aria-label={entries > 0 ? `${f.label} (${entries})` : f.label}
                    onClick={() => {
                      if (isDormant) handleActivateSec();
                      else setActiveFacet(f.id);
                    }}
                  >
                    {isActive && <span className="wb-spec-spine-dot" aria-hidden="true" />}
                    {renderFacetIcon(f.id)}
                    {marks > 0 ? (
                      <span className="wb-spec-spine-mark" aria-hidden="true" />
                    ) : entries > 0 ? (
                      <span className="wb-spec-spine-filled" aria-hidden="true" />
                    ) : null}
                    <span className="wb-spec-spine-tip">
                      <span>{isDormant ? `Draft ${f.label}` : entries > 0 ? `${f.label} · ${entries}` : f.label}</span>
                    </span>
                  </button>
                );
              })}
            </nav>
            <span className="wb-spec-spine-hint">Spine</span>
          </aside>

          <main className="wb-spec-doc">
            <div className="wb-spec-thesis-wrap">
              <div
                role="button"
                tabIndex={0}
                className="wb-spec-thesis"
                onClick={(e) => {
                  e.stopPropagation();
                  openMarkupAt({ kind: 'thesis', id: 'thesis' }, e.currentTarget.getBoundingClientRect());
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openMarkupAt({ kind: 'thesis', id: 'thesis' }, e.currentTarget.getBoundingClientRect());
                  }
                }}
              >
                {spec.thesis.locked && <span className="wb-breathe-dot" style={{ width: 6, height: 6, marginRight: 8, verticalAlign: 1, display: 'inline-block' }} />}
                {spec.thesis.text}
                {spec.thesis.pin && spec.thesis.mark && <span className="wb-spec-pin" style={{ marginLeft: 8 }}>#{spec.thesis.pin}</span>}
              </div>
              <div className="wb-spec-hint">
                Speak in Project Chat to evolve this spec · Hover spine icons for facets · Click any line, node, or field to Mark, Strike, or Lock.
              </div>
              {spec.thesis.mark && <div className="wb-spec-note" style={{ marginLeft: 0 }}>#{spec.thesis.pin ?? 0}: {spec.thesis.mark}</div>}
              {spec.thesis.answer && <div className="wb-spec-answer" style={{ marginLeft: 0 }}>AI: {spec.thesis.answer}</div>}
            </div>

            {isSpecEmpty ? (
              <div
                className="wb-card"
                data-testid="living-spec-empty-state"
                style={{
                  marginTop: 14,
                  padding: '24px 20px',
                  alignItems: 'flex-start',
                  gap: 10,
                }}
              >
                {isSpecGenerating ? (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 650, color: 'var(--color-text-primary, #18181b)' }}>
                    <span className="wb-breathe-dot" style={{ width: 6.5, height: 6.5 }} aria-hidden="true" />
                    <span>Generating Living Spec in Project Chat…</span>
                  </div>
                ) : (
                  <div style={{ fontSize: 13, fontWeight: 650, color: 'var(--color-text-primary, #18181b)' }}>
                    Living Spec starts blank — grow rules from real code &amp; conversation
                  </div>
                )}
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary, #52525b)', lineHeight: 1.5 }}>
                  {isSpecGenerating
                    ? 'Drafting structured brief, copy, architecture boundaries, and data entities directly from your prompt and workspace files.'
                    : 'No pre-filled templates or fake constraints are injected into AI prompts. Start building in Project Chat first, or extract 3–5 concise constraints directly from your current workspace files.'}
                </div>
                {!isSpecGenerating && (
                  <button
                    type="button"
                    className="wb-btn-primary"
                    style={{ height: 30, padding: '0 12px', fontSize: 12, gap: 6 }}
                    onClick={handleScanWorkspaceWithAi}
                  >
                    <GlyphSparkles mode="raw" size={13} color="inherit" />
                    <span>Extract Real Constraints with AI</span>
                  </button>
                )}
              </div>
            ) : (
              shownFacets.map((f) => {
                const locked = countLocked(spec, f.id);
                const facetItems = spec.items.filter((i) => i.facet === f.id);
                const facetBlocks = (spec.blocks ?? []).filter((b) => b.facet === f.id);
                const isCollapsed = collapsedFacets[f.id] === true;
                return (
                  <section key={f.id} className="wb-spec-facet" data-facet-section={f.id}>
                    <div className="wb-spec-facet-head">
                      <button
                        type="button"
                        className="wb-spec-facet-toggle"
                        aria-expanded={!isCollapsed}
                        onClick={() => setCollapsedFacets((prev) => ({ ...prev, [f.id]: !isCollapsed }))}
                      >
                        <span className="wb-spec-facet-chevron" data-collapsed={isCollapsed ? 'true' : undefined}>
                          <GlyphChevronDown mode="raw" size={13} color="inherit" />
                        </span>
                        <span className="wb-spec-facet-icon">{renderFacetIcon(f.id, 14)}</span>
                        <h2 className="wb-spec-facet-title">{f.label}</h2>
                      </button>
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

                    {!isCollapsed && (
                      <>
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
                        {facetBlocks.length > 0 && <div className="wb-spec-blocks">{facetBlocks.map(renderDocBlock)}</div>}
                      </>
                    )}
                  </section>
                );
              })
            )}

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
