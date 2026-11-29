/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#09090B',
        surface: '#111113',
        elevated: '#18181B',
        strip: '#0D0D10',
        // Text greys tuned for WCAG AA (>= 4.5:1) on canvas and surface.
        muted: '#8E8E98',
        faint: '#7E7E88',
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};
