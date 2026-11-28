/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#0b0d12',
        panel: '#11141b',
        line: '#222733',
        muted: '#8b94a7',
        mint: '#70e0b2',
        amber: '#f0b968',
        danger: '#fa737b',
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 20px rgba(112, 224, 178, 0.12)',
      },
    },
  },
  plugins: [],
};
