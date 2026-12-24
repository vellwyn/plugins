/** The theme the app gives a plugin, as plain values. */
import type { PluginTheme } from '../sdk/protocol';

const FONT =
  '"Inter Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export const THEMES: Record<'light' | 'dark', PluginTheme> = {
  light: {
    mode: 'light',
    colors: {
      background: '#fff',
      foreground: '#21201c',
      card: '#fff',
      muted: '#f1f0ef',
      'muted-foreground': '#63635e',
      border: '#dad9d6',
      input: '#cfceca',
      primary: '#1b6ef3',
      'primary-foreground': '#fff',
      destructive: '#dd3137',
    },
    radius: '6px',
    font: FONT,
  },
  dark: {
    mode: 'dark',
    colors: {
      background: '#111110',
      foreground: '#eeeeec',
      card: '#191918',
      muted: '#222221',
      'muted-foreground': '#b5b3ad',
      border: '#3b3a37',
      input: '#494844',
      primary: '#1b6ef3',
      'primary-foreground': '#fff',
      destructive: '#dd3137',
    },
    radius: '6px',
    font: FONT,
  },
};
