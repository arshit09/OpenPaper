import { useState } from 'react';
import { X } from 'lucide-react';
import { getState, setState, useEditor, type EditorState, type TextQuestion } from '../state/store.ts';
import { useEscape } from './useEscape.ts';

let questionId = 0;

/**
 * Ask for a short text in a dialog of our own, in place of the browser's prompt(). Resolves with the
 * trimmed text, or null when it was cancelled. Asking again cancels the question before it.
 */
export function askText(question: TextQuestion): Promise<string | null> {
  getState().asking?.answer(null);
  const before = document.activeElement as HTMLElement | null;
  return new Promise((resolve) => {
    setState({
      asking: {
        ...question,
        id: ++questionId,
        answer: (text) => {
          setState({ asking: null });
          // Back to the button or card that asked, as the browser's own prompt does.
          before?.focus?.();
          resolve(text);
        },
      },
    });
  });
}

export function AskDialog() {
  const asking = useEditor((s) => s.asking);
  return asking && <Question key={asking.id} question={asking} />;
}

function Question({ question: { title, label, value, submit, answer } }: { question: NonNullable<EditorState['asking']> }) {
  const [text, setText] = useState(value);
  const cancel = () => answer(null);
  useEscape(cancel);
  return (
    <div className="op-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <form
        className="op-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ width: 'min(400px, 100%)' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) answer(text.trim());
        }}
      >
        <header>
          <span>{title}</span>
          <button type="button" className="op-icon-btn" title="Close" aria-label="Close" onClick={cancel}>
            <X size={16} />
          </button>
        </header>
        <div className="body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <label className="op-field">
            <span className="op-label">{label}</span>
            <input className="op-input" autoFocus value={text} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setText(e.target.value)} spellCheck={false} />
          </label>
          <div className="footer">
            <button type="button" className="op-btn" onClick={cancel}>
              Cancel
            </button>
            <button type="submit" className="op-btn primary" disabled={!text.trim()}>
              {submit}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
