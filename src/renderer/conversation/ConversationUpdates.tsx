import { ArrowDown } from 'lucide-react'

export function ConversationUpdates({ count, jump }: { count: number; jump(): void }) {
  const status =
    count > 0 ? `${count} new ${count === 1 ? 'update' : 'updates'}` : 'Reading earlier messages'

  return (
    <div className="conversation-updates">
      <span id="conversation-new-updates" className="sr-only" role="status">
        {status}
      </span>
      <button
        aria-label="Jump to latest"
        aria-describedby="conversation-new-updates"
        title={count > 0 ? `${status}. Jump to latest` : 'Jump to latest'}
        onClick={jump}
      >
        <ArrowDown size={16} aria-hidden="true" />
        {count > 0 && (
          <span className="conversation-update-count" aria-hidden="true">
            {count}
          </span>
        )}
      </button>
    </div>
  )
}
