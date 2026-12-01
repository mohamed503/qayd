import { HttpError } from './security.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const bad = (field) => { throw Object.assign(new HttpError(422, 'FIELD_INVALID'), { field }); };
