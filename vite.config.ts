import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const SETTINGS = resolve(__dirname, 'settings.json');

/**
 * Dev-only endpoint behind the app's "Save" button: POST /__settings writes the posted
 * settings into `settings.json` at the project root, so tuned values live in the code base
 * (and get committed) instead of in browser storage. The app imports that file at startup.
 */
function settingsWriter(): Plugin {
  return {
    name: 'settings-writer',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__settings', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end();
          return;
        }
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          try {
            const data = JSON.parse(body);
            if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('settings must be an object');
            writeFileSync(SETTINGS, `${JSON.stringify(data, null, 2)}\n`);
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true, file: 'settings.json' }));
          } catch (e) {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }));
          }
        });
      });
    },
    // the running page already has these values; don't reload it after a save
    handleHotUpdate({ file }) {
      if (resolve(file) === SETTINGS) return [];
    },
  };
}

export default defineConfig({
  plugins: [settingsWriter()],
});
