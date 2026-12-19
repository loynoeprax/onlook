import { useRef } from 'react';
import type { ButtonProps } from '@astryxdesign/core/Button';
import { GlyphShield } from '../icons/glyphs.js';
import { MenuHeading, MenuRow } from '../menu/composerMenuRow.js';
import { t } from '@studio/i18n';
import { MENU_PANEL } from '../menu/surface.js';
import { usePopoverMenu } from '../menu/usePopoverMenu.js';
import type { ComposerPermissionRow } from './composerControls.js';
import '../workbench/workbench.css';

export function PermissionModeMenu({
  label,
  rows,
  isDisabled,
  buttonStyle,
}: {
  label: string;
  rows: ComposerPermissionRow[];
  isDisabled: boolean;
  buttonStyle?: ButtonProps['style'];
}): React.JSX.Element {
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  // The selector the model menu walks, so a flyout added here would not capture Up/Down (ONL-2146).
  const menu = usePopoverMenu({ hasSubmenus: true });

  return (
    <>
      <button
        type="button"
        ref={(el: HTMLButtonElement | null) => {
          buttonRef.current = el;
          menu.triggerRef(el);
        }}
        className="wb-composer-icon-btn"
        title={`Mode: ${label}`}
        aria-label={`Mode: ${label}`}
        disabled={isDisabled}
        style={buttonStyle}
        aria-haspopup={isDisabled ? undefined : 'menu'}
        aria-expanded={isDisabled ? undefined : menu.isOpen}
        data-active={menu.isOpen ? 'true' : undefined}
        data-testid="chat-permission-mode"
        onClick={() => {
          if (menu.isOpen) {
            menu.hide();
          } else {
            menu.openAndFocus();
          }
        }}
        onKeyDown={menu.onTriggerKeyDown}
      >
        <GlyphShield mode="raw" size={16} color="inherit" />
      </button>
      {/* One offered mode is no choice: the trigger shows the posture and opens nothing (ONL-2190). */}
      {isDisabled
        ? null
        : menu.render(
            <div
              {...menu.list}
              aria-label={t('chat.composer.mode.menu.label')}
              style={MENU_PANEL}
            >
              <MenuHeading label={t('chat.composer.mode.menu.heading')} />
              {rows.map((row) => (
                <MenuRow
                  key={row.value}
                  label={row.label}
                  isSelected={row.isSelected}
                  testId="chat-permission-mode-row"
                  value={row.value}
                  onClick={() => {
                    row.onClick();
                    menu.hide();
                  }}
                />
              ))}
            </div>,
            { placement: 'below', alignment: 'center' },
          )}
    </>
  );
}
