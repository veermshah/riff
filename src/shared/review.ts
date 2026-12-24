export type ReviewSongRequest = { project: import('./project').Project }
export type ReviewSongResult = { ok: false; error: string }
export const reviewSong = async (_ai: unknown, _req: ReviewSongRequest): Promise<ReviewSongResult> => ({ ok: false, error: '' })
