import React from 'react';
import { Box, Text } from 'ink';
import { useTheme, symbols } from './theme.js';
import type { PlanStep } from '../tools/types.js';
import { truncate } from '../utils/text.js';

export function PlanPanel({ steps, width }: { steps: PlanStep[]; width: number }): React.ReactElement | null {
  const theme = useTheme();
  if (steps.length === 0) return null;
  const visible = steps.slice(0, 8);
  const completed = steps.filter((step) => step.status === 'completed').length;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.border}
      paddingX={1}
      marginTop={1}
    >
      <Box justifyContent="space-between">
        <Text bold color={theme.accentDim}>
          Plan
        </Text>
        <Text color={theme.faint}>
          {completed}/{steps.length} done
        </Text>
      </Box>
      {visible.map((step, index) => {
        const mark =
          step.status === 'completed' ? symbols.done : step.status === 'in_progress' ? symbols.active : symbols.circle;
        const color =
          step.status === 'completed' ? theme.green : step.status === 'in_progress' ? theme.accent : theme.faint;
        return (
          <Box key={index}>
            <Text color={color}>{mark} </Text>
            <Text
              color={step.status === 'completed' ? theme.dim : theme.text}
              dimColor={step.status === 'completed'}
              strikethrough={step.status === 'completed'}
              wrap="truncate-end"
            >
              {truncate(step.step, Math.max(20, width - 12))}
            </Text>
          </Box>
        );
      })}
      {steps.length > visible.length ? (
        <Text color={theme.faint}>… {steps.length - visible.length} more</Text>
      ) : null}
    </Box>
  );
}
