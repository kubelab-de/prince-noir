import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  base: './',
  define:
    mode === 'public'
      ? {
          'import.meta.env.VITE_GMAPS_API_KEY': JSON.stringify(''),
        }
      : {},
  server: {
    port: 5173,
    open: false,
  },
  build: {
    target: 'es2022',
  },
}));
