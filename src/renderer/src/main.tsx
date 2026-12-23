import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

// The piano roll and the reels are drawn on canvas, so the fonts have to be there first.
const fonts = ['16px "Shrikhand"', '16px "Courier Prime"', 'bold 16px "Courier Prime"'].map((f) => document.fonts.load(f))
void Promise.allSettled(fonts).then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
)
