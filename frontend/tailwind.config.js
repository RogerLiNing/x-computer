/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ct: {
          bg: '#0D0D0D',
          surface: '#161616',
          'surface-raised': '#1E1E1E',
          accent: '#C8A96E',
          text: '#F0EDE8',
          'text-secondary': '#8A857D',
          'text-tertiary': '#5C5852',
          border: 'rgba(255, 255, 255, 0.06)',
          'border-visible': 'rgba(255, 255, 255, 0.10)',
          'user-bg': '#1A1A1A',
        },
        desktop: {
          bg: '#0b1220',
          surface: '#121a2b',
          accent: '#1a4f6e',
          highlight: '#e8456a',
          signal: '#2f9e8f',
          text: '#ebe8e4',
          muted: '#8b93a7',
          border: 'rgba(235, 232, 228, 0.08)',
          taskbar: '#070b14',
          window: '#151d2e',
          'window-header': '#1a2438',
        },
      },
      fontFamily: {
        system: ['"DM Sans"', '"SF Pro Display"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Fira Code"', 'monospace'],
      },
      boxShadow: {
        window: '0 8px 32px rgba(0, 0, 0, 0.4)',
        'window-focused': '0 12px 40px rgba(232, 69, 106, 0.12)',
      },
    },
  },
  plugins: [],
};
