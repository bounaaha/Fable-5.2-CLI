import React from 'react';
import { Box, Text, useInput } from 'ink';
import { useTheme, symbols } from './theme.js';
import type { PermissionRequest } from '../security/permissions.js';
import { truncate } from '../utils/text.js';

export interface PermissionPromptProps {
  request: PermissionRequest;
  onDecision: (allow: boolean, remember: boolean) => void;
}

export function PermissionPrompt({ request, onDecision }: PermissionPromptProps): React.ReactElement {
  const theme = useTheme();
  const dangerous = request.risk === 'dangerous' || request.alwaysAsk;
  const canRemember = Boolean(request.rememberKey) && !dangerous;
  const options = React.useMemo(
    () => [
      { label: 'Yes, allow once', allow: true, remember: false },
      ...(canRemember
        ? [{ label: `Yes, allow ${request.tool} for this session`, allow: true, remember: true }]
        : []),
      { label: 'No, and tell FABLE what to do differently', allow: false, remember: false },
    ],
    [canRemember, request.tool],
  );
  const [selected, setSelected] = React.useState(0);
  const color = dangerous ? theme.red : theme.accent;

  useInput((input, key) => {
    if (key.upArrow) {
      setSelected((current) => (current - 1 + options.length) % options.length);
      return;
    }
    if (key.downArrow) {
      setSelected((current) => (current + 1) % options.length);
      return;
    }
    if (key.escape) {
      onDecision(false, false);
      return;
    }
    if (key.ctrl && input === 'c') {
      onDecision(false, false);
      return;
    }
    if (key.return) {
      const option = options[selected]!;
      onDecision(option.allow, option.remember);
      return;
    }
    if (input === 'y' || input === '1') {
      onDecision(true, false);
      return;
    }
    if ((input === 'a' || input === '2') && canRemember) {
      onDecision(true, true);
      return;
    }
    if ((input === 'n' || input === '3') || ((input === '2' || input === 'a') && !canRemember)) {
      onDecision(false, false);
    }
  });

  const detailLines = request.detail
    ? request.detail.split(/\r?\n/).slice(0, 12).map((line) => truncate(line, 500))
    : [];

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={color}
      paddingX={1}
      marginTop={1}
    >
      <Box justifyContent="space-between">
        <Text bold color={color}>
          {dangerous ? 'Dangerous action — explicit approval required' : 'Permission required'}
        </Text>
        <Text color={theme.faint}>{request.risk.toUpperCase()}</Text>
      </Box>

      <Box marginTop={0}>
        <Text color={theme.text} bold wrap="wrap">
          {request.action}
        </Text>
      </Box>

      {detailLines.length > 0 ? (
        <Box flexDirection="column" marginTop={0}>
          {detailLines.map((line, index) => (
            <Text key={index} color={theme.dim} wrap="truncate-end">
              {line}
            </Text>
          ))}
        </Box>
      ) : null}

      {request.reasons?.length ? (
        <Text color={theme.yellow}>Why: {request.reasons.join('; ')}</Text>
      ) : null}

      <Box flexDirection="column" marginTop={1}>
        {options.map((option, index) => (
          <Box key={option.label}>
            <Text color={index === selected ? color : theme.faint}>
              {index === selected ? symbols.promptAlt : ' '}{' '}
            </Text>
            <Text color={index === selected ? theme.text : theme.dim} bold={index === selected}>
              {index + 1}. {option.label}
            </Text>
          </Box>
        ))}
      </Box>

      <Text color={theme.faint}>
        ↑↓ choose · Enter confirm · y allow · a always · n deny · Esc cancel
      </Text>
    </Box>
  );
}
