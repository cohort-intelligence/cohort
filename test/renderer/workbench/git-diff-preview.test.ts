import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { GitDiff } from '../../../src/shared/git-diffs'
import { GitDiffPreview } from '../../../src/renderer/workbench/GitDiffPreview'

const diff: GitDiff = {
  scope: { projectId: 'project', sourceId: 'source', directoryKey: 'a'.repeat(64) },
  selection: { group: 'changes', path: 'src/feature.ts' },
  revision: 'b'.repeat(64),
  patch: '--- a/src/feature.ts\n+++ b/src/feature.ts\n@@ -100,2 +200,2 @@\n shared\n-old\n+new',
  binary: false,
  limited: false,
}

describe('Workbench diff presentation', () => {
  it('keeps grounded old/new positions and never numbers patch metadata as source', () => {
    const html = renderToStaticMarkup(createElement(GitDiffPreview, { diff }))
    expect(html).toContain('data-old-line="100" data-new-line="200"')
    expect(html).toContain('data-old-line="101"')
    expect(html).toContain('data-new-line="201"')
    expect(html).toContain('class="diff-row removed"')
    expect(html).toContain('class="diff-row added"')
    expect(html).toContain('Old source line unavailable')
    expect(html).not.toContain('Old source line 1"')
    expect(html).toContain('aria-label="Diff for src/feature.ts"')
    expect(html).toContain('tabindex="0"')
  })

  it('retains raw fallback and shows incomplete hunk limitations', () => {
    const html = renderToStaticMarkup(
      createElement(GitDiffPreview, {
        diff: { ...diff, patch: `${diff.patch}\n@@ -300,2 +400,2 @@\n unfinished` },
      }),
    )
    expect(html).toContain('Incomplete hunk')
    expect(html).toContain('data-old-line="300" data-new-line="400"')
    const raw = renderToStaticMarkup(
      createElement(GitDiffPreview, {
        diff: { ...diff, patch: '+Synthetic diff\n-Synthetic removed line' },
      }),
    )
    expect(raw).toContain('+Synthetic diff')
    expect(raw).toContain('-Synthetic removed line')
    expect(raw).not.toContain('data-old-line=')
    expect(raw).not.toContain('data-new-line=')
  })

  it('sizes gutters for real large source positions', () => {
    const html = renderToStaticMarkup(
      createElement(GitDiffPreview, {
        diff: { ...diff, patch: '--- a/file\n+++ b/file\n@@ -10000000 +20000000 @@\n-old\n+new' },
      }),
    )
    expect(html).toContain('--diff-gutter-width:10ch')
    expect(html).toContain('Old source line 10000000')
    expect(html).toContain('New source line 20000000')
  })
})
