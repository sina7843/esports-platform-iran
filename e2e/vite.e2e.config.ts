// The product vite config with /api proxied to the e2e API port instead of the dev default 3000.
import base from '../apps/web/vite.config.ts';
import { API_PORT } from './env.ts';

export default { ...base, server: { ...base.server, proxy: { '/api': { target: `http://127.0.0.1:${API_PORT}`, ws: true } } } };
