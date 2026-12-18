/**
 * X-Computer Visual Identity — "Signal Ink"
 *
 * Brand story: an autonomous computer that thinks in quiet ink and pulses
 * with a coral signal. Avoids generic purple-AI and cream-terracotta tropes.
 */

export const VI = {
  name: 'Signal Ink',
  version: '1.0',
  colors: {
    bg: '#0b1220',
    surface: '#121a2b',
    accent: '#1a4f6e',
    highlight: '#e8456a',
    signal: '#2f9e8f',
    text: '#ebe8e4',
    muted: '#8b93a7',
    taskbar: '#070b14',
    window: '#151d2e',
    windowHeader: '#1a2438',
    border: 'rgba(235, 232, 228, 0.08)',
  },
  fonts: {
    sans: '"DM Sans", "SF Pro Display", system-ui, sans-serif',
    mono: '"JetBrains Mono", "Fira Code", monospace',
  },
  radii: {
    icon: 18,
    window: 12,
  },
} as const;

export type ViColorKey = keyof typeof VI.colors;
