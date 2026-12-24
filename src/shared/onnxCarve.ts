// Cuts a piece out of a neural network file (ONNX), on the user's computer.
//
// The file is a protobuf message: a model holding a graph, which is a list of
// nodes, stored numbers, inputs and outputs, all known by name. Naming some
// inner values as inputs and others as outputs, and keeping only the nodes in
// between, gives a smaller network that can be steered from the middle. The
// nodes themselves are copied byte for byte.

interface Field {
  no: number
  /** Whole field, and only its contents. */
  from: number
  body: number
  to: number
}

const text = new TextDecoder()
const utf8 = new TextEncoder()

/** The fields of one message. */
function* fields(b: Uint8Array, at: number, end: number): Generator<Field> {
  const varint = () => {
    let v = 0, scale = 1
    for (;;) {
      if (at >= end) throw new Error('This model file is damaged.')
      const x = b[at++]
      v += (x & 127) * scale
      if (x < 128) return v
      scale *= 128
    }
  }
  while (at < end) {
    const from = at
    const tag = varint()
    const [no, kind] = [Math.floor(tag / 8), tag % 8]
    let body = at
    if (kind === 0) varint()
    else if (kind === 1) at += 8
    else if (kind === 5) at += 4
    else if (kind === 2) {
      const n = varint()
      body = at
      at += n
    } else throw new Error('This model file is damaged.')
    if (at > end) throw new Error('This model file is damaged.')
    yield { no, from, body, to: at }
  }
}

function varint(v: number): number[] {
  const out: number[] = []
  for (; v > 127; v = Math.floor(v / 128)) out.push((v % 128) | 128)
  return [...out, v]
}

const message = (no: number, body: ArrayLike<number>) => [...varint(no * 8 + 2), ...varint(body.length), ...Array.from(body)]
const number = (no: number, v: number) => [...varint(no * 8), ...varint(v)]

export type ValueType = 'float32' | 'int64'
export interface Value {
  name: string
  type: ValueType
  /** Lengths, or null where it depends on the input. */
  shape: (number | null)[]
}

/** The description of an input or output. */
function describe({ name, type, shape }: Value): number[] {
  const dims = shape.flatMap((n) => message(1, n === null ? [] : number(1, n)))
  const tensor = [...number(1, type === 'float32' ? 1 : 7), ...message(2, dims)]
  return [...message(1, utf8.encode(name)), ...message(2, message(1, tensor))]
}

const MODEL = { graph: 7 }
const GRAPH = { node: 1, stored: 5, input: 11, output: 12, about: 13 }

/** The network that computes `outputs` from `inputs`, whichever inner values those are. */
export function carve(model: Uint8Array, inputs: Value[], outputs: Value[]): Uint8Array {
  const graph = [...fields(model, 0, model.length)].find((f) => f.no === MODEL.graph)
  if (!graph) throw new Error('This is not a model file.')
  const parts = [...fields(model, graph.body, graph.to)]
  const read = (f: Field) => text.decode(model.subarray(f.body, f.to))
  const nodes = parts.filter((f) => f.no === GRAPH.node).map((f) => {
    const inner = [...fields(model, f.body, f.to)]
    return { f, needs: inner.filter((x) => x.no === 1).map(read), makes: inner.filter((x) => x.no === 2).map(read) }
  })

  // Backwards from what is wanted, stopping at what is given.
  const maker = new Map(nodes.flatMap((n) => n.makes.map((name) => [name, n] as const)))
  const given = new Set(inputs.map((x) => x.name))
  const used = new Set<string>()
  const kept = new Set<(typeof nodes)[number]>()
  const todo = outputs.map((x) => x.name)
  for (let name = todo.pop(); name !== undefined; name = todo.pop()) {
    if (!name || used.has(name)) continue
    used.add(name)
    const n = given.has(name) ? undefined : maker.get(name)
    if (!n || kept.has(n)) continue
    kept.add(n)
    todo.push(...n.needs)
  }
  for (const x of [...inputs, ...outputs]) if (!used.has(x.name)) throw new Error(`The model has no use for ${x.name}.`)

  const stored = parts.filter((f) => {
    if (f.no !== GRAPH.stored) return false
    const name = [...fields(model, f.body, f.to)].find((x) => x.no === 8)
    return !!name && used.has(read(name))
  })
  // Notes on inner values are only hints, and may be about nodes that are gone.
  const rest = parts.filter((f) => ![GRAPH.node, GRAPH.stored, GRAPH.input, GRAPH.output, GRAPH.about].includes(f.no))
  const pieces: Uint8Array[] = [
    ...nodes.filter((n) => kept.has(n)).map((n) => model.subarray(n.f.from, n.f.to)),
    ...[...rest, ...stored].map((f) => model.subarray(f.from, f.to)),
    Uint8Array.from([...inputs.flatMap((x) => message(GRAPH.input, describe(x))), ...outputs.flatMap((x) => message(GRAPH.output, describe(x)))])
  ]
  const size = pieces.reduce((n, p) => n + p.length, 0)
  const head = Uint8Array.from([...varint(MODEL.graph * 8 + 2), ...varint(size)])
  const out = new Uint8Array(graph.from + head.length + size + model.length - graph.to)
  let at = 0
  for (const p of [model.subarray(0, graph.from), head, ...pieces, model.subarray(graph.to)]) {
    out.set(p, at)
    at += p.length
  }
  return out
}
