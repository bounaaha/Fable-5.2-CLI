import React from 'react';
import { Box, Text, useInput } from 'ink';
import { useTheme, symbols } from './theme.js';
import type { ModelProfile } from '../models/model-profiles.js';
import { listProfilesByFamily } from '../models/model-registry.js';

export interface ModelPickerProps {
  profiles: ModelProfile[];
  selected: number;
  onSelect: (profile: ModelProfile) => void;
  onCancel: () => void;
}

export function ModelPicker({ profiles, selected, onSelect, onCancel }: ModelPickerProps): React.ReactElement {
  const theme = useTheme();
  const groups = listProfilesByFamily();

  useInput((input, key) => {
    if (key.upArrow) {
      // handled by parent via index; noop here
    }
    if (key.escape) onCancel();
    if (key.return) {
      const profile = profiles[selected];
      if (profile) onSelect(profile);
    }
  });

  // Grouped render
  const rows: Array<{ profile: ModelProfile; globalIndex: number }> = [];
  let index = 0;
  for (const family of ['Haiku', 'Sonnet', 'Opus'] as const) {
    for (const profile of groups[family]) {
      rows.push({ profile, globalIndex: index++ });
    }
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1} marginTop={1}>
      <Text bold color={theme.accent}>
        Select a model profile
      </Text>
      <Text color={theme.faint}>↑/↓ navigate · Enter select · Esc cancel</Text>
      <Box flexDirection="column" marginTop={1}>
        {(['Haiku', 'Sonnet', 'Opus'] as const).map((family) => (
          <Box key={family} flexDirection="column">
            <Text bold color={theme.accentDim}>
              {family.toUpperCase()}
            </Text>
            {groups[family].map((profile) => {
              const globalIndex = profiles.indexOf(profile);
              const active = globalIndex === selected;
              return (
                <Box key={profile.id}>
                  <Text color={active ? theme.accent : theme.faint}>
                    {active ? symbols.promptAlt : ' '}{' '}
                  </Text>
                  <Text color={active ? theme.text : theme.dim} bold={active}>
                    {profile.displayName.padEnd(24)}
                  </Text>
                  <Text color={theme.faint}>{profile.description}</Text>
                </Box>
              );
            })}
          </Box>
        ))}
      </Box>
    </Box>
  );
}
