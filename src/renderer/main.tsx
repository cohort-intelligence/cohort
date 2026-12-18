import { Component, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initializeAppearance } from './workspace/appearance'
import './styles.css'
import { BRAND } from '../shared/brand'
import { BrandMark } from './components/BrandMark'

class ErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }

  static getDerivedStateFromError(error: Error): { error: string } {
    return { error: error.message }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`${BRAND.displayName} UI failed:`, error, info.componentStack)
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <main className="fatal">
          <BrandMark />
          <h1>{BRAND.displayName} could not render</h1>
          <pre>{this.state.error}</pre>
          <button onClick={() => location.reload()}>Reload saved workspace</button>
        </main>
      )
    }
    return this.props.children
  }
}

initializeAppearance()
const root = createRoot(document.getElementById('root')!)
void window.cohort.bootstrap().then(
  (snapshot) => {
    const initialAppearance = initializeAppearance(
      snapshot.settings?.global.appearance,
      snapshot.settings?.global.reduceTransparency,
      snapshot.settings?.global.surfaceTransparency,
    )
    root.render(
      <ErrorBoundary>
        <App initialAppearance={initialAppearance} initialSnapshot={snapshot} />
      </ErrorBoundary>,
    )
  },
  (error: unknown) => {
    console.error('Workspace initialization failed:', error)
    root.render(
      <main className="fatal">
        <BrandMark />
        <h1>{BRAND.displayName} could not open</h1>
        <p>{error instanceof Error ? error.message : String(error)}</p>
        <button onClick={() => location.reload()}>Retry</button>
      </main>,
    )
  },
)
