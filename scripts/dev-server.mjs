// Run BookMax locally without the Netlify CLI: serves /public and passes /api/* to the Netlify function.
//   APP_SECRET=... npm run local     (data is kept in ./.local-data)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.env.BOOKMAX_LOCAL_DIR ||= path.join(root, '.local-data');
process.env.APP_SECRET ||= 'local-dev-secret-change-me-0123456789';
const PORT = Number(process.env.PORT) || 8888;

await startServer({ root, port: PORT });
console.log(`BookMax local: http://localhost:${PORT}`);
