// مسارات مشتركة بين globalSetup والاختبارات. .state/ غير متتبع (فيه كوكيز جلسات وأسرار MFA للعنقود المؤقت).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const STATE_DIR = path.join(HERE, '.state');
export const STATE_FILE = path.join(STATE_DIR, 'state.json');
export const SCREENS_DIR = path.join(ROOT, 'SUPERVISION', 'screens', 'R6-0');
export const PORT = Number(process.env.QAYD_E2E_PORT || 8097);
export const ORIGIN = `http://localhost:${PORT}`;
export const PROJECTS = ['desktop', 'mobile'];
export const authFile = (role, project) => path.join(STATE_DIR, `${role}-${project}.json`);
