import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const env = loadEnv(mode, root, 'API_PORT');

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: { '/api': { target: `http://127.0.0.1:${env.API_PORT || 4100}` } },
    },
  };
});
