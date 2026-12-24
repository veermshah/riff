// Proves one account can't reach another's rows, or store more than its share, with
// plain HTTP requests against the real database. Run it after any change to schema.sql, with two throwaway accounts:
//   A_EMAIL=… A_PASSWORD=… B_EMAIL=… B_PASSWORD=… node db/check-isolation.mjs
// It writes to both accounts and clears what it wrote.
import { ACCOUNT } from '../src/shared/accountConfig.ts'

const { authUrl, dataUrl, origin } = ACCOUNT
const env = process.env
let failed = 0

async function signIn(email, password) {
  const res = await fetch(`${authUrl}/sign-in/email`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  if (!res.ok) throw new Error(`Couldn't sign in ${email}: ${res.status}`)
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const { user } = await res.json()
  const { token } = await (await fetch(`${authUrl}/token`, { headers: { origin, cookie } })).json()
  return { id: user.id, token }
}

async function call(token, method, path, body) {
  const res = await fetch(`${dataUrl}/${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', prefer: 'return=representation' },
    ...(body ? { body: JSON.stringify(body) } : {})
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* not every answer is JSON */ }
  return { status: res.status, json, text }
}

/** `ok` decides whether the answer shows the attempt got nowhere. */
async function attempt(what, request, ok) {
  const r = await request
  const good = ok(r)
  if (!good) failed++
  console.log(`${good ? 'ok  ' : 'FAIL'} ${what}: ${r.status} ${r.text.slice(0, 110).replace(/\s+/g, ' ')}`)
}

const nothing = (r) => r.status >= 400 || (r.status < 300 && Array.isArray(r.json) && r.json.length === 0)
const refused = (r) => r.status >= 400
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')

const a = await signIn(env.A_EMAIL, env.A_PASSWORD)
const b = await signIn(env.B_EMAIL, env.B_PASSWORD)
const { token: anon } = await (await fetch(`${authUrl}/token/anonymous`, { headers: { origin } })).json()

for (const table of ['songs', 'notes']) {
  console.log(`\n${table}`)
  const id = `isolation-${table}`
  const row = `${table}?id=eq.${id}`
  const secret = { secret: 'belongs to A' }
  await call(a.token, 'DELETE', row)
  await attempt('A adds a row (should work)', call(a.token, 'POST', table, { id, title: 'A', data: secret }), (r) => r.status === 201)
  await attempt('B reads everything', call(b.token, 'GET', `${table}?select=*`), (r) => r.status === 200 && r.json.every((x) => x.user_id === b.id))
  await attempt("B reads A's row by id", call(b.token, 'GET', row), nothing)
  await attempt("B reads by A's user id", call(b.token, 'GET', `${table}?user_id=eq.${a.id}`), nothing)
  await attempt("B changes A's row", call(b.token, 'PATCH', row, { title: 'taken' }), nothing)
  await attempt("B changes every row of A's", call(b.token, 'PATCH', `${table}?user_id=eq.${a.id}`, { title: 'taken' }), nothing)
  await attempt("B deletes A's row", call(b.token, 'DELETE', row), nothing)
  await attempt("B deletes every row of A's", call(b.token, 'DELETE', `${table}?user_id=eq.${a.id}`), nothing)
  await attempt('B adds a row as A (forged user_id)', call(b.token, 'POST', table, { id: `${id}-forged`, title: 'x', data: {}, user_id: a.id }), refused)
  await attempt('B adds the same id for itself (its own row)', call(b.token, 'POST', table, { id, title: 'B', data: {} }), (r) => r.status === 201 && r.json[0].user_id === b.id)
  await attempt('B gives its row to A', call(b.token, 'PATCH', row, { user_id: a.id }), refused)
  await attempt("B overwrites A's row with an upsert", call(b.token, 'POST', `${table}?on_conflict=user_id,id`, { id, title: 'x', data: {}, user_id: a.id }), refused)
  await attempt('B sets its own revision', call(b.token, 'PATCH', row, { revision: 99 }), refused)
  await attempt('No token reads', call(null, 'GET', `${table}?select=*`), refused)
  await attempt('No token adds', call(null, 'POST', table, { id: 'x', data: {} }), refused)
  await attempt('Anonymous token reads', call(anon, 'GET', `${table}?select=*`), refused)
  await attempt('Anonymous token adds', call(anon, 'POST', table, { id: 'x', data: {} }), refused)
  const [head, , sign] = b.token.split('.')
  const claims = { ...JSON.parse(Buffer.from(b.token.split('.')[1], 'base64url')), sub: a.id, id: a.id }
  await attempt("B's token rewritten to say A", call(`${head}.${b64(claims)}.${sign}`, 'GET', row), refused)
  await attempt('An unsigned token for A', call(`${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`, 'GET', row), refused)
  await attempt('B reads the sign-in tables', call(b.token, 'GET', 'user?select=*'), refused)
  await attempt("A's row is untouched", call(a.token, 'GET', row), (r) => r.json?.[0]?.title === 'A' && r.json[0].data.secret === secret.secret && r.json[0].revision === 1)
  await call(a.token, 'DELETE', row)
  await call(b.token, 'DELETE', row)
}
// The limit is 50 MB. These rows count as 1.9 MB each but are one letter over and
// over, so the database keeps them in a few KB.
console.log('\nhow much one account can store')
const big = (n) => call(a.token, 'POST', 'songs?select=id', { id: `quota-${n}`, data: { x: 'y'.repeat(1_900_000) } })
await call(a.token, 'DELETE', 'songs?id=like.quota-%25&select=id')
for (let n = 0; n < 24; n += 4) await Promise.all([0, 1, 2, 3].map((i) => big(n + i)))
const together = await Promise.all(Array.from({ length: 10 }, (_, i) => big(100 + i)))
const { json: rows } = await call(a.token, 'GET', 'songs?select=bytes')
const total = rows.reduce((sum, r) => sum + r.bytes, 0)
await attempt(`Ten more at once when two fit (${together.map((r) => r.status).join(' ')})`, { status: 200, text: `${(total / 1e6).toFixed(1)} MB stored`, json: null }, () => total <= 50e6 && together.some((r) => r.status === 413))
await call(a.token, 'DELETE', 'songs?id=like.quota-%25&select=id')

console.log(failed ? `\n${failed} FAILED` : '\nAll held.')
process.exit(failed ? 1 : 0)
