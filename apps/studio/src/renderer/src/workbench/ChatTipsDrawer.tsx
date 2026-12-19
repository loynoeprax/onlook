import { useEffect, useRef } from 'react';
import { t, type StringKey } from '@studio/i18n';
import { CloseSmallIcon, GlyphSearch, GlyphTipsHotkeys, GlyphTipsPrompts, GlyphTryPrompt } from '../icons/glyphs.js';
import { requestComposerText } from '../chat/composerRequest.js';
import { useSettingsStore } from '../settings/store.js';
import { studio } from '../bridge.js';
import { telemetryProjectFields } from '../workspace/store.js';
import { TABS, promptsFor, type TipPrompt } from '../tips/content.js';
import { filterHotkeys } from '../tips/HotkeyList.js';
import { HOTKEYS, shownHotkeys } from '../tips/hotkeys.js';
import { KeyCombo } from '../tips/KeyCombo.js';
import { closeTips, setTipsQuery, setTipsTab, setTipsView, useTipsStore } from '../tips/store.js';
import './workbench.css';

function filterPrompts(prompts: readonly TipPrompt[], query: string): TipPrompt[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [...prompts];
  return prompts.filter((p) => [p.title, p.blurb, ...p.tries].some((key) => t(key).toLowerCase().includes(q)));
}

/**
 * Docked inside the right-hand chat panel so prompt templates and shortcuts stay
 * next to the composer instead of opening a full-screen modal over the canvas.
 */
export function ChatTipsDrawer(): React.JSX.Element | null {
  const isOpen = useTipsStore((s) => s.isOpen);
  const view = useTipsStore((s) => s.view);
  const tab = useTipsStore((s) => s.tab);
  const query = useTipsStore((s) => s.query);
  const codeEnabled = useSettingsStore((s) => s.experimentalCodePanel);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeTips();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  if (!isOpen) return null;

  const prompts = filterPrompts(promptsFor(tab), query);
  const hotkeys = filterHotkeys(shownHotkeys(HOTKEYS, { codeEnabled }), query);

  const handleInsertPrompt = (prompt: TipPrompt, key: StringKey): void => {
    const text = t(key);
    requestComposerText(text);
    closeTips();
    studio().telemetryEvent({
      event: 'tips_prompt_chosen',
      properties: { ...telemetryProjectFields(), tip_id: prompt.id },
    });
  };

  return (
    <div
      className="wb-chat-tips-drawer"
      data-testid="chat-tips-drawer"
      role="region"
      aria-label="Prompt Templates & Shortcuts"
    >
      <div className="wb-chat-tips-head">
        <div className="wb-chat-tips-mode">
          <button
            type="button"
            className="wb-chat-tips-mode-btn"
            data-active={view === 'prompts' ? 'true' : undefined}
            onClick={() => setTipsView('prompts')}
          >
            <GlyphTipsPrompts mode="raw" size={13} color="inherit" />
            <span>Templates</span>
          </button>
          <button
            type="button"
            className="wb-chat-tips-mode-btn"
            data-active={view === 'hotkeys' ? 'true' : undefined}
            onClick={() => setTipsView('hotkeys')}
          >
            <GlyphTipsHotkeys mode="raw" size={13} color="inherit" />
            <span>Shortcuts</span>
          </button>
        </div>
        <button
          type="button"
          className="wb-composer-icon-btn"
          aria-label="Close templates"
          title="Close (Esc)"
          onClick={closeTips}
        >
          <CloseSmallIcon width={15} height={15} />
        </button>
      </div>

      <div className="wb-chat-tips-search-wrap">
        <label className="wb-chat-tips-search">
          <GlyphSearch mode="raw" size={13} color="inherit" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setTipsQuery(e.target.value)}
            placeholder={view === 'prompts' ? 'Filter prompt templates…' : 'Filter shortcuts…'}
            aria-label={view === 'prompts' ? 'Filter prompt templates' : 'Filter shortcuts'}
          />
        </label>
        {view === 'prompts' && (
          <div className="wb-chat-tips-tabs" role="tablist">
            {TABS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                className="wb-chat-tips-tab"
                aria-selected={entry.id === tab}
                data-active={entry.id === tab ? 'true' : undefined}
                onClick={() => setTipsTab(entry.id)}
              >
                {t(entry.label)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="wb-chat-tips-body">
        {view === 'prompts' ? (
          prompts.length === 0 ? (
            <div className="wb-chat-tips-empty">No templates match &ldquo;{query}&rdquo;.</div>
          ) : (
            prompts.map((prompt) => (
              <div key={prompt.id} className="wb-chat-tips-card">
                <div className="wb-chat-tips-card-title">{t(prompt.title)}</div>
                <div className="wb-chat-tips-card-blurb">{t(prompt.blurb)}</div>
                <div className="wb-chat-tips-chips">
                  {prompt.tries.map((tryKey) => (
                    <button
                      key={tryKey}
                      type="button"
                      className="wb-chat-tips-chip"
                      onClick={() => handleInsertPrompt(prompt, tryKey)}
                    >
                      <span className="wb-chat-tips-chip-text">{t(tryKey)}</span>
                      <GlyphTryPrompt mode="raw" size={12} color="inherit" style={{ flexShrink: 0, opacity: 0.65 }} />
                    </button>
                  ))}
                </div>
              </div>
            ))
          )
        ) : hotkeys.length === 0 ? (
          <div className="wb-chat-tips-empty">No shortcuts match &ldquo;{query}&rdquo;.</div>
        ) : (
          hotkeys.map((group) => (
            <div key={group.label} className="wb-chat-tips-card">
              <div className="wb-chat-tips-card-title">{t(group.label)}</div>
              <div className="wb-chat-tips-hotkeys">
                {group.rows.map((row) => (
                  <div key={row.id} className="wb-chat-tips-hotkey-row">
                    <span>{t(row.label)}</span>
                    <span className="wb-chat-tips-hotkey-keys">
                      {row.combos[0] ? <KeyCombo keys={row.combos[0]} /> : null}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
