import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { getState, setState, useEditor, type ConfirmQuestion, type EditorState, type TextQuestion } from '../state/store.ts';
import { useEscape } from './useEscape.ts';

let questionId = 0;

/** Resolves with the answer, or null when it was cancelled. Asking again cancels the question before it. */
function ask(question: TextQuestion | ConfirmQuestion): Promise<string | null> {
  getState().asking?.answer(null);
  const before = document.activeElement as HTMLElement | null;
  return new Promise((resolve) => {
    setState({
      asking: {
        id: ++questionId,
        question,
        answer: (text) => {
          setState({ asking: null });
          // Back to the button or card that asked, as the browser's own dialogs do.
          before?.focus?.();
          resolve(text);
        },
      },
    });
  });
}

/** Ask for a short text in a dialog of our own, in place of the browser's prompt(): the trimmed text, or null. */
export const askText = (question: TextQuestion): Promise<string | null> => ask(question);

/** Ask whether to go ahead in a dialog of our own, in place of the browser's confirm(). */
export const askConfirm = async (question: ConfirmQuestion): Promise<boolean> => (await ask(question)) !== null;

export function AskDialog() {
  const asking = useEditor((s) => s.asking);
  return asking && <Question key={asking.id} {...asking} />;
}

function Question({ question, answer }: NonNullable<EditorState['asking']>) {
  const confirming = 'message' in question ? question : null;
  const [text, setText] = useState('value' in question ? question.value : '');
  const messageId = useId();
  const cancel = () => answer(null);
  useEscape(cancel);
  return (
    <div className="op-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <form
        className="op-dialog"
        role={confirming ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-label={question.title}
        aria-describedby={confirming ? messageId : undefined}
        style={{ width: 'min(400px, 100%)' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (confirming || text.trim()) answer(text.trim());
        }}
      >
        <header>
          <span>{question.title}</span>
          <button type="button" className="op-icon-btn" title="Close" aria-label="Close" onClick={cancel}>
            <X size={16} />
          </button>
        </header>
        <div className="body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {'message' in question ? (
            <p id={messageId} style={{ margin: 0, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
              {question.message}
            </p>
          ) : (
            <label className="op-field">
              <span className="op-label">{question.label}</span>
              <input className="op-input" autoFocus value={text} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setText(e.target.value)} spellCheck={false} />
            </label>
          )}
          <div className="footer">
            <button type="button" className="op-btn" autoFocus={confirming?.danger} onClick={cancel}>
              {confirming?.cancel ?? 'Cancel'}
            </button>
            <button type="submit" className={`op-btn ${confirming?.danger ? 'outline danger' : 'primary'}`} autoFocus={!!confirming && !confirming.danger} disabled={!confirming && !text.trim()}>
              {question.submit}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
