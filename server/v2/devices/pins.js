// PIN الكاشير والمشرف: 6 أرقام، لا سهل، Argon2id + pepper بمعاملات كلمة المرور (R2-06 §4، Q24).
import { keyed } from '../auth/tokens.js';

const COMMON = new Set(['000000', '123456', '654321', '112233', '102030', '123123', '696969', '159753', '147258', '258369', '147852', '123321',
  '111222', '000123', '121212', '010203', '199000', '200000', '202020', '101010', '112211', '998877', '778899', '135790', '246810']);

/** سبب الرفض أو null. */
export function pinProblem(pin) {
  if (typeof pin !== 'string' || !/^[0-9]{6}$/.test(pin)) return 'FIELD_INVALID';
  const d = [...pin].map(Number);
  if (new Set(d).size <= 2) return 'PIN_WEAK'; // 111111، 121212، 112211
  const steps = d.slice(1).map((x, i) => (x - d[i] + 10) % 10);
  if (steps.every((s) => s === steps[0])) return 'PIN_WEAK'; // 123456، 654321، 024680، 890123
  if (pin.slice(0, 3) === pin.slice(3)) return 'PIN_WEAK'; // 384384
  if (pin === [...pin].reverse().join('')) return 'PIN_WEAK'; // 123321
  if (COMMON.has(pin)) return 'PIN_WEAK';
  return null;
}

/** ملح حتمي لكل (شركة، عملية): إعادة الأمر نفسه بصمة واحدة، وكل أمر جديد ملح جديد. */
export const pinSalt = (hmacKey, companyId, operationId) => keyed(hmacKey, 'pin-salt', `${companyId}:${operationId}`).subarray(0, 16);

/** ما يصل إلى القاعدة: المعاملات والناتج، لا النص. */
export async function hashPin(hasher, pin, salt) {
  const d = hasher.defaults;
  const derived = await hasher.derive(pin, { scheme: 'argon2id', salt, ...d });
  return { salt: salt.toString('hex'), derived: derived.toString('hex'), memory: d.memory, passes: d.passes, parallelism: d.parallelism, kid: d.kid };
}
