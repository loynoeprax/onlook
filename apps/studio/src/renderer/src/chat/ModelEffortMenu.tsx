import { useRef } from 'react';
import type { HarnessId } from '@studio/events';
import type { ButtonProps } from '@astryxdesign/core/Button';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Submenu } from '../menu/Submenu.jsx';
import { MENU_ITEM_STYLE, MenuHeading, MenuRow } from '../menu/composerMenuRow.js';
import { t } from '@studio/i18n';
import { MENU_PANEL } from '../menu/surface.js';
import { usePopoverMenu } from '../menu/usePopoverMenu.js';
import type { ComposerModelRow } from './composerControls.js';
import type { ComposerPermissionControl } from './composerControls.js';
import { PermissionRow } from './PermissionRow.js';
import { modelMarkIcon } from '../icons/glyphs.js';
import '../workbench/workbench.css';

const POPOUT_ITEM_STYLE = { minWidth: 110 } as const;

export interface ComposerAgentAction {
  harness: HarnessId;
  ready: boolean;
  isDisabled: boolean;
  onClick: () => void;
}

interface ComposerEngineOption {
  harness: HarnessId;
  label: string;
  isSelected: boolean;
  isDisabled: boolean;
  onSelect: () => void;
}

export interface ComposerEnginePicker {
  needsInitialPick: boolean;
  options: readonly ComposerEngineOption[];
}

export function ModelEffortMenu({
  icon,
  label,
  size,
  testId,
  modelRows,
  isDisabled,
  buttonStyle,
  permission,
  agentAction,
  enginePicker,
}: {
  icon: IconType;
  label: string;
  size: number;
  testId: string;
  modelRows: ComposerModelRow[];
  isDisabled: boolean;
  buttonStyle?: ButtonProps['style'];
  permission?: ComposerPermissionControl;
  agentAction?: ComposerAgentAction;
  enginePicker?: ComposerEnginePicker;
}): React.JSX.Element {
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const menu = usePopoverMenu({ hasSubmenus: true });

  function closeAll(): void {
    menu.hide();
  }

  return (
    <>
      <button
        type="button"
        ref={(el: HTMLButtonElement | null) => {
          buttonRef.current = el;
          menu.triggerRef(el);
        }}
        className="wb-composer-icon-btn"
        title={label}
        aria-label={label}
        disabled={
          isDisabled &&
          (permission === undefined || permission.rows.length === 0) &&
          agentAction === undefined &&
          enginePicker === undefined
        }
        style={{ position: 'relative', ...buttonStyle }}
        aria-haspopup="menu"
        aria-expanded={menu.isOpen}
        data-active={menu.isOpen ? 'true' : undefined}
        data-testid={testId}
        onClick={() => {
          if (menu.isOpen) {
            closeAll();
          } else {
            menu.openAndFocus();
          }
        }}
        onKeyDown={menu.onTriggerKeyDown}
      >
        {/* `inherit` rides the button's ink, so the glyph brightens on hover. */}
        <Icon icon={icon} color="inherit" style={{ width: size, height: size, flexShrink: 0 }} />
        {enginePicker?.needsInitialPick && (
          <span
            className="wb-breathe-dot"
            aria-hidden="true"
            style={{ position: 'absolute', top: 3, right: 3, width: 6, height: 6 }}
          />
        )}
      </button>
      {menu.render(
        <div
          {...menu.list}
          aria-label={t('chat.composer.menu.label')}
          style={MENU_PANEL}
        >
          {modelRows.length > 0 && <MenuHeading label={t('chat.composer.menu.heading')} />}
          {modelRows.map((row) => {
            const menuRow = (
              <MenuRow
                label={row.label}
                isSelected={row.isSelected}
                hasPopout={row.effortOptions.length > 0}
                testId="chat-model-row"
                value={row.value}
                onClick={() => {
                  row.onClick();
                  closeAll();
                }}
              />
            );
            if (row.effortOptions.length === 0) {
              return <div key={row.label}>{menuRow}</div>;
            }
            return (
              // `Submenu` carries no hover timers; open/close timers flashed the previous row's options.
              <Submenu
                key={row.label}
                label={t('chat.composer.effort.menu.label', { model: row.label })}
                isParentOpen={menu.isOpen}
                row={menuRow}
              >
                <MenuHeading label={t('chat.composer.effort.menu.heading')} />
                {row.effortOptions.map((option) => (
                  <MenuRow
                    key={option.level ?? 'default'}
                    label={option.label}
                    isSelected={option.isSelected}
                    style={POPOUT_ITEM_STYLE}
                    testId="chat-effort-row"
                    value={option.level ?? 'default'}
                    onClick={() => {
                      option.onClick();
                      closeAll();
                    }}
                  />
                ))}
              </Submenu>
            );
          })}
          {enginePicker !== undefined && (
            <div
              role="group"
              style={
                modelRows.length > 0
                  ? {
                      borderBlockStart: 'var(--border-width) solid var(--color-border)',
                      marginBlockStart: 'var(--spacing-1)',
                      paddingBlockStart: 'var(--spacing-1)',
                    }
                  : undefined
              }
            >
              <MenuHeading label="AI Engine" />
              {enginePicker.options.map((opt) => (
                <MenuRow
                  key={opt.harness}
                  label={opt.label}
                  icon={modelMarkIcon(opt.harness)}
                  style={{ ...MENU_ITEM_STYLE, cursor: opt.isDisabled ? 'default' : 'pointer' }}
                  isSelected={opt.isSelected}
                  isDisabled={opt.isDisabled}
                  testId={`chat-engine-${opt.harness}`}
                  value={opt.harness}
                  onClick={() => {
                    if (opt.isDisabled) return;
                    closeAll();
                    opt.onSelect();
                  }}
                />
              ))}
            </div>
          )}
          {agentAction === undefined ? null : (
            <div role="group" style={modelRows.length > 0 || enginePicker !== undefined ? { borderBlockStart: 'var(--border-width) solid var(--color-border)', marginBlockStart: 'var(--spacing-1)', paddingBlockStart: 'var(--spacing-1)' } : undefined}>
              <MenuRow
                label={t(agentAction.ready ? 'chat.error.useOther' : 'chat.error.setUpOther', { other: t(agentAction.harness === 'codex' ? 'agent.name.codex' : agentAction.harness === 'antigravity' ? 'agent.name.antigravity' : 'agent.name.claude') })}
                {...(agentAction.ready ? { description: t('chat.composer.agent.consequence') } : {})}
                icon={modelMarkIcon(agentAction.harness)}
                style={{ ...MENU_ITEM_STYLE, cursor: agentAction.isDisabled ? 'default' : 'pointer' }}
                isSelected={false}
                isDisabled={agentAction.isDisabled}
                testId="chat-switch-agent"
                value={agentAction.harness}
                onClick={() => {
                  if (agentAction.isDisabled) return;
                  closeAll();
                  agentAction.onClick();
                }}
              />
            </div>
          )}
          {permission?.label === undefined ? null : <PermissionRow control={permission} />}
        </div>,
        { placement: 'below', alignment: 'center' },
      )}
    </>
  );
}
