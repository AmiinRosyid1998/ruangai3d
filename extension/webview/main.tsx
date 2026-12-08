// Webview entry: the unchanged Ruang UI, with its `/api` requests answered by the extension.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { App } from '../../src/App.tsx'
import { installBridge } from './bridge.ts'

installBridge()

// Follow the VS Code theme until the user picks one in the header.
try {
  if (!localStorage.getItem('mc.theme')) localStorage.setItem('mc.theme', document.body.classList.contains('vscode-light') ? 'light' : 'dark')
  document.documentElement.dataset.theme = localStorage.getItem('mc.theme') ?? 'dark'
} catch { /* storage may be blocked */ }

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
