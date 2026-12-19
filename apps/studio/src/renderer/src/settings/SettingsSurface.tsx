import { useCallback, useEffect, useMemo, useState } from 'react';
import { VStack } from '@astryxdesign/core/VStack';
import type { AntigravitySetupState, DefaultPatch, EffortLevel, HarnessId } from '@studio/events';
import { SetupDialogHost } from '../agent-setup/SetupDialogHost.js';
import { useAgentSetupStore } from '../agent-setup/store.js';
import { claudeBillingLabel } from '../agents/mapping.js';
import { studio } from '../bridge.js';
import { Dialog } from '../overlay/Dialog.js';
import { agentSetupStrings } from '../agent-setup/strings.js';
import { useNotificationControls } from '../notifications/NotificationSurfaces.js';
import { useFlag } from '../flags/store.js';
import { carriesEffort, offersTipsReset, selectedDefaults, type SelectedDefaults } from './derive.js';
import { settingsReadiness } from './readiness.js';
import { SettingsSections } from './SettingsPane.js';
import type { ResetTipsRowProps } from './rows.js';
import { AgentAppsSettings } from './AgentAppsSettings.js';
import { useSettingsStore } from './store.js';
import { clearSettingsSetup, useSettingsDialogStore } from './settingsDialogStore.js';
import { ExperimentalPane, SettingsNavigation, type SettingsPaneId } from './ExperimentalPane.js';

export function redetectForSetup(harness: HarnessId): void {
  const { claude, tapClaude, tapCodex, tapAntigravity } = useAgentSetupStore.getState();
  if (harness === 'antigravity') {
    void tapAntigravity();
    return;
  }
  if (harness === 'claude' && (claude.status === 'signing-in' || claude.status === 'awaiting-code')) return;
  void (harness === 'claude' ? tapClaude('settings') : tapCodex());
}

export function AntigravitySetupDialog({
  state,
  onClose,
  onRecheck,
}: {
  state: AntigravitySetupState;
  onClose: () => void;
  onRecheck: () => void;
}): React.JSX.Element {
  const [copiedKey, setCopiedKey] = useState<'install' | 'login' | null>(null);
  const copyCommand = (key: 'install' | 'login', text: string): void => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1_800);
  };
  const osLabel = state.platform === 'win32' ? 'Windows (PowerShell)' : state.platform === 'darwin' ? 'macOS (Terminal)' : 'Linux (Shell)';
  const statusText =
    state.status === 'ready'
      ? 'Ready — Antigravity ACP CLI connected'
      : state.status === 'checking'
        ? 'Checking agy CLI & ACP connection…'
        : state.status === 'unauthenticated'
          ? 'Not signed in — run agy login or sign in via desktop Antigravity'
          : state.status === 'cli_missing'
            ? 'Not installed — desktop Antigravity does not bundle the agy CLI'
            : `Connection error${state.detail ? `: ${state.detail}` : ''}`;

  return (
    <Dialog
      isOpen
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
      purpose="form"
      width="min(520px, 92vw)"
      maxHeight="84vh"
      padding={5}
      aria-label="Set up Antigravity CLI"
      data-testid="antigravity-setup-dialog"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12.5 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ fontSize: 14.5, fontWeight: 650 }}>Set up Antigravity (agy CLI)</div>
          <button
            type="button"
            onClick={onClose}
            style={{ border: '1px solid var(--color-border, #e4e4e7)', background: 'transparent', borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer' }}
          >
            Close
          </button>
        </div>

        <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--color-background-secondary, #f4f4f5)', fontWeight: 500 }}>
          {statusText}
        </div>

        <div style={{ color: 'var(--color-text-secondary, #52525b)', lineHeight: 1.5 }}>
          The desktop Antigravity app does not include the standalone <code>agy</code> CLI binary required by ACP. Once installed, <code>agy</code> automatically shares your desktop Antigravity Google credentials.
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontWeight: 600 }}>1. Install official agy CLI — {osLabel}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <code style={{ flex: 1, padding: '7px 10px', borderRadius: 6, background: 'var(--color-background-secondary, #f4f4f5)', fontFamily: 'JetBrains Mono, monospace', fontSize: 11.5, overflowX: 'auto', whiteSpace: 'nowrap' }}>
              {state.installCommand}
            </code>
            <button
              type="button"
              onClick={() => copyCommand('install', state.installCommand)}
              style={{ border: '1px solid var(--color-border, #e4e4e7)', background: '#ffffff', color: '#18181b', borderRadius: 6, padding: '6px 10px', fontSize: 11.5, fontWeight: 500, cursor: 'pointer', flexShrink: 0 }}
            >
              {copiedKey === 'install' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontWeight: 600 }}>2. Verify sign-in (if not already signed in via desktop app)</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <code style={{ flex: 1, padding: '7px 10px', borderRadius: 6, background: 'var(--color-background-secondary, #f4f4f5)', fontFamily: 'JetBrains Mono, monospace', fontSize: 11.5 }}>
              {state.loginCommand}
            </code>
            <button
              type="button"
              onClick={() => copyCommand('login', state.loginCommand)}
              style={{ border: '1px solid var(--color-border, #e4e4e7)', background: '#ffffff', color: '#18181b', borderRadius: 6, padding: '6px 10px', fontSize: 11.5, fontWeight: 500, cursor: 'pointer', flexShrink: 0 }}
            >
              {copiedKey === 'login' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button
            type="button"
            onClick={() => void studio().openTerminal()}
            style={{ border: '1px solid var(--color-border, #e4e4e7)', background: 'transparent', borderRadius: 6, padding: '6px 12px', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}
          >
            Open Terminal
          </button>
          <button
            type="button"
            disabled={state.status === 'checking'}
            onClick={onRecheck}
            style={{ border: 0, background: '#18181b', color: '#ffffff', borderRadius: 6, padding: '6px 14px', fontSize: 12, fontWeight: 600, cursor: 'pointer', opacity: state.status === 'checking' ? 0.6 : 1 }}
          >
            {state.status === 'checking' ? 'Checking…' : 'Re-check Connection'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export type SetDefault = (harness: HarnessId, patch: DefaultPatch) => void | Promise<void>;

/** A model that cannot carry the stored effort clears it in the same write: the disabled effort row cannot. */
export function pickDefaultModel(setDefault: SetDefault, harness: HarnessId, selected: SelectedDefaults, value: string | null): void {
  const carries = carriesEffort(selected.options, value, selected.effort);
  void setDefault(harness, { model: value, ...(carries ? {} : { effort: null }) });
}

function pickDefaultEffort(setDefault: SetDefault, harness: HarnessId, value: EffortLevel | null): void {
  void setDefault(harness, { effort: value });
}

export function SettingsSurface(): React.JSX.Element {
  const notifications = useNotificationControls();
  const analyticsEnabled = useSettingsStore((state) => state.analyticsEnabled);
  const telemetryConsent = useSettingsStore((state) => state.telemetryConsent);
  const setAnalytics = useSettingsStore((state) => state.setAnalytics);
  const isAnalyticsSaving = useSettingsStore((state) => state.isAnalyticsSaving);
  const analyticsSaveFailed = useSettingsStore((state) => state.analyticsSaveFailed);
  const [pane, setPane] = useState<SettingsPaneId>('general');
  const codeEnabled = useSettingsStore((state) => state.experimentalCodePanel);
  const setCodePanel = useSettingsStore((state) => state.setCodePanel);
  const isSaving = useSettingsStore((state) => state.isCodePanelSaving);
  const saveFailed = useSettingsStore((state) => state.codePanelSaveFailed);
  const harness = useSettingsStore((s) => s.harness);
  const setHarness = useSettingsStore((s) => s.setHarness);
  const defaults = useSettingsStore((s) => s.defaults);
  const setDefault = useSettingsStore((s) => s.setDefault);
  const claude = useAgentSetupStore((s) => s.claude);
  const claudePlan = useAgentSetupStore((s) => s.claude.plan ?? s.claudeSettled?.plan);
  const codex = useAgentSetupStore((s) => s.codex);
  const antigravity = useAgentSetupStore((s) => s.antigravity);
  const checkAntigravity = useAgentSetupStore((s) => s.checkAntigravity);
  const launchQueue = useAgentSetupStore((s) => s.launchQueue);
  const readiness = useMemo(() => settingsReadiness({ claude, codex, antigravity, launchQueue }), [claude, codex, antigravity, launchQueue]);
  const selected = useMemo(() => selectedDefaults(defaults, harness), [defaults, harness]);
  const [open, setOpen] = useState<HarnessId | null>(null);

  useEffect(() => {
    if (antigravity.status === 'idle') {
      void checkAntigravity(false);
    }
  }, [antigravity.status, checkAntigravity]);
  const resetTips = useSettingsStore((s) => s.resetTips);
  const isTipsResetOffered = offersTipsReset({ promptTip: useFlag('prompt-tip'), inviteTip: useFlag('invite-tip'), blankFirstMoment: useFlag('blank-first-moment') });
  const [tipsState, setTipsState] = useState<ResetTipsRowProps['state']>('idle');
  const onResetTips = useCallback((): void => {
    setTipsState('resetting');
    resetTips().then(() => setTipsState('done'), () => setTipsState('failed'));
  }, [resetTips]);

  const onAgentChange = useCallback(
    (agent: HarnessId): void => {
      void setHarness(agent);
    },
    [setHarness],
  );
  const onSetUp = useCallback((target: HarnessId): void => {
    setOpen(target);
    redetectForSetup(target);
  }, []);
  const close = useCallback((): void => setOpen(null), []);
  const requestedSetup = useSettingsDialogStore((state) => state.setup);
  useEffect(() => {
    if (requestedSetup === null) return;
    onSetUp(requestedSetup);
    clearSettingsSetup();
  }, [requestedSetup, onSetUp]);

  const models = {
    value: selected.model,
    options: selected.options,
    onChange: (value: string | null): void => pickDefaultModel(setDefault, harness, selected, value),
  };
  const effort = {
    value: selected.effort,
    levels: selected.levels,
    onChange: (value: EffortLevel | null): void => pickDefaultEffort(setDefault, harness, value),
  };

  return (
    <VStack gap={6}>
      <SettingsNavigation value={pane} onChange={setPane} />
      {pane === 'experimental' ? (
        <ExperimentalPane value={codeEnabled} onChange={(enabled) => void setCodePanel(enabled)} isSaving={isSaving} saveFailed={saveFailed} />
      ) : <SettingsSections
        agent={harness}
        notifications={notifications}
        analytics={{ consent: telemetryConsent, value: analyticsEnabled, onChange: (enabled) => void setAnalytics(enabled), isSaving: isAnalyticsSaving, saveFailed: analyticsSaveFailed }}
        readiness={readiness}
        billingLabel={claudePlan === undefined ? undefined : claudeBillingLabel(claudePlan, agentSetupStrings())}
        onAgentChange={onAgentChange}
        onSetUp={onSetUp}
        models={models}
        effort={effort}
        {...(isTipsResetOffered ? { tips: { state: tipsState, onReset: onResetTips } } : {})}
        agentApps={<AgentAppsSettings />}
      />}
      {open === null ? null : open === 'antigravity' ? (
        <AntigravitySetupDialog
          state={antigravity}
          onClose={close}
          onRecheck={() => void checkAntigravity(true)}
        />
      ) : (
        <SetupDialogHost
          key={open}
          harness={open}
          entryPoint="settings"
          onClose={close}
          onSwitchHarness={() => onSetUp(open === 'claude' ? 'codex' : 'claude')}
        />
      )}
    </VStack>
  );
}
