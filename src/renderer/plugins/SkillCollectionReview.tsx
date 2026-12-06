import { useState } from 'react'
import type { PluginImportState } from './usePluginImport'

export function SkillCollectionReview({
  form,
}: {
  form: Pick<PluginImportState, 'value' | 'preview' | 'selected' | 'setSelected' | 'toggle'>
}) {
  const { value, preview, selected, setSelected, toggle } = form
  const [revealed, setRevealed] = useState(false)
  const [query, setQuery] = useState('')
  const skills = preview?.skills ?? []
  const revision = skills[0]?.revision
  const term = query.trim().toLowerCase()
  const matching = revealed
    ? skills.filter((skill) =>
        `${skill.name} ${skill.subdirectory ?? ''}`.toLowerCase().includes(term),
      )
    : []
  const ids = new Set(selected)
  const alreadySaved = skills.filter((skill) => skill.existingPluginId && ids.has(skill.id)).length
  const allMatching = matching.every((skill) => ids.has(skill.id))
  const toggleMatching = () => {
    if (allMatching) for (const skill of matching) ids.delete(skill.id)
    else for (const skill of matching) ids.add(skill.id)
    setSelected([...ids])
  }

  return (
    <div className="skill-collection-review">
      <code className="conversation-plugin-source">{value}</code>
      <div className="skill-collection-summary">
        <strong>
          {skills.length} {skills.length === 1 ? 'Skill' : 'Skills'}
        </strong>
        <span className="muted" role="status">
          {selected.length} selected
        </span>
        {alreadySaved > 0 && <span className="muted">{alreadySaved} already in library</span>}
        {revision && (
          <span className="muted">
            Pinned commit <code title={revision}>{revision.slice(0, 12)}</code>
          </span>
        )}
      </div>
      <details
        onToggle={(event) => {
          if (event.currentTarget.open) setRevealed(true)
        }}
      >
        <summary>Review and adjust selection</summary>
        {revealed && (
          <>
            <div className="skill-collection-filter">
              <input
                type="search"
                aria-label="Filter Skills"
                placeholder="Filter by Skill or folder"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <button
                type="button"
                className="text-link"
                disabled={!matching.length}
                onClick={toggleMatching}
              >
                {allMatching && matching.length ? 'Clear' : 'Select all'}
                {term ? ' matching' : ''}
              </button>
            </div>
            {matching.length ? (
              <ul className="skill-collection-list" aria-label="Skills in collection">
                {matching.map((skill) => (
                  <li key={skill.id}>
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        aria-label={`Import ${skill.name}`}
                        checked={ids.has(skill.id)}
                        onChange={(event) => toggle(skill.id, event.target.checked)}
                      />
                      <strong>{skill.name}</strong>
                    </label>
                    <code className="muted">{skill.subdirectory || '.'}</code>
                    {skill.existingPluginId && <span className="muted">Already in library</span>}
                    <details>
                      <summary>Included files ({skill.files.length})</summary>
                      <p>{skill.description}</p>
                      {skill.scripts.length > 0 && (
                        <p className="warning">Contains scripts. Import does not run them.</p>
                      )}
                      <ul>
                        {skill.files.map((file) => (
                          <li key={file}>
                            <code>{file}</code>
                          </li>
                        ))}
                      </ul>
                    </details>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted" role="status">
                No Skills match this filter.
              </p>
            )}
          </>
        )}
      </details>
    </div>
  )
}
