import { describe, it, expect } from 'vitest';
import { parseMarkdown } from '../src/ui/Markdown.js';
import { highlight } from '../src/ui/highlight.js';

describe('markdown parsing', () => {
  it('parses headings, paragraphs, lists, quotes and rules', () => {
    const blocks = parseMarkdown(
      ['# Title', '', 'A paragraph with **bold**.', '', '- one', '- two', '', '> quoted', '', '---'].join('\n'),
    );
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 1, text: 'Title' });
    expect(blocks.some((block) => block.type === 'paragraph')).toBe(true);
    const list = blocks.find((block) => block.type === 'list');
    expect(list).toMatchObject({ type: 'list', ordered: false });
    expect(blocks.some((block) => block.type === 'quote')).toBe(true);
    expect(blocks.some((block) => block.type === 'hr')).toBe(true);
  });

  it('parses fenced code with a language', () => {
    const blocks = parseMarkdown(['```ts', 'const x = 1;', '```'].join('\n'));
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: 'code', lang: 'ts', code: 'const x = 1;' });
  });

  it('parses ordered lists and checkboxes', () => {
    const blocks = parseMarkdown(['1. first', '2. second', '', 'Some text', '', '- [ ] todo', '- [x] done'].join('\n'));
    const lists = blocks.filter((block) => block.type === 'list');
    expect(lists).toHaveLength(2);
    expect(lists[0]).toMatchObject({ ordered: true });
    expect(lists[0]?.type === 'list' && lists[0].items).toHaveLength(2);
    expect(lists[1]?.type === 'list' && lists[1].items.map((item) => item.text)).toEqual(['[ ] todo', '[x] done']);
  });

  it('detects GitHub-style tables', () => {
    const blocks = parseMarkdown(['| Name | Value |', '| --- | --- |', '| a | 1 |'].join('\n'));
    expect(blocks[0]).toMatchObject({
      type: 'table',
      header: ['Name', 'Value'],
      rows: [['a', '1']],
    });
  });

  it('does not treat a pipe in prose as a table', () => {
    const blocks = parseMarkdown('a | b is not a table');
    expect(blocks[0]?.type).toBe('paragraph');
  });
});

describe('syntax highlighting', () => {
  it('tokenizes TypeScript keywords, strings and comments', () => {
    const lines = highlight('const x = "hi"; // note', 'ts');
    const tokens = lines.flat();
    expect(tokens.some((token) => token.kind === 'keyword' && token.text === 'const')).toBe(true);
    expect(tokens.some((token) => token.kind === 'string' && token.text === '"hi"')).toBe(true);
    expect(tokens.some((token) => token.kind === 'comment' && token.text.includes('note'))).toBe(true);
  });

  it('handles block comments and Python comments', () => {
    const js = highlight('/* a\nb */ const x = 1', 'js').flat();
    expect(js.filter((token) => token.kind === 'comment').length).toBeGreaterThanOrEqual(2);
    const py = highlight('def f():\n    # hello\n    return 1', 'py').flat();
    expect(py.some((token) => token.kind === 'comment' && token.text.includes('hello'))).toBe(true);
    expect(py.some((token) => token.kind === 'keyword' && token.text === 'def')).toBe(true);
  });

  it('does not throw on unknown languages or empty input', () => {
    expect(highlight('', 'unknown').length).toBe(1);
    expect(highlight('plain text', 'text').flat().length).toBeGreaterThan(0);
  });
});
