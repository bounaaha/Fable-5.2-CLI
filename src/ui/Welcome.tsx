import React from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { VERSION } from './logos.js';
import { useTheme, symbols } from './theme.js';
import { modelDisplayName } from '../utils/model.js';
import type { PermissionMode } from '../config/schema.js';

const MASCOT = [
  '  ████████████  ',
  '  ██  ██  ██    ',
  '  ████████████  ',
  '  ██  ██  ██    ',
  '  ██            ',
  '  ██            ',
];

export interface WelcomeProps {
  model: string;
  cwd: string;
  permissionMode: PermissionMode;
  recent: string[];
  apiConfigured: boolean;
  stack?: string;
  compact?: boolean;
  reveal?: number;
}

const TIPS: Array<[string, string]> = [
  ['/help', 'show every command'],
  ['/init', 'generate FABLE.md for this project'],
  ['/agents', 'list and run specialized agents'],
  ['/plan <task>', 'draft an implementation plan'],
];

export function Welcome({
  model,
  cwd,
  permissionMode,
  recent,
  apiConfigured,
  stack,
  compact = false,
  reveal,
}: WelcomeProps): React.ReactElement {
  const theme = useTheme();
  const showDetails = reveal === undefined || reveal >= 4;
  const path = middleTruncate(cwd, compact ? 48 : 56);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.border}
      paddingX={2}
      paddingY={1}
      marginBottom={1}
    >
      <Box flexDirection="column" alignItems="center">
        {MASCOT.map((line, index) => (
          <Text key={index} bold color={theme.accent}>
            {line}
          </Text>
        ))}
        <Text bold color={theme.accent}>
          ✻ FABLE {VERSION}
        </Text>
        <Text color={theme.dim}>Your Autonomous AI Coding Agent</Text>
      </Box>

      <Box marginTop={1}>
        <Text color={theme.dim}>/help for help · /status for your current setup</Text>
      </Box>

      {showDetails ? (
        <>
          <Box flexDirection={compact ? 'column' : 'row'} marginTop={1}>
            <Box flexDirection="column" width={compact ? undefined : 52}>
              <Text color={theme.dim}>
                {modelDisplayName(model)}
                <Text color={theme.faint}>  ·  </Text>
                {permissionMode} permissions
              </Text>
              <Text color={theme.faint}>cwd: {path}</Text>
              {stack ? (
                <Text color={theme.faint}>stack: {stack.split(';')[0]?.trim()}</Text>
              ) : null}
              {!apiConfigured ? (
                <Text color={theme.red}>GROQ_API_KEY is not set — run `fable --setup`.</Text>
              ) : null}
            </Box>

            <Box
              flexDirection="column"
              flexGrow={1}
              marginLeft={compact ? 0 : 2}
              marginTop={compact ? 1 : 0}
              borderStyle={compact ? undefined : 'single'}
              borderTop={false}
              borderRight={false}
              borderBottom={false}
              borderColor={theme.border}
              paddingLeft={compact ? 0 : 2}
            >
              <Text bold color={theme.accentDim}>
                Tips for getting started
              </Text>
              {TIPS.map(([command, description]) => (
                <Box key={command}>
                  <Text color={theme.accent}>{command.padEnd(14)}</Text>
                  <Text color={theme.dim}>{description}</Text>
                </Box>
              ))}

              <Box marginTop={1} flexDirection="column">
                <Text bold color={theme.accentDim}>
                  Recent activity
                </Text>
                {recent.length > 0 ? (
                  recent.slice(0, 3).map((entry, index) => (
                    <Text key={index} color={theme.dim}>
                      {symbols.bullet} {entry}
                    </Text>
                  ))
                ) : (
                  <Text color={theme.faint}>No recent activity</Text>
                )}
              </Box>
            </Box>
          </Box>

          <Box marginTop={1}>
            <Text color={theme.faint}>Type /help for commands · /exit to quit</Text>
          </Box>
        </>
      ) : (
        <Box marginTop={1}>
          <Text color={theme.faint}>assembling agent…</Text>
        </Box>
      )}
    </Box>
  );
}

function middleTruncate(text: string, width: number): string {
  if (stringWidth(text) <= width) return text;
  const half = Math.floor((width - 1) / 2);
  return `${sliceWidth(text, half)}…${sliceWidthFromEnd(text, half)}`;
}

function sliceWidth(text: string, width: number): string {
  let out = '';
  for (const char of text) {
    if (stringWidth(out + char) > width) break;
    out += char;
  }
  return out;
}

function sliceWidthFromEnd(text: string, width: number): string {
  let out = '';
  for (let index = Array.from(text).length - 1; index >= 0; index--) {
    const char = Array.from(text)[index]!;
    if (stringWidth(char + out) > width) break;
    out = char + out;
  }
  return out;
}
