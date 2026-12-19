import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { CanvasNotice } from './canvas/CanvasNotice.js';
import { Dialog } from './overlay/Dialog.js';
import { GithubImportFlow, SETTINGS_FLOW_HEIGHT, SETTINGS_FLOW_WIDTH } from './github-import/GithubImport.js';
import { dismissGithub, githubCommand } from './github-import/store.js';
import { ReactFlowProvider } from '@xyflow/react';
import { HStack, Stack } from '@astryxdesign/core/Layout';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { Canvas } from './canvas/Canvas.js';
import { FollowOutline } from './canvas/agentCursor/FollowOutline.js';
import {
  PANEL_LIMITS,
  type PanelsState,
  type ProjectCreateState,
  type WorkspaceCreated,
} from '@studio/events';
import { ConnectFlowProvider } from './canvas/ConnectFlow.js';
import { CanvasCorner } from './canvas/CanvasCorner.js';
import { usePanelCover } from './canvas/panelCover.js';
import { isChromeHidden, isRailHidden, useCanvasStore } from './canvas/store.js';
import { ExportPanel } from './canvas/sample/ExportPanel.js';
import { canvasNodeFacts } from './canvas/selection.js';
import { submitChatPrompt } from './chat/submitRegistry.js';
import { useExportPanel } from './canvas/sample/exportPanelState.js';
import { ChatRegion, type AntigravitySetupSlotProps } from './chat/ChatRegion.js';
import { AntigravitySetupDialog } from './settings/SettingsSurface.js';
import { CodePanelSurface } from './code/CodePanelSurface.js';
import { useLeftPanelView } from './rail/useLeftPanelView.js';
import { t } from '@studio/i18n';
import { RegionErrorBoundary } from './RegionErrorBoundary.js';
import { HAIRLINE, SURFACE } from './panels/rowGeometry.js';
import { subscribeToPanelWidths, usePanelsStore } from './panels/store.js';
import { LeftPanelContent } from './panels/LeftPanelContent.js';
import { Sidebar } from './sidebar/Sidebar.js';
import { SampleSidebar as ArtifactSidebar } from './canvas/sample/SampleSidebar.js';
import { EditorBarSlot } from './topbar/EditorBarControls.js';
import { TipsToast } from './tips/TipsToast.js';
import { TourHost } from './tour/TourHost.js';
import { useTipsShortcut } from './tips/TipsButton.js';
import { useTipMoments } from './tips/moment.js';
import { useShortcut } from './shortcuts/index.js';
import { LAYER } from './overlay/layers.js';
import { useFlag } from './flags/store.js';
import { projectChatOff, useWorkspaceStore } from './workspace/store.js';
import { selectStartHold, useProjectSetupStore } from './project-setup/store.js';
import { ChatTipsDrawer } from './workbench/ChatTipsDrawer.js';
import { ComposerMoreMenu } from './workbench/ComposerMoreMenu.js';
import { ProjectsDrawerPanel, UnifiedActivityRail } from './workbench/ProjectSwitcherRail.js';
import { EmptyWorkbenchHero, WorkbenchStageOverlay } from './workbench/StageViews.js';
import { useWorkbenchStore } from './workbench/store.js';

const CanvasSurface = memo(Canvas);
const ChatSurface = memo(ChatRegion);
const CHAT_MORE_MENU = <ComposerMoreMenu />;
const CHAT_OVERLAY = <ChatTipsDrawer />;
function renderAntigravitySetup(props: AntigravitySetupSlotProps): React.JSX.Element {
  return <AntigravitySetupDialog {...props} />;
}
const SidebarSurface = memo(Sidebar);
const ArtifactsSurface = memo(ArtifactSidebar);
const CodeSurface = memo(CodePanelSurface);

export function App({
  restoredWorkspace,
  creating,
  onExitToProjects,
}: {
  restoredWorkspace?: WorkspaceCreated;
  creating?: ProjectCreateState;
  /** A prop, not a context read: the editor's bar controls render at the shared
   * bar, outside this file's provider (ONL-1935). */
  onExitToProjects: () => void;
}): React.JSX.Element {
  const mode = useCanvasStore((state) => state.mode);
  const isInteract = mode === 'interact';
  const isExportOpen = useExportPanel((state) => state.isOpen);
  const inPlaceChatFlag = useFlag('in-place-chat');
  const inPlaceChat = inPlaceChatFlag || import.meta.env.RENDERER_VITE_ONLOOK_CLOUD === 'false';
  const isChatOff = useWorkspaceStore((state) => projectChatOff(state.workspace, inPlaceChat));
  const workspacePath = useWorkspaceStore((state) => state.workspace?.workspacePath);
  const activeStage = useWorkbenchStore((state) => state.profile?.stage ?? 'design');
  const projectsRailOpen = useWorkbenchStore((state) => state.projectsRailOpen);
  const leftNavTab = useWorkbenchStore((state) => state.leftNavTab);
  const startHold = useProjectSetupStore(selectStartHold);

  useEffect(() => {
    if (!workspacePath) {
      useWorkbenchStore.getState().reset();
      return;
    }
    void useWorkbenchStore.getState().loadForProject(workspacePath);
  }, [workspacePath]);

  /* Two ids for one behaviour: the registry is keyed by binding, so its
     conflict guard sees each combo. */
  const chromeHidden = useCanvasStore(isChromeHidden);
  const toggleChrome = useCanvasStore((state) => state.toggleChrome);
  useShortcut('ui.toggle-chrome', toggleChrome);
  useShortcut('ui.toggle-chrome-alt', toggleChrome);
  useTipsShortcut();
  useTipMoments();

  const rightHidden = useCanvasStore((state) => isRailHidden(state, 'right'));
  const isLeftDrawerVisible = Boolean((workspacePath || creating) && projectsRailOpen && !chromeHidden);
  useEffect(() => {
    useCanvasStore.getState().setRail('left', !isLeftDrawerVisible);
  }, [isLeftDrawerVisible]);
  const isPanelHidden = (edge: 'left' | 'right'): boolean => (edge === 'left' ? !isLeftDrawerVisible : rightHidden);

  const panelStyle = (edge: 'left' | 'right'): React.CSSProperties => ({
    position: 'absolute',
    top: 0,
    bottom: 0,
    [edge]: 0,
    // Declared, not inherited from DOM order: React Flow's root hardcodes
    // `z-index: 0` over any style prop, so ordering here is otherwise invisible.
    zIndex: LAYER.raised,
    // Collapsed, never unmounted: the chat panel is where Create PR and the
    // composer's chips submit prompts. `display: none` keeps its subscriptions
    // alive and takes it out of hit-testing, which `visibility: hidden` leaves
    // as an invisible strip eating canvas drags.
    ...(isPanelHidden(edge) ? { display: 'none' } : {}),
  });

  const resizePhase = useRef<'idle' | 'applying-broadcast'>('idle');
  const setWidth = usePanelsStore((state) => state.setWidth);
  const panelResizeConfig = (panel: keyof PanelsState) => ({
    defaultSize: usePanelsStore.getState()[panel],
    minSizePx: PANEL_LIMITS[panel].min,
    maxSizePx: PANEL_LIMITS[panel].max,
    collapsible: false,
    onSizeChange: (size: number) => {
      if (resizePhase.current === 'applying-broadcast') return;
      setWidth(panel, size);
    },
  });
  const designs = useResizable(panelResizeConfig('sidebar'));
  const code = useResizable(panelResizeConfig('code'));
  const chat = useResizable(panelResizeConfig('end'));
  const { resize: resizeDesigns } = designs;
  const { resize: resizeCode } = code;
  const { resize: resizeChat } = chat;
  useEffect(
    () =>
      subscribeToPanelWidths(function applyBroadcast(state) {
        resizePhase.current = 'applying-broadcast';
        try {
          resizeDesigns(state.sidebar);
          resizeCode(state.code);
          resizeChat(state.end);
        } catch (error) {
          resizePhase.current = 'idle';
          throw error;
        }
        resizePhase.current = 'idle';
      }),
    [resizeDesigns, resizeCode, resizeChat],
  );

  const leftPanelView = useLeftPanelView();
  const isCode = leftPanelView === 'code';
  const left = isCode ? code : designs;

  const covered = usePanelCover();
  const [githubOpen, setGithubOpen] = useState(false);
  const closeGithub = (): void => { dismissGithub(); setGithubOpen(false); };
  // The band's press handler re-subscribes whenever this identity changes, so it keeps one across renders.
  const openGithub = useCallback(() => {
    setGithubOpen(true);
    void githubCommand({ kind: 'start', entryPoint: 'topbar' });
  }, []);

  return (
    <ConnectFlowProvider
      {...(restoredWorkspace ? { restoredWorkspace } : {})}
      {...(creating ? { creating } : {})}
    >
      <HStack style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
        <UnifiedActivityRail />
        <Stack style={{ position: 'relative', flex: '1 1 auto', minWidth: 0, height: '100%' }}>
          {/* ⚠️ Stays inside `ConnectFlowProvider`'s children: the provider swaps
              them for the project switcher, and unmounting with them takes Create
              PR off a screen where submitting lands in an unseen transcript
              (ONL-1935). */}
          <EditorBarSlot onExitToProjects={onExitToProjects} onConnectGithub={openGithub} isExportOpen={isExportOpen} />
          <Dialog isOpen={githubOpen} onOpenChange={(open) => { if (!open) closeGithub(); }}
            purpose="form" width={SETTINGS_FLOW_WIDTH} maxHeight={SETTINGS_FLOW_HEIGHT} style={{ height: SETTINGS_FLOW_HEIGHT }} data-testid="github-status-dialog">
            {githubOpen && <GithubImportFlow entryPoint="topbar" onClose={closeGithub} onOpen={closeGithub} />}
          </Dialog>

          {/* THE PANELS ARE OVERLAYS, NOT COLUMNS: `inset: 0` is what keeps a
              panel from moving React Flow's bounds, measured at 259px of jump on
              the Design→Interact toggle (ONL-1889). */}
          <Stack
            as="main"
            aria-label={t('canvas.region.label')}
            data-testid="canvas-region"
            style={{ position: 'absolute', inset: 0, zIndex: LAYER.base }}
          >
            <RegionErrorBoundary region="canvas">
              <ReactFlowProvider>
                <CanvasSurface startHold={startHold} />
              </ReactFlowProvider>
            </RegionErrorBoundary>
          </Stack>

          <TipsToast />

          {!workspacePath && !creating ? (
            <div
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: isLeftDrawerVisible ? left.size : 0,
                right: rightHidden ? 0 : chat.size,
                zIndex: LAYER.raised,
                display: 'flex',
              }}
            >
              <EmptyWorkbenchHero />
            </div>
          ) : (
            activeStage !== 'design' && (
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: isLeftDrawerVisible ? left.size : 0,
                  right: rightHidden ? 0 : chat.size,
                  zIndex: LAYER.raised,
                  display: 'flex',
                }}
              >
                <WorkbenchStageOverlay stage={activeStage} />
              </div>
            )
          )}

          <HStack
            as="aside"
            aria-label={leftNavTab === 'projects' ? 'Projects & Tasks' : isCode ? t('code.panel.label') : leftPanelView === 'artifacts' ? t('rail.artifacts') : t('sidebar.label')}
            width={left.size}
            className="left-panel-width"
            data-testid="sidebar"
            style={panelStyle('left')}
          >
            {leftNavTab === 'projects' ? (
              <ProjectsDrawerPanel />
            ) : (
              <RegionErrorBoundary region="sidebar" key={leftPanelView}
                fallbackStyle={{ flex: '1 1 auto', minWidth: 0, ...SURFACE, borderRight: HAIRLINE }}>
                <LeftPanelContent view={leftPanelView} width={left.size - 1}>
                  {isCode ? <CodeSurface /> : leftPanelView === 'artifacts' ? <ArtifactsSurface /> : <SidebarSurface />}
                </LeftPanelContent>
              </RegionErrorBoundary>
            )}
            {isLeftDrawerVisible && <ResizeHandle
              resizable={left.props}
              tabIndex={-1}
              aria-hidden="true"
              className="panel-resize-handle"
            >
              <span aria-hidden="true" className="panel-resize-edge" />
            </ResizeHandle>}
          </HStack>

          <HStack
            as="aside"
            aria-label={t('chat.title')}
            width={chat.size}
            data-testid="chat-region"
            style={panelStyle('right')}
          >
            {!rightHidden && <ResizeHandle
              resizable={chat.props}
              isReversed
              tabIndex={-1}
              aria-hidden="true"
              className="panel-resize-handle"
            >
              <span aria-hidden="true" className="panel-resize-edge" />
            </ResizeHandle>}
            <RegionErrorBoundary region="chat">
              {/* Over the chat, not instead of it: the draft and scroll survive an export (ONL-2593). */}
              <div style={{ position: 'relative', display: 'flex', flex: '1 1 auto', minWidth: 0, minHeight: 0 }}>
                {/* Hidden, not unmounted: the export panel is translucent (ONL-2593). */}
                <div style={{ display: 'flex', flex: '1 1 auto', minWidth: 0, minHeight: 0, ...(isExportOpen ? { visibility: 'hidden' } : {}) }}>
                  {isChatOff ? null : <ChatSurface moreMenu={CHAT_MORE_MENU} overlay={CHAT_OVERLAY} renderAntigravitySetup={renderAntigravitySetup} />}
                </div>
                <ExportPanel submitShareFix={async (nodeId, text) => {
                  const doc = useCanvasStore.getState().doc;
                  if (!doc?.nodes[nodeId]) return false;
                  const nodes = Object.values(doc.nodes);
                  const result = await submitChatPrompt({ text, frames: {
                    selectedFrameIds: [nodeId], frameName: node => doc.nodes[node]?.name,
                    nodeAt: node => canvasNodeFacts(doc.nodes[node], t, nodes),
                  } });
                  return result.outcome === 'accepted';
                }} />
              </div>
            </RegionErrorBoundary>
          </HStack>

          {activeStage === 'design' && <CanvasCorner cover={covered} />}
          <TourHost />

          <Stack
            align="center"
            style={{ position: 'absolute', top: 8, insetInline: 0, pointerEvents: 'none', zIndex: LAYER.over, ...(chromeHidden && !isInteract ? { display: 'none' } : {}) }}
          >
            {!(chromeHidden && !isInteract) && <div style={{ pointerEvents: 'auto' }}><CanvasNotice place="mode-band" /></div>}
          </Stack>
          <FollowOutline />
        </Stack>
      </HStack>
    </ConnectFlowProvider>
  );
}
