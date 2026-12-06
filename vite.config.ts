import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// https://vitejs.dev/config/
export default defineConfig({
  base: './', // GitHub Pages などのサブディレクトリ公開に対応する相対パス設定
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'shield.svg', 'pwa-icon.svg', 'pwa-192x192.png', 'pwa-512x512.png'],
      manifest: {
        name: 'KuroNuri Studio | 外部送信なし・端末内で完結する黒塗りツール',
        short_name: 'KuroNuri',
        description: '人名・会社名・顔写真・アバター・連絡先を外部送信なし（端末内完結）で自動黒塗り・墨消しするプライバシー保護ツール。',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        orientation: 'portrait',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm}'],
        // 顔検出の WASM（約15MB）は全員に配らない。「顔を自動で隠す」を使ったときだけ取得し、
        // アプリ側（src/engine/faceDetection.ts）が Cache Storage に保存してオフラインでも使えるようにする。
        globIgnores: ['**/vision_wasm_internal*.wasm']
      }
    })
  ]
});
