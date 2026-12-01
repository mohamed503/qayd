// Argon2id + pepper، بحد تزامن وطابور (R3-02 §6).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { keyed } from './tokens.js';

const argon2 = promisify(crypto.argon2);
const scrypt = promisify(crypto.scrypt);
const BLOCKLIST = new Set(fs.readFileSync(fileURLToPath(new URL('./blocklist.txt', import.meta.url)), 'utf8')
  .split(/\r?\n/).map((x) => x.trim().toLowerCase()).filter((x) => x && !x.startsWith('#')));

export class BusyError extends Error {
  constructor() { super('busy'); this.code = 'BUSY'; }
}

const simple = (s) => s.normalize('NFKC').toLowerCase().replace(/[\s._\-!@#$%^&*]+/g, '');

/** سبب الرفض أو null. */
export function passwordProblem(password, { email = '', name = '' } = {}) {
  if (typeof password !== 'string') return 'PASSWORD_INVALID';
  const pw = password.normalize('NFKC');
  const length = [...pw].length;
  if (length < 12) return 'PASSWORD_SHORT';
  if (length > 128) return 'PASSWORD_LONG';
  const s = simple(pw);
  const chars = [...s];
  if (new Set(chars).size < 5) return 'PASSWORD_WEAK';
  // تكرار مقطع قصير: abcabcabcabc
  for (let n = 1; n <= 4; n += 1) if (chars.every((c, i) => c === chars[i % n])) return 'PASSWORD_WEAK';
  // تسلسل متصاعد أو متنازل بالكامل تقريباً
  let runs = 0;
  for (let i = 1; i < chars.length; i += 1) if (Math.abs(chars[i].codePointAt(0) - chars[i - 1].codePointAt(0)) === 1) runs += 1;
  if (runs >= chars.length * 0.75) return 'PASSWORD_WEAK';
  if (BLOCKLIST.has(pw.toLowerCase()) || BLOCKLIST.has(s) || BLOCKLIST.has(s.replace(/\d+$/, ''))) return 'PASSWORD_COMMON';
  const parts = [email.split('@')[0], email.split('@')[1]?.split('.')[0], ...name.split(/\s+/), 'qayd'];
  for (const part of parts) {
    const p = simple(part || '');
    if (p.length >= 4 && s.includes(p)) return 'PASSWORD_PERSONAL';
  }
  return null;
}

export class PasswordHasher {
  constructor(config) {
    this.config = config;
    this.active = 0;
    this.waiting = [];
  }

  async #slot(work) {
    if (this.active >= this.config.kdfConcurrency) {
      if (this.waiting.length >= this.config.kdfQueue) throw new BusyError();
      await new Promise((resolve) => this.waiting.push(resolve));
    } else {
      this.active += 1;
    }
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }

  #argon(message, { salt, memory, passes, parallelism, kid }) {
    const pepper = this.config.peppers.keys.get(kid);
    if (!pepper) throw new Error(`PEPPER_MISSING: ${kid}`);
    return argon2('argon2id', { message, nonce: salt, memory, passes, parallelism, tagLength: 32, secret: pepper });
  }

  get defaults() {
    return { ...this.config.argon2, kid: this.config.peppers.current };
  }

  fakeSalt(email) {
    return keyed(this.config.hmacKey, 'fake-salt', email).subarray(0, 16);
  }

  fakeLegacySalt(email) {
    return keyed(this.config.hmacKey, 'fake-legacy', email).subarray(0, 16).toString('hex');
  }

  /** legacySalt حاضر ⇒ تُحسب scrypt للجميع، وتُستعمل للنمط القديم فقط. */
  derive(password, { scheme, salt, legacySalt, memory, passes, parallelism, kid }) {
    const params = { salt, memory, passes, parallelism, kid };
    return this.#slot(async () => {
      const legacy = legacySalt ? await scrypt(password, legacySalt, 64) : null;
      return this.#argon(scheme === 'scrypt_argon2id' ? legacy : Buffer.from(password.normalize('NFKC'), 'utf8'), params);
    });
  }

  async create(password) {
    const params = { salt: crypto.randomBytes(16), ...this.defaults };
    return { ...params, derived: await this.derive(password, { scheme: 'argon2id', ...params }) };
  }

  needsRehash(c) {
    const d = this.defaults;
    return c.scheme !== 'argon2id' || c.kid !== d.kid || c.memory !== d.memory || c.passes !== d.passes || c.parallelism !== d.parallelism;
  }

  /** R3-5: تغليف بصمة scrypt$salt$hex الحالية بلا معرفة الكلمة. */
  async wrapLegacy(stored) {
    const [tag, salt, hex] = String(stored).split('$');
    if (tag !== 'scrypt' || !salt || !/^[0-9a-f]{128}$/.test(hex || '')) throw new Error('LEGACY_FORMAT');
    const params = { salt: crypto.randomBytes(16), ...this.defaults };
    return { ...params, legacySalt: salt, derived: await this.#slot(() => this.#argon(Buffer.from(hex, 'hex'), params)) };
  }
}
