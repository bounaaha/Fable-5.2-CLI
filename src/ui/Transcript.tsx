import React from 'react';
import { Box, Text } from 'ink';
import { useTheme, symbols } from './theme.js';
import { Markdown } from './Markdown.js';
import type { ToolEndEvent } from '../core/agent.js';
import type { NoticeLevel } from '../core/session.js';
import { Welcome, type WelcomeProps } from './Welcome.js';
import { formatDuration, truncate } from '../utils/text.js';

export type TranscriptItem =
  | { kind: 'welcome'; id: string; props: WelcomeProps }
  | { kind: 'user'; id: string; text: string; command?: boolean }
  | { kind: 'assistant'; id: string; text: string; label?: string; aborted?: boolean }
  | { kind: 'tool'; id: string; event: ToolEndEvent }
  | { kind: 'notice'; id: string; text: string; level: NoticeLevel };

export function ItemView({ item }: { item: TranscriptItem }): React.ReactElement | null {
  const theme = useTheme();
  switch (item.kind) {
    case 'welcome':
      return <Welcome {...item.props} />;
    case 'user':
      return (
        <Box marginTop={1}>
          <Text bold color={theme.accent}>
            {item.command ? symbols.promptAlt : symbols.prompt}{' '}
          </Text>
          <Box flexShrink={1}>
            <Text
              color={item.command ? theme.dim : theme.user}
              wrap="wrap"
              bold={!item.command}
            >
              {item.text}
            </Text>
          </Box>
        </Box>
      );
    case 'assistant':
      return (
        <Box flexDirection="column" marginTop={1}>
          {item.label ? (
            <Text color={theme.accentDim} bold>
              {symbols.diamond} {item.label}
            </Text>
          ) : null}
          <Markdown text={item.text} />
          {item.aborted ? <Text color={theme.faint}>(stopped)</Text> : null}
        </Box>
      );
    case 'tool':
      return <ToolView event={item.event} />;
    case 'notice':
      return <NoticeView text={item.text} level={item.level} />;
    default:
      return null;
  }
}

function ToolView({ event }: { event: ToolEndEvent }): React.ReactElement {
  const theme = useTheme();
  const color = event.ok ? theme.green : event.denied ? theme.yellow : theme.red;
  const mark = event.ok ? symbols.check : event.denied ? symbols.warn : symbols.cross;
  const diff = event.meta?.diff ?? [];
  const relevant = diff.filter((line) => line.kind !== 'ctx').slice(0, 8);
  const failureLines = !event.ok && !event.denied ? firstLines(event.output, 4) : [];

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexWrap="wrap">
        <Text color={color}>{mark} </Text>
        <Text color={theme.text}>{event.summary}</Text>
        {event.meta?.additions ? <Text color={theme.green}>  +{event.meta.additions}</Text> : null}
        {event.meta?.deletions ? <Text color={theme.red}>  −{event.meta.deletions}</Text> : null}
        {typeof event.meta?.exitCode === 'number' && event.meta.exitCode !== 0 ? (
          <Text color={theme.red}>  exit {event.meta.exitCode}</Text>
        ) : null}
        <Text color={theme.faint}>  {formatDuration(event.durationMs)}</Text>
        {event.denied ? <Text color={theme.yellow}>  permission denied</Text> : null}
      </Box>
      {relevant.length > 0 ? (
        <Box flexDirection="column" marginLeft={2}>
          {relevant.map((line, index) => (
            <Text
              key={index}
              color={line.kind === 'add' ? theme.green : line.kind === 'del' ? theme.red : theme.faint}
              wrap="truncate-end"
            >
              {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '} {truncate(line.text, 140)}
            </Text>
          ))}
        </Box>
      ) : null}
      {failureLines.length > 0 ? (
        <Box flexDirection="column" marginLeft={2}>
          {failureLines.map((line, index) => (
            <Text key={index} color={theme.dim} wrap="truncate-end">
              {line}
            </Text>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}

function NoticeView({ text, level }: { text: string; level: NoticeLevel }): React.ReactElement {
  const theme = useTheme();
  const color =
    level === 'success' ? theme.green : level === 'warn' ? theme.yellow : level === 'error' ? theme.red : theme.dim;
  const mark =
    level === 'success' ? symbols.check : level === 'warn' ? symbols.warn : level === 'error' ? symbols.cross : symbols.info;

  return (
    <Box marginTop={1}>
      <Text color={color}>{mark} </Text>
      <Box flexShrink={1} flexDirection="column">
        <Text color={level === 'info' ? theme.dim : color} wrap="wrap">
          {text}
        </Text>
      </Box>
    </Box>
  );
}

function firstLines(text: string, count: number): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .slice(0, count);
}
