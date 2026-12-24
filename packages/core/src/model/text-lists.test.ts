import { describe, expect, it } from 'vitest';
import {
  blocksHtml,
  createDocument,
  generateJsx,
  listKind,
  nodesToHtml,
  normalizeLists,
  readerOf,
  runCommand,
  textBlocks,
  Transaction,
  type EditorCommand,
  type NodeRecord,
  type PaperDocument,
  type TextListLine,
} from '../index.ts';

const b = (level = 0): TextListLine => ({ type: 'bullet', ...(level ? { level } : {}) });
const n = (level = 0): TextListLine => ({ type: 'number', ...(level ? { level } : {}) });
const more = (line: TextListLine): TextListLine => ({ ...line, continued: true });

function apply(doc: PaperDocument, cmd: EditorCommand) {
  const tx = new Transaction(doc);
  const { ids } = runCommand(tx, cmd, { userName: 'You' }) as { ids?: string[] };
  return { doc: tx.commit().doc, ids: ids ?? [] };
}

const run = (doc: PaperDocument, cmd: EditorCommand) => apply(doc, cmd).doc;

function insert(html: string, base: PaperDocument = createDocument({ name: 'F' })) {
  const { doc, ids } = apply(base, { type: 'insertHtml', html, parentId: base.pages[base.pageList[0]!.id]!.rootId });
  return { doc, node: doc.nodes[ids[0]!]! };
}

const lines = (node: NodeRecord) => ({ text: node.textValue, lists: node.textLists });

describe('text lists', () => {
  it('stores a clean list per line', () => {
    expect(normalizeLists([b(3), b(5), null, more(n()), n(1)], 'a\nb\nc\nd\ne')).toEqual([b(), b(1), null, n(), n(1)]);
    expect(normalizeLists([b(), more(n(4))], 'a\nb')).toEqual([b(), more(b())]);
    expect(normalizeLists([b(), b(), b()], 'a')).toEqual([b()]);
    expect(normalizeLists([null, null], 'a\nb')).toBeUndefined();
    expect(normalizeLists([b()], '')).toBeUndefined();
  });

  it('renders nested lists, continued items and plain lines', () => {
    const html = blocksHtml(textBlocks({ textValue: 'Intro\none\nstill one\ndeep\ntwo\n\nend', textLists: [null, b(), more(b()), n(1), b(), b(), null] })!);
    expect(html).toBe(
      '<div>Intro</div><ul style="margin: 0; padding-inline-start: 1.5em; list-style-type: disc;"><li>one<br>still one' +
        '<ol style="margin: 0; padding-inline-start: 2em; list-style-type: lower-alpha;"><li>deep</li></ol></li><li>two</li><li><br></li></ul><div>end</div>'
    );
  });

  it('imports lists with markers as one text', () => {
    const { node } = insert('<ul style="color:#333;padding-left:20px"><li>Fast</li><li>With <b>bold</b><ol><li>first</li><li>second</li></ol></li>\n<li>a<br>b</li></ul>');
    expect(node.component).toBe('Text');
    expect(lines(node)).toEqual({ text: 'Fast\nWith bold\nfirst\nsecond\na\nb', lists: [b(), b(), n(1), n(1), b(), more(b())] });
    expect(node.textRuns?.find((r) => r.styles)).toEqual({ text: 'bold\n', styles: { fontWeight: '700' } });
    expect(node.styles.color).toBe('#333');
    expect(node.styles.paddingLeft).toBeUndefined();
  });

  it('takes lists as other apps copy them', () => {
    const { node } = insert(
      '<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:disc;font-size:11pt;"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;">One</span></p></li>' +
        '<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li style="list-style-type:circle;"><p style="margin-top:0pt;margin-bottom:0pt;">Two</p></li></ul></ul>'
    );
    expect(lines(node)).toEqual({ text: 'One\nTwo', lists: [b(), b(1)] });
  });

  it('keeps other lists as frames', () => {
    for (const html of [
      '<ul style="list-style:none"><li>Home</li><li>About</li></ul>',
      '<ul style="display:flex;gap:8px"><li>Home</li><li>About</li></ul>',
      '<ul><li style="padding:8px">Home</li><li>About</li></ul>',
      '<ul><li style="margin-bottom:8px">Home</li><li>About</li></ul>',
      '<ul><li><img src="https://example.com/a.png"></li><li>About</li></ul>',
      '<ul style="list-style-type:\'→ \'"><li>Home</li><li>About</li></ul>',
    ]) {
      const { node } = insert(html);
      expect(node.component, html).not.toBe('Text');
      expect(node.textLists).toBeUndefined();
    }
  });

  it('keeps the box of a list around its text', () => {
    const { doc, node } = insert('<ul style="padding:12px 16px 12px 32px;background:#eee"><li>A</li><li>B</li></ul>');
    expect(node.component).toBe('Frame');
    expect(node.children).toHaveLength(1);
    expect(lines(doc.nodes[node.children[0]!]!)).toEqual({ text: 'A\nB', lists: [b(), b()] });
  });

  it('survives a copy as HTML, with styles and blank lines', () => {
    const { doc, node } = insert('<div>Some text</div>');
    const text = 'Title\n\none  two\nx & y\n\nnested\n last';
    const lists = [null, null, b(), more(b()), n(), n(1), null];
    const next = run(doc, {
      type: 'setText',
      nodeId: node.id,
      text,
      runs: [{ text: 'Title', styles: { fontWeight: '700' } }, { text: text.slice(5) }],
      lists,
    });
    expect(lines(next.nodes[node.id]!)).toEqual({ text, lists });
    const html = nodesToHtml(readerOf(next), [node.id]);
    expect(html).toContain('<span style="font-weight: 700;">Title</span>');
    const { doc: pasted, node: copy } = insert(html, next);
    expect(copy.id).not.toBe(node.id);
    expect(lines(copy)).toEqual({ text, lists });
    expect(nodesToHtml(readerOf(pasted), [copy.id])).toBe(html);
  });

  it('exports lists as code', async () => {
    const { doc, node } = insert('<ul><li>Fast {x}</li><li>Deep<ol><li>one</li></ol></li></ul>');
    const jsx = await generateJsx(readerOf(doc), node.id, { format: 'inline-styles', includeNodeIds: false, includeRootPositioning: false });
    expect(jsx.slice(jsx.indexOf('<ul')).replace(/ style=\{\{.*?\}\}/g, '')).toBe(
      "<ul>\n        <li>Fast {'{'}x{'}'}</li>\n        <li>\n          Deep\n          <ol>\n            <li>one</li>\n          </ol>\n        </li>\n      </ul>\n    </div>\n  )"
    );
    expect(jsx).toContain("<ul style={{ listStyleType: 'disc', margin: '0', paddingInlineStart: '1.5em' }}>");
    const tw = await generateJsx(readerOf(doc), node.id, { format: 'tailwind', includeNodeIds: false, includeRootPositioning: false });
    expect(tw).toContain('<ol className="[margin:0] [padding-inline-start:2em] [list-style-type:lower-alpha]">');
  });

  it('keeps each line what it is when only the text changes', () => {
    const { doc, node } = insert('<ol><li>a</li><li>b</li></ol>');
    const say = (text: string) => lines(run(doc, { type: 'setText', nodeId: node.id, text }).nodes[node.id]!);
    expect(say('x\ny\nz')).toEqual({ text: 'x\ny\nz', lists: [n(), n(), n()] });
    expect(say('x')).toEqual({ text: 'x', lists: [n()] });
    expect(run(doc, { type: 'setText', nodeId: node.id, text: 'x\ny', lists: [] }).nodes[node.id]).not.toHaveProperty('textLists');
  });

  it('turns whole layers into lists and back', () => {
    const { doc, node } = insert('<div style="white-space:pre-wrap">a\n\nb</div>');
    const list = (d: PaperDocument, kind: 'bullet' | 'number' | null) => run(d, { type: 'setTextList', nodeIds: [node.id], list: kind });
    const bullets = list(doc, 'bullet');
    expect(bullets.nodes[node.id]!.textLists).toEqual([b(), null, b()]);
    expect(listKind(bullets.nodes[node.id]!)).toBe('bullet');
    expect(listKind(doc.nodes[node.id]!)).toBeNull();
    expect(list(bullets, 'number').nodes[node.id]!.textLists).toEqual([n(), null, n()]);
    expect(list(bullets, null).nodes[node.id]).not.toHaveProperty('textLists');
  });

  it('follows the component it is in', () => {
    const { doc, node } = insert('<div style="display:flex"><div>One</div></div>');
    const child = node.children[0]!;
    let d = run(doc, { type: 'createComponent', nodeIds: [node.id] });
    d = run(d, { type: 'duplicate', nodeIds: [node.id] });
    const copy = Object.values(d.nodes).find((x) => x.instance?.of === child)!;
    d = run(d, { type: 'setText', nodeId: child, text: 'One\nTwo', lists: [b(), b()] });
    expect(lines(d.nodes[copy.id]!)).toEqual({ text: 'One\nTwo', lists: [b(), b()] });
    d = run(d, { type: 'setTextList', nodeIds: [copy.id], list: 'number' });
    expect(d.nodes[copy.id]!.instance!.changed).toEqual(['text']);
    d = run(d, { type: 'setText', nodeId: child, text: 'Three' });
    expect(lines(d.nodes[copy.id]!)).toEqual({ text: 'One\nTwo', lists: [n(), n()] });
  });
});
