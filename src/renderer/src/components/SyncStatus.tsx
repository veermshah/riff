import '../styles/account.css'
import { useAccount } from '../hooks/useAccount'
import { ago } from '../lib/format'

/** Next to "Saved": whether your other computers have your songs too. */
export function SyncStatus({ onOpen }: { onOpen: () => void }) {
  const { user, ended, syncing, synced, problem, stuck } = useAccount()
  if (!user && !ended) return null
  const bad = !!ended || (!!problem && problem.kind !== 'offline') || stuck.length > 0
  const text = ended ? 'Signed out' : problem?.kind === 'offline' ? 'Offline' : bad ? 'Not all synced' : syncing && !synced ? 'Syncing…' : 'Synced'
  const title = ended ? 'Sign in again to keep syncing' : problem?.text ?? (stuck.length ? 'Some songs can\'t be synced. Click to see which.' : synced ? `Synced ${ago(synced)}` : 'Copying your songs to your account')
  return <button className={`link saved sync-status${bad ? ' bad' : ''}`} title={title} onClick={onOpen}>{text}</button>
}
