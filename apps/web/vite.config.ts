import react from '@vitejs/plugin-react';
import { defineConfig, type PluginOption } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

/** The SDK's proving and hashing libraries expect Node's Buffer. */
const polyfills = (): PluginOption =>
  nodePolyfills({
    include: ['buffer', 'stream', 'util', 'events', 'crypto', 'vm', 'process', 'assert', 'constants'],
    globals: { Buffer: true, process: true, global: true },
  });

export default defineConfig({
  plugins: [react(), polyfills()],
  // The worker gets its own folder so the host can give it its own Content-Security-Policy.
  worker: {
    format: 'es',
    plugins: () => [polyfills()],
    rolldownOptions: { output: { entryFileNames: 'workers/[name]-[hash].js', chunkFileNames: 'workers/[name]-[hash].js' } },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 25_000, sourcemap: false },
});
