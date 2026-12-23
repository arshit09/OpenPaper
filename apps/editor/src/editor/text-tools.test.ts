import { describe, expect, it } from 'vitest';
import { renameAll } from './batch-rename.ts';
import { countMatches, queryPattern, replaceInText } from './find-text.ts';
import { calculate, readEntry, splitValue, stepValue } from './number-field.ts';

describe('number fields', () => {
  it('works out sums', () => {
    expect(calculate('100+20')).toBe(120);
    expect(calculate('(10 + 2) * 3 - 6 / 2')).toBe(33);
    expect(calculate('2^3')).toBe(8);
    expect(calculate('-4*-2')).toBe(8);
    expect(calculate('10px*2')).toBe(20);
    expect(calculate('1/0')).toBeNull();
    expect(calculate('auto')).toBeNull();
    expect(calculate('10+')).toBeNull();
  });
  it('reads what was typed', () => {
    expect(readEntry('24', '16px', 'px')).toBe('24px');
    expect(readEntry('-24', '16px', 'px')).toBe('-24px');
    expect(readEntry('50%', '16px', 'px')).toBe('50%');
    expect(readEntry('1200/3', undefined, 'px')).toBe('400px');
    expect(readEntry('fit-content', '16px', 'px')).toBe('fit-content');
    expect(readEntry('calc(100% - 20px)', '16px', 'px')).toBe('calc(100% - 20px)');
    expect(readEntry('8px 16px', '', 'px')).toBe('8px 16px');
    expect(readEntry('1.5', '', '')).toBe('1.5');
    expect(readEntry('var(--size)', '', 'px')).toBe('var(--size)');
  });
  it('changes the current value', () => {
    expect(readEntry('*2', '16px', 'px')).toBe('32px');
    expect(readEntry('+10', '-4px', 'px')).toBe('6px');
    expect(readEntry('/4', '50%', 'px')).toBe('12.5%');
    expect(readEntry('Mixed-5', '20px', 'px')).toBe('15px');
    expect(readEntry('+10', undefined, 'px')).toBe('10px');
  });
  it('steps with the arrow keys', () => {
    expect(stepValue('16px', 1, 1, 'px')).toBe('17px');
    expect(stepValue('', -10, 1, 'px')).toBe('-10px');
    expect(stepValue('0.3', 1, 0.1, '', 0)).toBe('0.4');
    expect(stepValue('0.02em', 1, 0.01, 'em')).toBe('0.03em');
    expect(stepValue('5px', -10, 1, 'px', 0)).toBe('0px');
    expect(stepValue('fit-content', 1, 1, 'px')).toBeNull();
    expect(splitValue('12.5px')).toEqual({ n: 12.5, unit: 'px' });
  });
});

describe('batch rename', () => {
  const names = ['Card 1', 'Card 2', 'Button'];
  it('numbers up and down with leading zeros', () => {
    expect(renameAll(names, { match: '', to: 'Item $n', start: 1 })).toEqual(['Item 1', 'Item 2', 'Item 3']);
    expect(renameAll(names, { match: '', to: '$NN', start: 9 })).toEqual(['11', '10', '09']);
  });
  it('keeps the name with $&, and replaces a part of it', () => {
    expect(renameAll(names, { match: '', to: '$& copy', start: 1 })).toEqual(['Card 1 copy', 'Card 2 copy', 'Button copy']);
    expect(renameAll(names, { match: 'Card (\\d)', to: 'Tile $1', start: 1 })).toEqual(['Tile 1', 'Tile 2', 'Button']);
    expect(renameAll(['a (b'], { match: '(b', to: 'c', start: 1 })).toEqual(['a c']);
  });
  it('leaves a name that would be empty', () => {
    expect(renameAll(names, { match: 'Button', to: '', start: 1 })).toEqual(names);
    expect(renameAll(names, { match: '', to: '', start: 1 })).toEqual(names);
  });
});

describe('find and replace', () => {
  const q = (text: string, more = {}) => queryPattern({ text, matchCase: false, wholeWord: false, ...more })!;
  it('matches by case and whole word', () => {
    expect(countMatches('Sign in, sign up, signal', q('sign'))).toBe(3);
    expect(countMatches('Sign in, sign up, signal', q('sign', { wholeWord: true }))).toBe(2);
    expect(countMatches('Sign in, sign up, signal', q('Sign', { matchCase: true }))).toBe(1);
    expect(countMatches('café cafés', q('café', { wholeWord: true }))).toBe(1);
    expect(countMatches('a.b axb', q('a.b'))).toBe(1);
    expect(queryPattern({ text: '', matchCase: false, wholeWord: false })).toBeNull();
  });
  it('replaces literally', () => {
    expect(replaceInText({ textValue: 'Pay $5 now' }, q('$5'), '$&$1')).toEqual({ text: 'Pay $&$1 now', count: 1 });
    expect(replaceInText({ textValue: 'abc' }, q('x'), 'y')).toBeNull();
  });
  it('keeps styled parts, also when a match crosses them', () => {
    const node = { textValue: 'Hello world', textRuns: [{ text: 'Hel', styles: { color: 'red' } }, { text: 'lo world' }] };
    expect(replaceInText(node, q('hello'), 'Hi')).toEqual({ text: 'Hi world', count: 1, runs: [{ text: 'Hi', styles: { color: 'red' } }, { text: ' world' }] });
  });
});
