/** A song title as a file name. Letters of any alphabet are fine; path characters are not. */
export const safeName = (name: string) => name.replace(/[^\p{L}\p{N}\-_ ]+/gu, '').trim().slice(0, 80) || 'untitled'
