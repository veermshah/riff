import type { Lane, Project, Take } from '@shared/project'
import type { Player } from '../hooks/usePlayer'
import type { Vocals } from '../hooks/useVocals'

export function PitchEditor(_: { project: Project; lane: Lane; take: Take; player: Player; vocals: Vocals; onClose: () => void }) {
  return null
}
