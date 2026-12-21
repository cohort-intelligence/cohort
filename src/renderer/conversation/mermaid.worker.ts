import mermaid, { MermaidError } from 'mermaid'
import type { MermaidRequest, MermaidResult } from './mermaid-client'

const MAX_DIAGRAM_DIMENSION = 4_096

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'stricter',
  imageLabels: false,
  secure: ['theme', 'themeVariables', 'themeCSS', 'fontFamily'],
  fontFamily: 'system-ui, sans-serif',
  output: { cssVariables: false },
  limits: { maxNodes: 200, maxEdges: 200, maxDepth: 20, maxOutputLength: 256_000 },
})

async function renderDiagram({ code, colorScheme }: MermaidRequest): Promise<MermaidResult> {
  try {
    const { svg, width, height } = await mermaid.render('cohort-mermaid', code, {
      config: { theme: colorScheme === 'dark' ? 'redux-dark' : 'redux' },
    })
    if (
      [width, height].some(
        (size) => !Number.isFinite(size) || size <= 0 || size > MAX_DIAGRAM_DIMENSION,
      )
    )
      return { kind: 'error', message: 'This diagram is too large to preview.' }

    // Display the result only in image mode, never as markup in the application document.
    return { kind: 'diagram', src: `data:image/svg+xml,${encodeURIComponent(svg)}`, width, height }
  } catch (error) {
    const errorCode = error instanceof MermaidError ? error.code : null
    const message =
      errorCode === 'LIMIT'
        ? 'This Mermaid diagram exceeds the preview complexity limit.'
        : errorCode === 'SYNTAX' || errorCode === 'SEMANTIC'
          ? 'Check the Mermaid syntax to preview this diagram.'
          : errorCode === 'UNSUPPORTED_DIAGRAM'
            ? 'This Mermaid diagram type is not available in the preview.'
            : 'Could not render this Mermaid diagram.'
    return { kind: 'error', message }
  }
}

self.onmessage = (event: MessageEvent<MermaidRequest>) => {
  void renderDiagram(event.data).then((result) => self.postMessage(result))
}
