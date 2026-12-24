import { useMemo } from 'react';
import { Component as ComponentIcon, CornerDownRight, MousePointerClick, RotateCcw, Unlink } from 'lucide-react';
import { displayName, instancesOf, readerOf, type NodeRecord } from '@openpaper/core';
import { useEditor } from '../../state/store.ts';
import { Select } from '../../ui/Select.tsx';
import { commandById, runCommand } from '../commands.ts';
import { componentList, hasOverrides, mainOf, selectInstances, swapInstances } from '../component-actions.ts';
import { Section } from './fields.tsx';

function CommandButton({ id, icon: Icon }: { id: string; icon: typeof Unlink }) {
  const c = commandById(id)!;
  return (
    <button className="op-icon-btn small" title={`${c.label}${c.keys ? ` (${c.keys})` : ''}`} aria-label={c.label} onClick={() => runCommand(c)}>
      <Icon size={13} />
    </button>
  );
}

/** What is changed on a layer of an instance, in words. */
function changesOf(node: NodeRecord): string {
  const keys = node.instance?.changed ?? [];
  const names = keys.map((k) => (k.startsWith('styles.') ? k.slice(7).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`) : k === 'visible' ? 'visibility' : k === 'label' ? 'name' : k));
  return names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ');
}

/** For a component: its instances. For an instance: which component it is, and the way back to it. */
export function ComponentSection({ nodes }: { nodes: NodeRecord[] }) {
  const doc = useEditor((s) => s.doc)!;
  const first = nodes[0]!;
  const components = useMemo(() => componentList(doc), [doc]);
  if (nodes.length === 1 && first.isComponent) {
    const count = instancesOf(readerOf(doc), first.id).length;
    return (
      <Section title="Component">
        <div className="op-row">
          <span className="op-label" style={{ flex: 1 }}>
            {count ? `${count} instance${count === 1 ? ' follows' : 's follow'} it` : 'Copies of it will follow it'}
          </span>
          {count > 0 && (
            <button className="op-icon-btn small" title="Select its instances on this page" aria-label="Select its instances on this page" onClick={() => selectInstances(first.id)}>
              <MousePointerClick size={13} />
            </button>
          )}
        </div>
      </Section>
    );
  }
  const mains = nodes.map((n) => mainOf(doc, n));
  if (mains.every(Boolean)) {
    const same = mains.every((m) => m === mains[0]);
    // One inside another instance is swapped in that component.
    const nested = nodes.some((n) => doc.nodes[n.parentId ?? '']?.instance);
    return (
      <Section
        title="Instance"
        right={
          <span style={{ display: 'flex' }}>
            {nodes.some((n) => hasOverrides(doc, n)) && <CommandButton id="reset-instance" icon={RotateCcw} />}
            {same && <CommandButton id="go-to-component" icon={CornerDownRight} />}
            <CommandButton id="detach-instance" icon={Unlink} />
          </span>
        }
      >
        <Select
          title="Swap for another component"
          aria-label="Component"
          disabled={nested}
          value={same ? mains[0]!.id : ''}
          placeholder="Mixed"
          options={components.map((c) => ({ value: c.id, label: displayName(c), icon: <ComponentIcon size={12} /> }))}
          onChange={swapInstances}
        />
      </Section>
    );
  }
  if (nodes.length === 1 && first.instance) {
    const changed = changesOf(first);
    return (
      <Section
        title="In an instance"
        right={
          <span style={{ display: 'flex' }}>
            {hasOverrides(doc, first) && <CommandButton id="reset-instance" icon={RotateCcw} />}
            <CommandButton id="go-to-component" icon={CornerDownRight} />
          </span>
        }
      >
        <span className="op-label" style={{ lineHeight: 1.5 }}>
          {changed ? `Changed here: ${changed}` : 'Follows its component'}
        </span>
      </Section>
    );
  }
  return null;
}
