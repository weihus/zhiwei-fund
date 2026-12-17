import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { takeInitialPair } from './sync/client.ts'
import './styles.css'

const initialPair = takeInitialPair()
const root = document.getElementById('root')
if (root) createRoot(root).render(<StrictMode><App initialPair={initialPair} /></StrictMode>)
