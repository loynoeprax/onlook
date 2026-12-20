import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { SpecEntity, SpecEntityField, SpecGraphEdge, SpecGraphNode } from '@studio/events';
import './workbench.css';

const elk = new ELK();

export interface MarkupSelectPayload {
  kind: 'flowNode' | 'archNode' | 'crossAppNode' | 'field';
  id: string;
  anchorRect: DOMRect;
}

type FlowNodeData = {
  spec: SpecGraphNode;
  stepIndex: number;
  onSelect: (payload: MarkupSelectPayload) => void;
};

type ArchNodeData = {
  spec: SpecGraphNode;
  onSelect: (payload: MarkupSelectPayload) => void;
};

type SchemaNodeData = {
  entity: SpecEntity;
  onSelect: (payload: MarkupSelectPayload) => void;
};

export function isBackEdge(
  source: string,
  target: string,
  orderMap: ReadonlyMap<string, number>,
): boolean {
  const fromIdx = orderMap.get(source);
  const toIdx = orderMap.get(target);
  if (fromIdx === undefined || toIdx === undefined) return false;
  return fromIdx >= toIdx;
}

const SpecFlowNode = memo(function SpecFlowNode({ data }: NodeProps<Node<FlowNodeData>>) {
  const { spec, stepIndex, onSelect } = data;
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onSelect({ kind: 'flowNode', id: spec.id, anchorRect: e.currentTarget.getBoundingClientRect() });
  };
  return (
    <div
      className="wb-rf-card wb-rf-flow"
      data-locked={spec.locked ? 'true' : undefined}
      data-marked={spec.mark ? 'true' : undefined}
      data-struck={spec.struck ? 'true' : undefined}
      data-revised={spec.revised ? 'true' : undefined}
      onClick={handleClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect({ kind: 'flowNode', id: spec.id, anchorRect: e.currentTarget.getBoundingClientRect() });
        }
      }}
    >
      <Handle type="target" position={Position.Left} className="wb-rf-handle" />
      <div className="wb-rf-card-top">
        <span className="wb-rf-step">{String(stepIndex + 1).padStart(2, '0')}</span>
        <span className="wb-rf-badges">
          {spec.locked && <span className="wb-breathe-dot wb-rf-dot" aria-label="Locked" />}
          {spec.pin && spec.mark && <span className="wb-spec-pin">#{spec.pin}</span>}
          {spec.revised && !spec.mark && <span className="wb-spec-rev">Rev</span>}
        </span>
      </div>
      <div className="wb-rf-title">{spec.title}</div>
      {(spec.mark || spec.subtitle) && (
        <div className={spec.mark ? 'wb-rf-sub-mark' : 'wb-rf-sub'}>
          {spec.mark ? `#${spec.pin ?? ''} ${spec.mark}` : spec.subtitle}
        </div>
      )}
      <Handle type="source" position={Position.Right} className="wb-rf-handle" />
      <Handle type="source" position={Position.Bottom} id="back-source" className="wb-rf-handle wb-rf-handle-back" />
      <Handle type="target" position={Position.Bottom} id="back-target" className="wb-rf-handle wb-rf-handle-back" />
    </div>
  );
});

const SpecArchNode = memo(function SpecArchNode({ data }: NodeProps<Node<ArchNodeData>>) {
  const { spec, onSelect } = data;
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onSelect({ kind: 'archNode', id: spec.id, anchorRect: e.currentTarget.getBoundingClientRect() });
  };
  return (
    <div
      className="wb-rf-card wb-rf-arch"
      data-locked={spec.locked ? 'true' : undefined}
      data-marked={spec.mark ? 'true' : undefined}
      data-struck={spec.struck ? 'true' : undefined}
      data-revised={spec.revised ? 'true' : undefined}
      onClick={handleClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect({ kind: 'archNode', id: spec.id, anchorRect: e.currentTarget.getBoundingClientRect() });
        }
      }}
    >
      <Handle type="target" position={Position.Left} className="wb-rf-handle" />
      <div className="wb-rf-card-top">
        <span className="wb-rf-layer">{spec.group || 'SYSTEM'}</span>
        <span className="wb-rf-badges">
          {spec.locked && <span className="wb-breathe-dot wb-rf-dot" aria-label="Locked" />}
          {spec.pin && spec.mark && <span className="wb-spec-pin">#{spec.pin}</span>}
          {spec.revised && !spec.mark && <span className="wb-spec-rev">Rev</span>}
        </span>
      </div>
      <div className="wb-rf-title">{spec.title}</div>
      {(spec.mark || spec.subtitle) && (
        <div className={spec.mark ? 'wb-rf-sub-mark' : 'wb-rf-path'}>
          {spec.mark ? `#${spec.pin ?? ''} ${spec.mark}` : spec.subtitle}
        </div>
      )}
      <Handle type="source" position={Position.Right} className="wb-rf-handle" />
      <Handle type="source" position={Position.Bottom} id="back-source" className="wb-rf-handle wb-rf-handle-back" />
      <Handle type="target" position={Position.Bottom} id="back-target" className="wb-rf-handle wb-rf-handle-back" />
    </div>
  );
});

const DatabaseSchemaNode = memo(function DatabaseSchemaNode({ data }: NodeProps<Node<SchemaNodeData>>) {
  const { entity, onSelect } = data;
  return (
    <div className="wb-rf-erd">
      <div className="wb-rf-erd-head">
        <span className="wb-rf-erd-name">{entity.name}</span>
        <span className="wb-rf-erd-scope">{entity.scope}</span>
      </div>
      <div className="wb-rf-erd-body">
        {entity.fields.map((field: SpecEntityField) => (
          <div
            key={field.id}
            className="wb-rf-erd-row"
            data-locked={field.locked ? 'true' : undefined}
            data-marked={field.mark ? 'true' : undefined}
            data-struck={field.struck ? 'true' : undefined}
            data-revised={field.revised ? 'true' : undefined}
            onClick={(e) => {
              e.stopPropagation();
              onSelect({ kind: 'field', id: field.id, anchorRect: e.currentTarget.getBoundingClientRect() });
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect({ kind: 'field', id: field.id, anchorRect: e.currentTarget.getBoundingClientRect() });
              }
            }}
          >
            <Handle
              type="target"
              position={Position.Left}
              id={`${field.id}-target`}
              className="wb-rf-handle wb-rf-handle-row"
            />
            <span className="wb-rf-erd-left">
              <span className={field.locked ? 'wb-breathe-dot wb-rf-row-dot' : 'wb-rf-row-quiet'} />
              <span className="wb-rf-erd-col">{field.name}</span>
              {field.pk && <span className="wb-rf-key wb-rf-pk">PK</span>}
              {field.fk && <span className="wb-rf-key wb-rf-fk">FK</span>}
              {field.pin && field.mark && <span className="wb-spec-pin">#{field.pin}</span>}
            </span>
            <span className={field.mark ? 'wb-rf-sub-mark' : 'wb-rf-erd-type'}>
              {field.mark ? field.mark.slice(0, 14) : field.type}
            </span>
            <Handle
              type="source"
              position={Position.Right}
              id={`${field.id}-source`}
              className="wb-rf-handle wb-rf-handle-row"
            />
          </div>
        ))}
      </div>
    </div>
  );
});

const SpecCrossAppNode = memo(function SpecCrossAppNode({ data }: NodeProps<Node<ArchNodeData>>) {
  const { spec, onSelect } = data;
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onSelect({ kind: 'crossAppNode', id: spec.id, anchorRect: e.currentTarget.getBoundingClientRect() });
  };
  return (
    <div
      className="wb-rf-card wb-rf-xapp"
      data-locked={spec.locked ? 'true' : undefined}
      data-marked={spec.mark ? 'true' : undefined}
      data-struck={spec.struck ? 'true' : undefined}
      data-revised={spec.revised ? 'true' : undefined}
      onClick={handleClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect({ kind: 'crossAppNode', id: spec.id, anchorRect: e.currentTarget.getBoundingClientRect() });
        }
      }}
    >
      <Handle type="target" position={Position.Left} className="wb-rf-handle" />
      <div className="wb-rf-card-top">
        <span className="wb-rf-xapp-lane">{spec.group || 'SERVICE'}</span>
        <span className="wb-rf-badges">
          {spec.locked && <span className="wb-breathe-dot wb-rf-dot" aria-label="Locked" />}
          {spec.pin && spec.mark && <span className="wb-spec-pin">#{spec.pin}</span>}
          {spec.revised && !spec.mark && <span className="wb-spec-rev">Rev</span>}
        </span>
      </div>
      <div className="wb-rf-title">{spec.title}</div>
      {(spec.mark || spec.subtitle) && (
        <div className={spec.mark ? 'wb-rf-sub-mark' : 'wb-rf-path'}>
          {spec.mark ? `#${spec.pin ?? ''} ${spec.mark}` : spec.subtitle}
        </div>
      )}
      <Handle type="source" position={Position.Right} className="wb-rf-handle" />
      <Handle type="source" position={Position.Bottom} id="back-source" className="wb-rf-handle wb-rf-handle-back" />
      <Handle type="target" position={Position.Bottom} id="back-target" className="wb-rf-handle wb-rf-handle-back" />
    </div>
  );
});

const FLOW_NODE_TYPES = { specFlow: SpecFlowNode };
const ARCH_NODE_TYPES = { specArch: SpecArchNode };
const XAPP_NODE_TYPES = { specXApp: SpecCrossAppNode };
const ERD_NODE_TYPES = { dbSchema: DatabaseSchemaNode };

async function runElkLayout<T extends Record<string, unknown>>(
  nodes: Node<T>[],
  edges: Edge[],
  dimsFor: (node: Node<T>) => { width: number; height: number },
  spacingBetweenLayers = 68,
  preserveOrder = false,
): Promise<Node<T>[]> {
  if (nodes.length === 0) return nodes;
  const orderMap = new Map(nodes.map((n, idx) => [n.id, idx]));
  const layoutEdges = preserveOrder
    ? edges.filter((e) => !isBackEdge(e.source, e.target, orderMap))
    : edges;
  try {
    const graph = {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'RIGHT',
        'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
        'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
        'elk.layered.spacing.nodeNodeBetweenLayers': String(spacingBetweenLayers),
        'elk.layered.spacing.edgeNodeBetweenLayers': '28',
        'elk.spacing.nodeNode': '48',
        'elk.spacing.edgeEdge': '22',
        'elk.padding': '[top=18,left=20,bottom=28,right=20]',
      },
      children: nodes.map((n) => ({ id: n.id, ...dimsFor(n) })),
      edges: layoutEdges.map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
    };
    const laid = await elk.layout(graph);
    const coords = new Map<string, { x: number; y: number }>();
    for (const child of laid.children ?? []) {
      coords.set(child.id, { x: child.x ?? 0, y: child.y ?? 0 });
    }
    return nodes.map((n) => ({
      ...n,
      position: coords.get(n.id) ?? n.position,
    }));
  } catch {
    return nodes.map((n, idx) => ({
      ...n,
      position: { x: idx * 240, y: 0 },
    }));
  }
}

function styledEdges(
  raw: SpecGraphEdge[],
  orderMap?: ReadonlyMap<string, number>,
  routeBackEdgesBottom = false,
): Edge[] {
  return raw.map((e) => {
    const isAsync = e.protocol ? /event|webhook|queue|mq|ws|stream/i.test(e.protocol) : false;
    const isReturn = Boolean(routeBackEdgesBottom && orderMap && isBackEdge(e.source, e.target, orderMap));
    const labelText = [e.protocol?.toUpperCase(), e.label].filter(Boolean).join(' · ');
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : isReturn ? { sourceHandle: 'back-source' } : {}),
      ...(e.targetHandle ? { targetHandle: e.targetHandle } : isReturn ? { targetHandle: 'back-target' } : {}),
      ...(labelText ? { label: labelText } : {}),
      type: 'smoothstep',
      ...(isReturn ? { pathOptions: { borderRadius: 12, offset: 28 } } : {}),
      animated: isAsync,
      style: {
        stroke: isAsync ? '#60a5fa' : isReturn ? '#94a3b8' : '#cbd5e1',
        strokeWidth: isReturn ? 1.4 : 1.5,
        ...(isReturn ? { strokeDasharray: '4 3' } : {}),
      },
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: isAsync ? '#3b82f6' : '#94a3b8' },
      labelStyle: { fontSize: 9.5, fontFamily: 'JetBrains Mono Variable, JetBrains Mono, monospace', fill: isAsync ? '#1d4ed8' : '#64748b', fontWeight: 550 },
      labelBgStyle: { fill: isAsync ? '#eff6ff' : '#ffffff', stroke: isAsync ? '#bfdbfe' : '#e4e4e7', strokeWidth: 1 },
      labelBgPadding: [6, 3] as [number, number],
      labelBgBorderRadius: 6,
    };
  });
}

function FlowCanvasInner<T extends Record<string, unknown>>({
  nodes: rawNodes,
  edges,
  nodeTypes,
  dimsFor,
  spacing,
  height,
  preserveOrder = false,
}: {
  nodes: Node<T>[];
  edges: Edge[];
  nodeTypes: Record<string, React.ComponentType<NodeProps<Node<T>>>>;
  dimsFor: (node: Node<T>) => { width: number; height: number };
  spacing: number;
  height: number;
  preserveOrder?: boolean;
}): React.JSX.Element {
  const { fitView } = useReactFlow();
  const [layouted, setLayouted] = useState<Node<T>[]>(rawNodes);
  const structureKey = useMemo(
    () => `${rawNodes.map((n) => n.id).join(',')}|${edges.map((e) => `${e.source}->${e.target}`).join(',')}`,
    [rawNodes, edges],
  );
  const lastLayoutKeyRef = useRef('');

  const doLayout = useCallback(async () => {
    const next = await runElkLayout(rawNodes, edges, dimsFor, spacing, preserveOrder);
    setLayouted(next);
    lastLayoutKeyRef.current = structureKey;
    requestAnimationFrame(() => {
      void fitView({ padding: 0.14, duration: 180 });
      window.setTimeout(() => {
        void fitView({ padding: 0.14, duration: 0 });
      }, 90);
    });
  }, [rawNodes, edges, dimsFor, spacing, preserveOrder, structureKey, fitView]);

  useEffect(() => {
    if (lastLayoutKeyRef.current !== structureKey) {
      void doLayout();
    } else {
      setLayouted((prev) =>
        rawNodes.map((node) => {
          const existing = prev.find((p) => p.id === node.id);
          return existing ? { ...node, position: existing.position } : node;
        }),
      );
    }
  }, [rawNodes, structureKey, doLayout]);

  return (
    <div className="wb-spec-diagram" style={{ height }}>
      <div className="wb-spec-diagram-tools">
        <button type="button" className="wb-spec-tool-btn" onClick={() => void doLayout()} title="Re-run ELK auto-layout">
          Auto-layout
        </button>
        <button
          type="button"
          className="wb-spec-tool-btn"
          onClick={() => void fitView({ padding: 0.16, duration: 180 })}
          title="Fit diagram"
        >
          Fit
        </button>
      </div>
      <ReactFlow
        nodes={layouted}
        edges={edges}
        nodeTypes={nodeTypes}
        nodesDraggable
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag
        zoomOnScroll={false}
        preventScrolling={false}
        fitView
        fitViewOptions={{ padding: 0.14 }}
        minZoom={0.28}
        maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="rgba(24, 24, 27, 0.08)" />
      </ReactFlow>
    </div>
  );
}

export function SpecFlowDiagram({
  nodes,
  edges,
  onSelect,
}: {
  nodes: SpecGraphNode[];
  edges: SpecGraphEdge[];
  onSelect: (payload: MarkupSelectPayload) => void;
}): React.JSX.Element {
  const rfNodes = useMemo<Node<FlowNodeData>[]>(
    () =>
      nodes.map((spec, idx) => ({
        id: spec.id,
        type: 'specFlow',
        position: { x: idx * 230, y: 0 },
        data: { spec, stepIndex: idx, onSelect },
      })),
    [nodes, onSelect],
  );
  const orderMap = useMemo(() => new Map(nodes.map((spec, idx) => [spec.id, idx])), [nodes]);
  const hasBackEdges = useMemo(
    () => edges.some((e) => isBackEdge(e.source, e.target, orderMap)),
    [edges, orderMap],
  );
  const rfEdges = useMemo(() => styledEdges(edges, orderMap, true), [edges, orderMap]);
  const dimsFor = useCallback(() => ({ width: 172, height: 82 }), []);

  return (
    <ReactFlowProvider>
      <FlowCanvasInner
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={FLOW_NODE_TYPES as Record<string, React.ComponentType<NodeProps<Node<FlowNodeData>>>>}
        dimsFor={dimsFor}
        spacing={112}
        height={hasBackEdges ? 214 : 176}
        preserveOrder
      />
    </ReactFlowProvider>
  );
}

export function SpecArchDiagram({
  nodes,
  edges,
  onSelect,
}: {
  nodes: SpecGraphNode[];
  edges: SpecGraphEdge[];
  onSelect: (payload: MarkupSelectPayload) => void;
}): React.JSX.Element {
  const rfNodes = useMemo<Node<ArchNodeData>[]>(
    () =>
      nodes.map((spec, idx) => ({
        id: spec.id,
        type: 'specArch',
        position: { x: idx * 270, y: 0 },
        data: { spec, onSelect },
      })),
    [nodes, onSelect],
  );
  const rfEdges = useMemo(() => styledEdges(edges), [edges]);
  const dimsFor = useCallback(() => ({ width: 212, height: 86 }), []);

  return (
    <ReactFlowProvider>
      <FlowCanvasInner
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={ARCH_NODE_TYPES as Record<string, React.ComponentType<NodeProps<Node<ArchNodeData>>>>}
        dimsFor={dimsFor}
        spacing={78}
        height={172}
      />
    </ReactFlowProvider>
  );
}

export function SpecCrossAppDiagram({
  nodes,
  edges,
  onSelect,
}: {
  nodes: SpecGraphNode[];
  edges: SpecGraphEdge[];
  onSelect: (payload: MarkupSelectPayload) => void;
}): React.JSX.Element {
  const rfNodes = useMemo<Node<ArchNodeData>[]>(
    () =>
      nodes.map((spec, idx) => ({
        id: spec.id,
        type: 'specXApp',
        position: { x: idx * 290, y: 0 },
        data: { spec, onSelect },
      })),
    [nodes, onSelect],
  );
  const rfEdges = useMemo(() => styledEdges(edges), [edges]);
  const dimsFor = useCallback(() => ({ width: 214, height: 88 }), []);

  return (
    <ReactFlowProvider>
      <FlowCanvasInner
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={XAPP_NODE_TYPES as Record<string, React.ComponentType<NodeProps<Node<ArchNodeData>>>>}
        dimsFor={dimsFor}
        spacing={96}
        height={212}
      />
    </ReactFlowProvider>
  );
}

export function SpecErDiagram({
  entities,
  edges,
  onSelect,
}: {
  entities: SpecEntity[];
  edges: SpecGraphEdge[];
  onSelect: (payload: MarkupSelectPayload) => void;
}): React.JSX.Element {
  const rfNodes = useMemo<Node<SchemaNodeData>[]>(
    () =>
      entities.map((entity, idx) => ({
        id: entity.id,
        type: 'dbSchema',
        position: { x: idx * 330, y: 0 },
        data: { entity, onSelect },
      })),
    [entities, onSelect],
  );
  const rfEdges = useMemo(() => styledEdges(edges), [edges]);
  const dimsFor = useCallback((node: Node<SchemaNodeData>) => {
    const rows = node.data.entity.fields.length;
    return { width: 266, height: 40 + rows * 32 };
  }, []);
  const maxRows = Math.max(3, ...entities.map((e) => e.fields.length));
  const diagramHeight = Math.min(340, Math.max(210, 82 + maxRows * 34));

  return (
    <ReactFlowProvider>
      <FlowCanvasInner
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={ERD_NODE_TYPES as Record<string, React.ComponentType<NodeProps<Node<SchemaNodeData>>>>}
        dimsFor={dimsFor}
        spacing={96}
        height={diagramHeight}
      />
    </ReactFlowProvider>
  );
}
