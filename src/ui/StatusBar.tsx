import React from 'react';
import { Box, Text } from 'ink';
import { useTheme, symbols } from './theme.js';
import type { PermissionMode } from '../config/schema.js';
import type { SessionStatus } from '../core/session.js';
import { useSpinner } from './useSpinner.js';
import { truncate } from '../utils/text.js';
import { modelDisplayName } from '../utils/model.js';

export interface StatusBarProps {
  mode: PermissionMode;
  model: string;
  contextPercent: number;
  cost: string;
  cwd: string;
  status: SessionStatus;
  detail?: string;
  width: number;
  apiConfigured: boolean;
}

export function StatusBar({
  mode,
  model,
  contextPercent,
  cost,
  cwd,
  status,
  detail,
  width,
  apiConfigured,
}: StatusBarProps): React.ReactElement {
  const theme = useTheme();
  const spinner = useSpinner(status !== 'idle');
  const busy = status !== 'idle' && status !== 'error';
  const modeColor = mode === 'autonomous' ? theme.green : mode === 'readonly' ? theme.blue : theme.yellow;
  const compact = width < 76;

  const activity = !apiConfigured
    ? 'no API key'
    : status === 'tool'
      ? `${detail ?? 'tool'}…`
      : status === 'thinking'
        ? detail
          ? `${detail}…`
          : 'thinking…'
        : status === 'streaming'
          ? 'responding…'
          : status === 'waiting'
            ? 'waiting for approval…'
            : status === 'error'
              ? 'error'
              : 'ready';

  return (
    <Box justifyContent="space-between" marginTop={0}>
      <Box flexShrink={1}>
        <Text color={busy ? theme.accent : theme.faint}>{busy ? spinner : symbols.bullet} </Text>
        <Text color={busy ? theme.text : theme.dim} wrap="truncate-end">
          {activity}
        </Text>
        <Text color={theme.faint}>  ·  </Text>
        <Text color={modeColor}>{mode}</Text>
        <Text color={theme.faint}>  ·  </Text>
        <Text color={theme.dim}>{truncate(modelDisplayName(model), compact ? 22 : 40)}</Text>
        {!compact ? (
          <>
            <Text color={theme.faint}>  ·  </Text>
            <Text color={contextPercent > 85 ? theme.yellow : theme.dim}>ctx {contextPercent}%</Text>
            <Text color={theme.faint}>  ·  </Text>
            <Text color={theme.dim}>{cost}</Text>
          </>
        ) : null}
      </Box>
      {!compact ? (
        <Text color={theme.faint} wrap="truncate-middle">
          {truncate(cwd, Math.max(20, Math.floor(width * 0.38)))}
        </Text>
      ) : null}
    </Box>
  );
}
