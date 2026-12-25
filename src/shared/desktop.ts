// Things only the desktop app can do. Each feature declares its calls and
// events in its own file and adds them here; the main process answers them
// with `handle()` and the page reaches them through `api.desktop`.

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface DesktopCalls {}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface DesktopEvents {}

type Args<F> = F extends (...a: infer A) => unknown ? A : never
type Result<F> = F extends (...a: never[]) => infer R ? Awaited<R> : never

export interface DesktopApi {
  call<K extends keyof DesktopCalls>(name: K, ...args: Args<DesktopCalls[K]>): Promise<Result<DesktopCalls[K]>>
  on<K extends keyof DesktopEvents>(name: K, cb: (payload: DesktopEvents[K]) => void): () => void
}
