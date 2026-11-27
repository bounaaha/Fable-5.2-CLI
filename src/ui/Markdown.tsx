import React from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { useTheme, symbols, type Theme } from './theme.js';
import { highlight, type TokenKind } from './highlight.js';

type Block =
  | { type: 'paragraph'; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; ordered: boolean; items: Array<{ text: string; level: number }> }
  | { type: 'quote'; text: string }
  | { type: 'hr' }
  | { type: 'table'; header: string[]; rows: string[][] };

export function Markdown({ text, dim = false }: { text: string; dim?: boolean }): React.ReactElement {
  const theme = useTheme();
  const blocks = React.useMemo(() => parseMarkdown(text), [text]);
  return (
    <Box flexDirection="column">
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} theme={theme} dim={dim} />
      ))}
    </Box>
  );
}

function BlockView({ block, theme, dim }: { block: Block; theme: Theme; dim: boolean }): React.ReactElement {
  switch (block.type) {
    case 'heading':
      return (
        <Box marginTop={block.level <= 2 ? 1 : 0} marginBottom={block.level === 1 ? 0 : 0}>
          <Text
            bold
            color={block.level === 1 ? theme.accent : theme.text}
            dimColor={dim}
          >
            {inline(block.text, theme, dim)}
          </Text>
        </Box>
      );
    case 'code':
      return <CodeBlock lang={block.lang} code={block.code} theme={theme} />;
    case 'list':
      return (
        <Box flexDirection="column">
          {block.items.map((item, index) => {
            const checkbox = /^\[( |x|X)\]\s+/.exec(item.text);
            const body = checkbox ? item.text.slice(checkbox[0].length) : item.text;
            const marker = checkbox
              ? checkbox[1] === ' '
                ? '☐'
                : '☑'
              : block.ordered
                ? `${index + 1}.`
                : symbols.bullet;
            return (
              <Box key={index} marginLeft={item.level * 2} flexDirection="row">
                <Text color={theme.accent} dimColor={dim}>
                  {marker}{' '}
                </Text>
                <Box flexShrink={1}>
                  <Text wrap="wrap" color={theme.text} dimColor={dim}>
                    {inline(body, theme, dim)}
                  </Text>
                </Box>
              </Box>
            );
          })}
        </Box>
      );
    case 'quote':
      return (
        <Box flexDirection="row">
          <Text color={theme.accentDim}>{symbols.bar} </Text>
          <Box flexShrink={1}>
            <Text wrap="wrap" color={theme.dim} italic>
              {inline(block.text, theme, true)}
            </Text>
          </Box>
        </Box>
      );
    case 'hr':
      return <Text color={theme.border}>{'─'.repeat(40)}</Text>;
    case 'table':
      return <TableBlock header={block.header} rows={block.rows} theme={theme} />;
    case 'paragraph':
    default:
      return (
        <Box marginBottom={0}>
          <Text wrap="wrap" color={theme.text} dimColor={dim}>
            {inline(block.text, theme, dim)}
          </Text>
        </Box>
      );
  }
}

function CodeBlock({ lang, code, theme }: { lang: string; code: string; theme: Theme }): React.ReactElement {
  const lines = React.useMemo(() => highlight(code.replace(/\t/g, '  '), lang), [code, lang]);
  const colors: Record<TokenKind, string> = {
    plain: theme.text,
    keyword: theme.code.keyword,
    string: theme.code.string,
    comment: theme.code.comment,
    number: theme.code.number,
    function: theme.code.function,
    type: theme.code.type,
    property: theme.code.property,
    operator: theme.code.operator,
    builtin: theme.code.function,
  };
  return (
    <Box flexDirection="column" marginTop={0} marginBottom={1}>
      {lang ? <Text color={theme.faint}>{lang}</Text> : null}
      {lines.map((tokens, index) => (
        <Box key={index} flexDirection="row" flexShrink={1}>
          <Text color={theme.faint}>{symbols.bar} </Text>
          <Box flexShrink={1}>
            <Text wrap="truncate-end">
              {tokens.length === 0 ? ' ' : tokens.map((token, tokenIndex) => (
                <Text key={tokenIndex} color={colors[token.kind]}>
                  {token.text}
                </Text>
              ))}
            </Text>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

function TableBlock({ header, rows, theme }: { header: string[]; rows: string[][]; theme: Theme }): React.ReactElement {
  const columns = Math.max(header.length, ...rows.map((row) => row.length));
  const widths = Array.from({ length: columns }, (_, index) =>
    Math.min(
      36,
      Math.max(
        stringWidth(header[index] ?? ''),
        ...rows.map((row) => stringWidth(row[index] ?? '')),
        3,
      ),
    ),
  );
  const renderRow = (cells: string[], color: string, bold = false): React.ReactElement => (
    <Text color={color} bold={bold}>
      {cells.map((cell, index) => padCell(cell, widths[index]!)).join(' │ ')}
    </Text>
  );
  return (
    <Box flexDirection="column" marginY={0}>
      {renderRow(header, theme.accent, true)}
      <Text color={theme.border}>{widths.map((width) => '─'.repeat(width)).join('─┼─')}</Text>
      {rows.map((row, index) => (
        <Text key={index} color={theme.text}>
          {row.map((cell, cellIndex) => padCell(cell, widths[cellIndex]!)).join(' │ ')}
        </Text>
      ))}
    </Box>
  );
}

function padCell(cell: string, width: number): string {
  const clean = cell.replace(/\|/g, '\\|');
  const visible = stringWidth(clean);
  if (visible > width) return `${truncateWidth(clean, width - 1)}…`;
  return clean + ' '.repeat(Math.max(0, width - visible));
}

function truncateWidth(text: string, width: number): string {
  let out = '';
  for (const char of text) {
    if (stringWidth(out + char) > width) break;
    out += char;
  }
  return out;
}

/** Renders inline markdown into nested Ink Text elements. */
export function inline(text: string, theme: Theme, dim = false): React.ReactNode[] {
  const pattern =
    /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\n]+\*|_[^_\n]+_|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\n]+\))/g;
  const parts = text.split(pattern).filter((part) => part !== '');
  return parts.map((part, index) => {
    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return (
        <Text key={index} bold color={theme.text} dimColor={dim}>
          {inline(part.slice(2, -2), theme, dim)}
        </Text>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <Text key={index} color={theme.accent} dimColor={dim}>
          {part.slice(1, -1)}
        </Text>
      );
    }
    if (part.startsWith('~~') && part.endsWith('~~')) {
      return (
        <Text key={index} strikethrough dimColor>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      return (
        <Text key={index} italic color={theme.text} dimColor={dim}>
          {inline(part.slice(1, -1), theme, dim)}
        </Text>
      );
    }
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (link) {
      return (
        <Text key={index} color={theme.blue} underline>
          {link[1]}
          <Text color={theme.faint}> ({link[2]})</Text>
        </Text>
      );
    }
    return (
      <Text key={index} color={theme.text} dimColor={dim}>
        {part}
      </Text>
    );
  });
}

export function parseMarkdown(input: string): Block[] {
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let index = 0;

  const isBlockStart = (line: string): boolean =>
    /^```/.test(line) ||
    /^(#{1,6})\s+/.test(line) ||
    /^\s*([-*+]|\d+[.)])\s+/.test(line) ||
    /^>\s?/.test(line) ||
    /^(-{3,}|\*{3,}|_{3,})\s*$/.test(line);

  while (index < lines.length) {
    const line = lines[index]!;

    if (!line.trim()) {
      index++;
      continue;
    }

    const fence = /^```(.*)$/.exec(line);
    if (fence) {
      const lang = fence[1]!.trim().split(/\s+/)[0] ?? '';
      const codeLines: string[] = [];
      index++;
      while (index < lines.length && !/^```/.test(lines[index]!)) {
        codeLines.push(lines[index]!);
        index++;
      }
      if (index < lines.length) index++;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]!.trim() });
      index++;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      index++;
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = splitRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.includes('|') && lines[index]!.trim()) {
        rows.push(splitRow(lines[index]!));
        index++;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[2]!);
      const items: Array<{ text: string; level: number }> = [];
      while (index < lines.length) {
        const current = lines[index]!;
        const match = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(current);
        if (!match) {
          if (!current.trim() && index + 1 < lines.length && /^(\s*)([-*+]|\d+[.)])\s+/.test(lines[index + 1]!)) {
            index++;
            continue;
          }
          break;
        }
        const spaces = match[1]!.replace(/\t/g, '  ').length;
        items.push({ text: match[3]!.trim(), level: Math.min(3, Math.floor(spaces / 2)) });
        index++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index]!)) {
        quoteLines.push(lines[index]!.replace(/^>\s?/, ''));
        index++;
      }
      blocks.push({ type: 'quote', text: quoteLines.join(' ').trim() });
      continue;
    }

    const paragraph: string[] = [line.trim()];
    index++;
    while (index < lines.length && lines[index]!.trim() && !isBlockStart(lines[index]!)) {
      if (isTableStart(lines, index)) break;
      paragraph.push(lines[index]!.trim());
      index++;
    }
    const text = paragraph
      .join(' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (text) blocks.push({ type: 'paragraph', text });
  }

  return blocks;
}

function isTableStart(lines: string[], index: number): boolean {
  const current = lines[index];
  const next = lines[index + 1];
  if (!current || !next) return false;
  if (!current.includes('|')) return false;
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(next);
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}
