import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { defineConfig } from 'wxt'
import react from '@vitejs/plugin-react'
import { name, displayName, homepage, version } from './package.json'
import svgr from 'vite-plugin-svgr'
import tailwindcss from '@tailwindcss/vite'

function buildCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    const archivedCommit = process.env.GHOSTCHAT_SOURCE_COMMIT
    return archivedCommit && /^[a-f0-9]{40}$/.test(archivedCommit) ? archivedCommit : 'unavailable'
  }
}

export default defineConfig({
  srcDir: path.resolve('src'),
  outDir: process.env.GHOSTCHAT_OUTPUT_DIR ?? '.output',
  imports: false,
  entrypointsDir: 'app',
  webExt: {
    startUrls: ['https://www.example.com/']
  },
  hooks: {
    'entrypoints:resolved': (wxt, entrypoints) => {
      if (wxt.config.command !== 'build' || wxt.config.manifestVersion !== 3) return
      for (const entrypoint of entrypoints) {
        // Give Chromium a new registration script URL when an unpacked package is replaced in place.
        if (entrypoint.type === 'background') entrypoint.name = `background-${version}`
      }
    }
  },
  manifest: ({ browser }) => {
    const common = {
      name: displayName,
      permissions: ['storage', 'notifications', 'tabs'],
      optional_permissions: ['geolocation'],
      host_permissions: ['https://sapienx.app/*'],
      homepage_url: homepage,
      web_accessible_resources: [
        {
          resources: ['ghostchat_transparent.webm', 'logo.png', 'inject-wallet-detect.js', 'nearby-widget.html'],
          matches: ['https://*/*']
        },
        {
          resources: ['project-icons/*.webp'],
          matches: ['https://*/*']
        }
      ],
      icons: {
        '16': 'icons/icon-16.png',
        '32': 'icons/icon-32.png',
        '48': 'icons/icon-48.png',
        '128': 'icons/icon-128.png'
      },
      action: {}
    }
    return {
      chrome: {
        ...common
      },
      edge: { ...common },
      firefox: {
        ...common,
        incognito: 'not_allowed',
        browser_specific_settings: {
          gecko: {
            id: 'ghostchat@sapienx.app',
            strict_min_version: '140.0',
            data_collection_permissions: {
              required: ['browsingActivity', 'personalCommunications', 'personallyIdentifyingInfo'],
              optional: ['locationInfo']
            }
          }
        }
      }
    }[browser]
  },
  vite: (env) => ({
    define: {
      __DEV__: env.mode === 'development',
      __NAME__: JSON.stringify(name),
      __BUILD_COMMIT__: JSON.stringify(buildCommit())
    },
    plugins: [
      react(),
      tailwindcss(),
      svgr({
        include: '**/*.svg'
      })
    ],
    server: {
      port: 3000,
      strictPort: true
    },
    build: {
      // Prevent inlining large assets to avoid UTF-8 encoding issues
      assetsInlineLimit: 1024 // Reduce from default 4KB to 1KB
    }
  })
})
