import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import node from '@astrojs/node';

const customDomain = (process.env.PUBLIC_DOMAIN || '').trim();
const allowedDomains = [
  { hostname: '**.lolipop-now.app', protocol: 'https' },
  { hostname: '**.run.app', protocol: 'https' },
  ...(customDomain ? [{ hostname: customDomain, protocol: 'https' }] : []),
];

export default defineConfig({
  integrations: [react()],
  devToolbar: {
    enabled: false,
  },
  adapter: node({
    mode: 'standalone',
    bodySizeLimit: 16 * 1024 * 1024,
  }),
  security: {
    checkOrigin: true,
    allowedDomains,
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  vite: {
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  },
});
