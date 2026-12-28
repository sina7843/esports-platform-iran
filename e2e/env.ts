import { join } from 'node:path';

/** Explicit e2e environment (never read from .env). Own ports so a running dev stack on 3000/5173 is never reused. */
export const API_PORT = 3100;
export const WEB_PORT = 5180;
export const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
export const DEV_CODE = 'e2e-dev-code';
export const TMP_DIR = join(import.meta.dirname, '.tmp');

export const apiEnv: Record<string, string> = {
  NODE_ENV: 'development',
  APP_ENV: 'ci',
  HOST: '127.0.0.1',
  PORT: String(API_PORT),
  LOG_LEVEL: 'warn',
  PUBLIC_WEB_ORIGIN: WEB_URL,
  PUBLIC_API_ORIGIN: `http://127.0.0.1:${API_PORT}`,
  MONGO_URL: process.env['E2E_MONGO_URL'] ?? 'mongodb://127.0.0.1:27018/esp_e2e?directConnection=true',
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
