import React, { createContext, useContext } from 'react';
import type { ThemeName } from '../config/schema.js';

export interface Theme {
  name: ThemeName;
  accent: string;
  accentDim: string;
  text: string;
  dim: string;
  faint: string;
  green: string;
  red: string;
  yellow: string;
  blue: string;
  border: string;
  user: string;
  code: {
    keyword: string;
    string: string;
    comment: string;
    number: string;
    function: string;
    type: string;
    property: string;
    operator: string;
  };
}

export const THEMES: Record<ThemeName, Theme> = {
  orange: {
    name: 'orange',
    accent: '#F07842',
    accentDim: '#C96235',
    text: '#F5F5F5',
    dim: '#9999A3',
    faint: '#5A5A66',
    green: '#7BC97F',
    red: '#F07171',
    yellow: '#E5C07B',
    blue: '#7FB4E8',
    border: '#292930',
    user: '#F5F5F5',
    code: {
      keyword: '#F07842',
      string: '#A8C98A',
      comment: '#5A5A66',
      number: '#D9B06C',
      function: '#8FB8E8',
      type: '#D7A6E0',
      property: '#C9C4BE',
      operator: '#B0A9A2',
    },
  },
  amber: {
    name: 'amber',
    accent: '#F5C16C',
    accentDim: '#B08A47',
    text: '#EDEAE4',
    dim: '#A29A8C',
    faint: '#625C52',
    green: '#8FCB8F',
    red: '#EE8080',
    yellow: '#E8CE8A',
    blue: '#8CB8E0',
    border: '#51483C',
    user: '#F4F1EA',
    code: {
      keyword: '#D8A45E',
      string: '#A9C58C',
      comment: '#716A5E',
      number: '#D9B97C',
      function: '#93B8DF',
      type: '#D3ADE0',
      property: '#CFC8BC',
      operator: '#B5ADA0',
    },
  },
  mono: {
    name: 'mono',
    accent: '#FFFFFF',
    accentDim: '#A8A8A8',
    text: '#D8D8D8',
    dim: '#909090',
    faint: '#5C5C5C',
    green: '#C8C8C8',
    red: '#F0A0A0',
    yellow: '#D8D8D8',
    blue: '#C0C0C0',
    border: '#484848',
    user: '#FFFFFF',
    code: {
      keyword: '#E0E0E0',
      string: '#C8C8C8',
      comment: '#787878',
      number: '#D0D0D0',
      function: '#DCDCDC',
      type: '#C4C4C4',
      property: '#D4D4D4',
      operator: '#A0A0A0',
    },
  },
};

const ThemeContext = createContext<Theme>(THEMES.orange);

export function ThemeProvider({
  theme,
  children,
}: {
  theme: Theme;
  children: React.ReactNode;
}): React.ReactElement {
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

export const symbols = {
  prompt: '❯',
  promptAlt: '›',
  bullet: '•',
  check: '✓',
  cross: '✗',
  warn: '!',
  info: 'ℹ',
  arrow: '▸',
  circle: '○',
  active: '▸',
  done: '✓',
  separator: '·',
  diamond: '◆',
  bar: '▏',
  cursor: '▌',
};
