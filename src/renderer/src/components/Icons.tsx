import type { ReactNode } from 'react'

// One small set of drawn icons, so nothing depends on the system's emoji.
const icon = (children: ReactNode) =>
  function Icon() {
    return (
      <svg className="ico" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
      </svg>
    )
  }

export const PlayIcon = icon(<path d="M6 3.5v13l10.5-6.5z" fill="currentColor" />)
export const StopIcon = icon(<rect x="5" y="5" width="10" height="10" rx="1" fill="currentColor" />)
export const UndoIcon = icon(<path d="M7.5 4 3.5 8l4 4M4 8h7.5a4.5 4.5 0 0 1 0 9H8" />)
export const RedoIcon = icon(<path d="m12.5 4 4 4-4 4M16 8H8.5a4.5 4.5 0 0 0 0 9H12" />)
export const CloseIcon = icon(<path d="m5 5 10 10M15 5 5 15" />)
export const KeycapIcon = icon(<><rect x="2.5" y="2.5" width="15" height="15" rx="3" /><path d="M5 4.5h10V13H5z" /></>)
export const MicIcon = icon(<><rect x="7" y="2" width="6" height="10" rx="3" /><path d="M4 9.5a6 6 0 0 0 12 0M10 15.5V18" /></>)
export const LockIcon = icon(<><rect x="4" y="9" width="12" height="8.5" rx="1.5" fill="currentColor" /><path d="M6.5 9V6.5a3.5 3.5 0 0 1 7 0V9" /></>)
export const UnlockIcon = icon(<><rect x="4" y="9" width="12" height="8.5" rx="1.5" /><path d="M6.5 9V5.5a3.5 3.5 0 0 1 6.800-1.200" /></>)
export const PencilIcon = icon(<path d="m3 17 1-4L13.5 3.5l3 3L7 16zM11.5 5.5l3 3" />)
export const NotebookIcon = icon(<><rect x="4.5" y="2.5" width="12" height="15" rx="1.5" /><path d="M2.5 6h4M2.5 10h4M2.5 14h4M9.5 7h4M9.5 10.5h4" /></>)
export const ReelIcon = icon(<><circle cx="10" cy="10" r="7.5" /><circle cx="10" cy="10" r="2.200" /><path d="M10 2.5v3M10 14.5v3M2.5 10h3M14.5 10h3" /></>)
export const SlidersIcon = icon(<path d="M4 6h5M13 6h3M4 14h2M10 14h6M11 4v4M8 12v4" />)
export const LeftIcon = icon(<path d="m12.5 4-6 6 6 6" />)
export const RightIcon = icon(<path d="m7.5 4 6 6-6 6" />)
export const LoopIcon = icon(<path d="M4 9V8a3 3 0 0 1 3-3h9m-2.500-2.500L16 5l-2.500 2.500M16 11v1a3 3 0 0 1-3 3H4m2.500-2.500L4 15l2.500 2.500" />)
export const SongsIcon = icon(<><path d="M7 15V4.500l9-1.500v10.500" /><circle cx="4.900" cy="15" r="2.200" /><circle cx="13.900" cy="13.500" r="2.200" /></>)
