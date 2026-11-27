import React from 'react';
import { Box, Text, useInput } from 'ink';
import stringWidth from 'string-width';
import { useTheme, symbols } from './theme.js';
import { truncate } from '../utils/text.js';

export interface Suggestion {
  name: string;
  description: string;
}

export interface PromptInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled: boolean;
  placeholder: string;
  history: string[];
  commands: Suggestion[];
  width: number;
  onAbort?: () => void;
}

export function PromptInput({
  value,
  onChange,
  onSubmit,
  disabled,
  placeholder,
  history,
  commands,
  width,
  onAbort,
}: PromptInputProps): React.ReactElement {
  const theme = useTheme();
  const [cursor, setCursor] = React.useState(Array.from(value).length);
  const [selected, setSelected] = React.useState(0);
  const [dismissed, setDismissed] = React.useState(false);
  const historyIndex = React.useRef(history.length);
  const draft = React.useRef('');
  const navigating = React.useRef(false);

  React.useEffect(() => {
    setCursor((current) => Math.min(current, Array.from(value).length));
  }, [value]);

  React.useEffect(() => {
    setSelected(0);
    setDismissed(false);
  }, [value]);

  React.useEffect(() => {
    historyIndex.current = history.length;
  }, [history.length]);

  const suggestions = React.useMemo(() => {
    if (disabled || dismissed) return [];
    if (!value.startsWith('/') || value.includes(' ')) return [];
    const prefix = value.toLowerCase();
    return commands
      .filter((command) => `/${command.name}`.startsWith(prefix) || command.name.startsWith(prefix.slice(1)))
      .slice(0, 6);
  }, [commands, disabled, dismissed, value]);

  const selectedSuggestion = suggestions[Math.min(selected, suggestions.length - 1)];

  const commit = (next: string, nextCursor?: number): void => {
    onChange(next);
    setCursor(nextCursor ?? Array.from(next).length);
    navigating.current = false;
  };

  const replaceRange = (start: number, end: number, insert: string): void => {
    const chars = Array.from(value);
    const next = [...chars.slice(0, start), ...Array.from(insert), ...chars.slice(end)].join('');
    const nextCursor = start + Array.from(insert).length;
    onChange(next);
    setCursor(nextCursor);
    navigating.current = false;
  };

  const completeSuggestion = (): boolean => {
    if (!selectedSuggestion) return false;
    const next = `/${selectedSuggestion.name} `;
    commit(next, next.length);
    setDismissed(true);
    return true;
  };

  useInput(
    (input, key) => {
      if (disabled) return;

      if (key.ctrl) {
        if (input === 'a') {
          setCursor(0);
          return;
        }
        if (input === 'e') {
          setCursor(Array.from(value).length);
          return;
        }
        if (input === 'u') {
          replaceRange(0, cursor, '');
          return;
        }
        if (input === 'k') {
          replaceRange(cursor, Array.from(value).length, '');
          return;
        }
        if (input === 'w') {
          const chars = Array.from(value);
          let start = cursor;
          while (start > 0 && /\s/.test(chars[start - 1] ?? '')) start--;
          while (start > 0 && !/\s/.test(chars[start - 1] ?? '')) start--;
          replaceRange(start, cursor, '');
          return;
        }
        return;
      }

      if (key.escape) {
        if (suggestions.length > 0) {
          setDismissed(true);
          return;
        }
        onAbort?.();
        return;
      }

      if (key.return) {
        if (suggestions.length > 0) {
          const exact = suggestions.some((command) => `/${command.name}` === value.trim());
          if (!exact || value.trim() === '/') {
            completeSuggestion();
            return;
          }
        }
        onSubmit();
        return;
      }

      if (key.tab) {
        if (completeSuggestion()) return;
        return;
      }

      if (key.upArrow) {
        if (suggestions.length > 0) {
          setSelected((current) => (current - 1 + suggestions.length) % suggestions.length);
          return;
        }
        if (history.length === 0) return;
        if (!navigating.current) {
          draft.current = value;
          navigating.current = true;
          historyIndex.current = history.length;
        }
        historyIndex.current = Math.max(0, historyIndex.current - 1);
        const next = history[historyIndex.current] ?? '';
        onChange(next);
        setCursor(Array.from(next).length);
        return;
      }

      if (key.downArrow) {
        if (suggestions.length > 0) {
          setSelected((current) => (current + 1) % suggestions.length);
          return;
        }
        if (!navigating.current) return;
        historyIndex.current = Math.min(history.length, historyIndex.current + 1);
        const next = historyIndex.current >= history.length ? draft.current : history[historyIndex.current] ?? '';
        onChange(next);
        setCursor(Array.from(next).length);
        return;
      }

      if (key.leftArrow) {
        setCursor((current) => Math.max(0, current - 1));
        return;
      }
      if (key.rightArrow) {
        setCursor((current) => Math.min(Array.from(value).length, current + 1));
        return;
      }
      if (key.home) {
        setCursor(0);
        return;
      }
      if (key.end) {
        setCursor(Array.from(value).length);
        return;
      }
      if (key.backspace) {
        if (cursor === 0) return;
        replaceRange(cursor - 1, cursor, '');
        return;
      }
      if (key.delete) {
        replaceRange(cursor, cursor + 1, '');
        return;
      }

      if (key.meta || key.super || key.hyper) return;
      if (!input) return;

      // Paste (multi-character input): keep it on one line.
      const clean = input
        .replace(/\r\n?/g, ' ')
        .replace(/\n/g, ' ')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
      if (clean) {
        replaceRange(cursor, cursor, clean);
      }
    },
    { isActive: !disabled },
  );

  const available = Math.max(10, width - 4);
  const windowed = windowValue(value, cursor, available);

  return (
    <Box flexDirection="column">
      <Box>
        <Text bold color={disabled ? theme.faint : theme.accent}>
          {symbols.prompt}{' '}
        </Text>
        {disabled ? (
          <Text color={theme.faint}>{placeholder}</Text>
        ) : value.length === 0 ? (
          <>
            <Text inverse color={theme.accent}>
              {' '}
            </Text>
            <Text color={theme.faint}> {placeholder}</Text>
          </>
        ) : (
          <>
            {windowed.leading ? <Text color={theme.faint}>…</Text> : null}
            <Text color={theme.user}>{windowed.before}</Text>
            <Text inverse color={theme.accent}>
              {windowed.at === '' ? ' ' : windowed.at}
            </Text>
            <Text color={theme.user}>{windowed.after}</Text>
            {windowed.trailing ? <Text color={theme.faint}>…</Text> : null}
          </>
        )}
      </Box>

      {suggestions.length > 0 ? (
        <Box flexDirection="column" marginLeft={2} marginTop={0}>
          {suggestions.map((command, index) => (
            <Box key={command.name}>
              <Text color={index === Math.min(selected, suggestions.length - 1) ? theme.accent : theme.faint}>
                {index === Math.min(selected, suggestions.length - 1) ? symbols.promptAlt : ' '}{' '}
              </Text>
              <Text
                bold={index === selected}
                color={index === Math.min(selected, suggestions.length - 1) ? theme.text : theme.dim}
              >
                /{command.name}
              </Text>
              <Text color={theme.faint}>
                {'  '}
                {truncate(command.description, Math.max(20, width - 28))}
              </Text>
            </Box>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}

function windowValue(
  value: string,
  cursor: number,
  maxWidth: number,
): { before: string; at: string; after: string; leading: boolean; trailing: boolean } {
  const chars = Array.from(value);
  let before = chars.slice(0, cursor).join('');
  const at = chars[cursor] ?? '';
  const rest = chars.slice(cursor + 1).join('');
  let leading = false;
  let trailing = false;

  if (stringWidth(before) > maxWidth - 2) {
    leading = true;
    const keep = maxWidth - 3;
    let out = '';
    for (let index = Array.from(before).length - 1; index >= 0; index--) {
      const char = Array.from(before)[index]!;
      if (stringWidth(char + out) > keep) break;
      out = char + out;
    }
    before = out;
  }

  const remaining = Math.max(0, maxWidth - stringWidth(before) - stringWidth(at || ' '));
  let after = '';
  for (const char of rest) {
    if (stringWidth(after + char) > remaining) {
      trailing = true;
      break;
    }
    after += char;
  }
  return { before, at, after, leading, trailing };
}
