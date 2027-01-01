import { join } from 'node:path';

/** Explicit e2e environment (never read from .env). Own ports so a running dev stack on 3000/5173 is never reused. */
/** E2E_LANE=1, 2, … gives a second run its own ports, database and output folder, so two runs can go side by side. */
const LANE = Number(process.env['E2E_LANE'] ?? 0);
const suffix = LANE ? `_${LANE}` : '';
export const API_PORT = 3100 + LANE;
export const WEB_PORT = 5180 + LANE;
export const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
export const DEV_CODE = 'e2e-dev-code';
export const TMP_DIR = join(import.meta.dirname, '.tmp', `lane${suffix || '_0'}`);

export const apiEnv: Record<string, string> = {
  NODE_ENV: 'development',
  APP_ENV: 'ci',
  HOST: '127.0.0.1',
  PORT: String(API_PORT),
  LOG_LEVEL: 'warn',
  PUBLIC_WEB_ORIGIN: WEB_URL,
  PUBLIC_API_ORIGIN: `http://127.0.0.1:${API_PORT}`,
  MONGO_URL: process.env['E2E_MONGO_URL'] ?? `mongodb://127.0.0.1:27018/esp_e2e${suffix}?directConnection=true`,
  DATA_DIR: join(TMP_DIR, 'data'),
  AUTH_DEV_LOGIN_ENABLED: 'true',
  AUTH_DEV_CODE: DEV_CODE,
  SMS_ADAPTER: 'dev',
  EMAIL_ADAPTER: 'dev',
  PAYMENT_ADAPTER: 'dev',
  STORAGE_ADAPTER: 'local',
  SCANNER_ADAPTER: 'dev',
  RATE_LIMIT_MAX: '5000',
};
