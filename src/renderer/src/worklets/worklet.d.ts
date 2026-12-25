// The audio thread's own globals, which TypeScript's browser types leave out.
declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor(options?: AudioWorkletNodeOptions)
}
declare function registerProcessor(name: string, ctor: new (options: AudioWorkletNodeOptions) => AudioWorkletProcessor): void
declare const currentFrame: number
declare const currentTime: number
declare const sampleRate: number

declare module '*?worker&url' {
  const url: string
  export default url
}
