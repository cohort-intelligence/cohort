import { memo, useMemo } from 'react'
import type { GitDiff } from '../../shared/git-diffs'
import { DiffLines } from '../evidence/DiffLines'
import { parseUnifiedDiff } from '../evidence/unified-diff'

export const GitDiffPreview = memo(function GitDiffPreview({ diff }: { diff: GitDiff }) {
  const parsed = useMemo(() => parseUnifiedDiff(diff.patch), [diff.patch])
  const lines = parsed.files.flatMap((file) => file.lines).concat(parsed.rawLines)
  return (
    <div className="git-patch structured-diff">
      {diff.binary && (
        <p className="git-preview-notice" role="status">
          Binary file changed. Its contents cannot be shown as text.
        </p>
      )}
      {parsed.limitations.map((text) => (
        <p key={text} className="git-preview-notice" role="status">
          {text}
        </p>
      ))}
      {parsed.files
        .flatMap((file) => file.limitations)
        .map((text, index) => (
          <p key={index} className="git-preview-notice" role="status">
            {text}
          </p>
        ))}
      <div className="git-patch-counts">
        <span>+{parsed.additions}</span>
        <span>−{parsed.deletions}</span>
        <span className="muted">visible text lines</span>
      </div>
      <DiffLines lines={lines} label={`Diff for ${diff.selection.path}`} />
    </div>
  )
})
