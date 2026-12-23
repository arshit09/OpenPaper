import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { orderedTokens, resolveTokenValue, tokenCssName, TOKEN_TYPES, type TokenType } from '@openpaper/core';
import { useEditor } from '../../state/store.ts';
import { command } from '../../sync/session.ts';
import { Select } from '../../ui/Select.tsx';
import { DesignSystemSection } from './DesignSystemSection.tsx';

const LABELS: Record<TokenType, string> = {
  color: 'Colors',
  fontFamily: 'Font families',
  fontSize: 'Font sizes',
  fontWeight: 'Font weights',
  letterSpacing: 'Letter spacing',
  lineHeight: 'Line heights',
  opacity: 'Opacity',
  breakpoint: 'Breakpoints',
  container: 'Containers',
  spacing: 'Spacing',
  radius: 'Radius',
};

const PREFIX: Record<TokenType, string> = {
  color: 'color-',
  fontFamily: 'font-',
  fontSize: 'text-',
  fontWeight: 'font-weight-',
  letterSpacing: 'tracking-',
  lineHeight: 'leading-',
  opacity: 'opacity-',
  breakpoint: 'breakpoint-',
  container: 'container-',
  spacing: 'spacing-',
  radius: 'radius-',
};

export function TokensPanel() {
  const tokens = useEditor((s) => s.doc?.tokens ?? []);
  const [adding, setAdding] = useState<TokenType | null>(null);
  const [draft, setDraft] = useState({ name: '', value: '' });
  const ordered = orderedTokens(tokens);
  const startAdding = (type: TokenType) => {
    setAdding(type);
    setDraft({ name: PREFIX[type], value: '' });
  };
  /** Types with no tokens yet have no section (and no + button) of their own. */
  const missing = TOKEN_TYPES.filter((type) => adding !== type && !tokens.some((t) => t.type === type));

  return (
    <div className="op-scroll" style={{ flex: 1, padding: '8px 10px 24px' }}>
      <DesignSystemSection />
      <p className="op-label" style={{ margin: '2px 2px 10px', lineHeight: 1.5 }}>
        Tokens are CSS variables. Use them in styles as <code>var(--name)</code>. Agents read them with get_tokens.
      </p>
      {TOKEN_TYPES.map((type) => {
        const list = ordered.filter((t) => t.type === type);
        if (!list.length && adding !== type) return null;
        return (
          <div key={type} style={{ marginBottom: 14 }}>
            <div className="op-section-title" style={{ marginBottom: 4 }}>
              {LABELS[type]}
              <button className="op-icon-btn small" title={`Add ${LABELS[type].toLowerCase()}`} onClick={() => startAdding(type)}>
                <Plus size={13} />
              </button>
            </div>
            {list.map((t) => (
              <div key={t.id} className="op-row" style={{ height: 30 }}>
                {type === 'color' && (
                  <span className="op-swatch">
                    <span style={{ background: resolveTokenValue(t.value, tokens) }} />
                  </span>
                )}
                <code className="op-truncate" style={{ flex: 1, fontSize: 11 }} title={tokenCssName(t)}>
                  {tokenCssName(t)}
                </code>
                <input
                  className="op-input"
                  title={t.value}
                  style={{ width: 88, flex: 'none', fontFamily: 'var(--op-mono)', fontSize: 11 }}
                  defaultValue={t.value}
                  key={`${t.id}:${t.value}`}
                  onBlur={(e) => {
                    const value = e.currentTarget.value.trim();
                    if (value && value !== t.value) void command({ type: 'updateToken', name: tokenCssName(t), value }).catch(() => {});
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                />
                <button className="op-icon-btn small" title="Delete token" onClick={() => void command({ type: 'deleteToken', name: tokenCssName(t) }).catch(() => {})}>
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            {adding === type && (
              <form
                className="op-row"
                style={{ marginTop: 4 }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return;
                  e.preventDefault();
                  setAdding(null);
                }}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!draft.name.replace(/^--/, '').trim() || !draft.value.trim()) return;
                  // The server checks the value and the name (and says why it refuses).
                  command({ type: 'createToken', token: { type, name: draft.name, value: draft.value.trim() } }).then(
                    () => setAdding(null),
                    () => {}
                  );
                }}
              >
                <input className="op-input" autoFocus placeholder="name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                <input className="op-input" placeholder="value" style={{ width: 80, flex: 'none' }} value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
                <button className="op-btn primary compact" style={{ height: 26 }} type="submit">
                  Add
                </button>
                <button className="op-icon-btn small" type="button" title="Cancel (Esc)" aria-label="Cancel" onClick={() => setAdding(null)}>
                  <X size={12} />
                </button>
              </form>
            )}
          </div>
        );
      })}
      {!tokens.length && adding === null && (
        <div className="op-empty">
          No tokens yet.
          <div className="op-row" style={{ justifyContent: 'center', marginTop: 10, flexWrap: 'wrap' }}>
            {(['color', 'spacing', 'radius', 'fontSize'] as TokenType[]).map((t) => (
              <button key={t} className="op-btn outline" onClick={() => startAdding(t)}>
                <Plus size={13} /> {LABELS[t]}
              </button>
            ))}
          </div>
        </div>
      )}
      {tokens.length > 0 && missing.length > 0 && (
        <Select
          value={'' as TokenType}
          options={missing.map((type) => ({ value: type, label: LABELS[type] }))}
          placeholder="Add another kind of token…"
          aria-label="Add another kind of token"
          onChange={startAdding}
        />
      )}
    </div>
  );
}
