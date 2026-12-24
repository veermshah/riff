/** Calls back with each line of a stream of bytes. Says when a line is longer than it should be. */
export function lineReader(onLine: (line: string) => void, max: number, onTooLong: () => void) {
  let held: Buffer[] = []
  let size = 0
  let over = false
  return (chunk: Buffer) => {
    let from = 0
    for (let at = chunk.indexOf(10); at >= 0 && !over; at = chunk.indexOf(10, from)) {
      held.push(chunk.subarray(from, at))
      const line = Buffer.concat(held).toString('utf8').trim()
      held = []
      size = 0
      from = at + 1
      if (line) onLine(line)
    }
    if (over) return
    held.push(chunk.subarray(from))
    size += chunk.length - from
    if (size > max) {
      over = true
      held = []
      onTooLong()
    }
  }
}
