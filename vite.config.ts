import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const ORT_RUNTIME_FILES = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
];

export default defineConfig(() => {
  return {
    base: '/formaiii/',
    worker: {
      format: 'es',
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/FormAi/',
          name: 'FormWise AI',
          short_name: 'FormWise',
          description:
            'Understand complex forms, deadlines, and checklists with hybrid on-device and cloud AI.',
          theme_color: '#123C35',
          background_color: '#F5F1E8',
          display: 'standalone',
          display_override: ['standalone', 'minimal-ui'],
          orientation: 'portrait-primary',
          start_url: '/FormAi/',
          scope: '/FormAi/',
          categories: ['productivity', 'utilities', 'education'],
          icons: [
            {
              src: '/FormAi/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/FormAi/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/FormAi/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          globPatterns: ['**/*.{js,mjs,css,html,ico,png,svg,jpg,woff,woff2}', 'ort/*.mjs'],
          globIgnores: ['**/ort/*.wasm'],
          maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
          navigateFallback: '/FormAi/index.html',
          navigateFallbackDenylist: [/^\/FormAi\/__\/auth/, /^\/__\/auth/, /^\/api\//],
          runtimeCaching: [
            {
              // Never cache Firebase Auth, Firestore, AI Logic, Remote Config, App Check, or API traffic
              urlPattern:
                /^https:\/\/(identitytoolkit|securetoken|firestore|firebasevertexai|generativelanguage|firebaseremoteconfig|firebaseappcheck|content-firebaseappcheck|firebaseinstallations)\.googleapis\.com\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/accounts\.google\.com\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/(www\.google\.com|www\.gstatic\.com|www\.recaptcha\.net)\/recaptcha\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/recaptchaenterprise\.googleapis\.com\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              // Keep HuggingFace model weights strictly in Transformers.js's dedicated "transformers-cache"
              // so PWA service worker updates never overwrite or evict downloaded model weights
              urlPattern: /^https:\/\/(huggingface\.co|.*\.huggingface\.co|.*\.hf\.co|cdn\.jsdelivr\.net)\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              // Cache local ONNX Runtime WASM & MJS runtime files once fetched
              urlPattern: /\/ort\/.*\.(wasm|mjs)(\?.*)?$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'formwise-ort-runtime',
                expiration: {
                  maxEntries: 8,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Serves ONNX Runtime Web WASM/MJS files locally in dev and copies them to dist/ort/ for GitHub Pages & offline PWA
      {
        name: 'serve-and-copy-ort-wasm',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            const rawUrl = (req.url || '').split('?')[0];
            const match = rawUrl.match(/(?:^\/FormAi)?\/ort\/([^/]+)$/);
            if (!match) {
              next();
              return;
            }
            const fileName = match[1];
            if (!ORT_RUNTIME_FILES.includes(fileName)) {
              next();
              return;
            }
            const filePath = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist', fileName);
            if (!fs.existsSync(filePath)) {
              next();
              return;
            }
            res.setHeader(
              'Content-Type',
              fileName.endsWith('.wasm') ? 'application/wasm' : 'application/javascript; charset=utf-8'
            );
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            fs.createReadStream(filePath).pipe(res);
          });
        },
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const ortSrcDir = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
          const ortDistDir = path.resolve(__dirname, 'dist/ort');
          if (!fs.existsSync(path.resolve(__dirname, 'dist')) || !fs.existsSync(ortSrcDir)) {
            return;
          }
          fs.mkdirSync(ortDistDir, { recursive: true });
          for (const fileName of ORT_RUNTIME_FILES) {
            const srcFile = path.join(ortSrcDir, fileName);
            if (fs.existsSync(srcFile)) {
              fs.copyFileSync(srcFile, path.join(ortDistDir, fileName));
            }
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) {
              return 'firebase';
            }
            if (id.includes('node_modules/pdfjs-dist')) {
              return 'pdfjs';
            }
            if (id.includes('node_modules/mammoth')) {
              return 'mammoth';
            }
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
