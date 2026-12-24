// Just enough JSON Schema to check an answer that nobody else has checked:
// the keywords Riff's own schemas use. Anything else is let through.

type Schema = Record<string, unknown>

const TYPES: Record<string, (v: unknown) => boolean> = {
  object: (v) => !!v && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: Number.isInteger,
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null
}

export function matchesSchema(schema: unknown, value: unknown): boolean {
  if (!schema || typeof schema !== 'object') return true
  const s = schema as Schema
  if (Array.isArray(s.anyOf) && !s.anyOf.some((x) => matchesSchema(x, value))) return false
  if (Array.isArray(s.enum) && !s.enum.includes(value)) return false
  const types = (Array.isArray(s.type) ? s.type : [s.type]).filter((t): t is string => typeof t === 'string' && Object.hasOwn(TYPES, t))
  if (types.length && !types.some((t) => TYPES[t](value))) return false
  if (Array.isArray(value)) return value.every((x) => matchesSchema(s.items, x))
  if (TYPES.object(value)) {
    const o = value as Schema
    if (Array.isArray(s.required) && s.required.some((k) => !Object.hasOwn(o, k as string))) return false
    return Object.entries((s.properties ?? {}) as Schema).every(([k, x]) => !Object.hasOwn(o, k) || matchesSchema(x, o[k]))
  }
  return true
}

/** OpenAI only enforces a schema exactly when every object lists all its properties as required and allows no others. */
export function isStrict(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return true
  if (Array.isArray(schema)) return schema.every(isStrict)
  const s = schema as Schema
  if (s.properties && typeof s.properties === 'object') {
    const required = new Set(Array.isArray(s.required) ? s.required : [])
    if (s.additionalProperties !== false || Object.keys(s.properties).some((k) => !required.has(k))) return false
    return Object.values(s.properties).every(isStrict)
  }
  return isStrict(s.items) && isStrict(s.anyOf)
}
