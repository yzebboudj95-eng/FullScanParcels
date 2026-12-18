import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  publicDir: false,
  server: { host: '0.0.0.0', allowedHosts: true },
  preview: { host: '0.0.0.0', allowedHosts: true },
  plugins: [VitePWA({
    registerType: 'autoUpdate',
    manifest: {
      name: 'Full Scan DSP',
      short_name: 'Full Scan',
      description: 'Scan hors connexion de colis par gaylord.',
      lang: 'fr-FR',
      start_url: './',
      scope: './',
      display: 'standalone',
      background_color: '#f6f4ef',
      theme_color: '#f6f4ef'
    },
    workbox: {
      globPatterns: ['**/*.{js,css,html,png,webmanifest}'],
      navigateFallback: 'index.html'
    }
  })]
});
