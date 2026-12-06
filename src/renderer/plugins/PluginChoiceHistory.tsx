import { Check, Minus } from 'lucide-react'
import type { PluginChoice } from '../../shared/conversation-plugins'
import { MCP_ISSUE_MESSAGE } from '../../shared/plugin-library'

const actionLabel: Record<PluginChoice['action'], string> = {
  'add-to-library': 'Add to library only',
  'add-and-enable': 'Add and enable for this Agent',
  'retry-enable': 'Retry enabling',
  'check-connection': 'Check connection',
  'save-credentials': 'Save credentials and check',
  'disable-tool': 'Turn off this tool',
  'remove-service': 'Remove service from this Agent',
}

function outcomeLabel(choice: PluginChoice, tool: boolean): string {
  const verified = tool
    ? 'Connection verified, but this tool and its permissions were not tested. No tools were called.'
    : 'Connection verified. No tools were called.'
  switch (choice.outcome) {
    case 'added':
      return 'Added to the library. Not enabled for any Agent by this choice.'
    case 'enabled':
      return choice.action === 'retry-enable'
        ? 'Enabled for this Agent. Nothing was imported again.'
        : 'Added to the library and enabled for this Agent.'
    case 'added-not-enabled':
      return 'Added to the library, but not enabled. You can retry without importing again.'
    case 'connection-verified':
      return verified
    case 'connection-not-verified':
      return 'Connection could not be verified.'
    case 'credentials-saved-verified':
      return `Credentials saved. ${verified}`
    case 'credentials-saved-not-verified':
      return 'Credentials saved, but the connection could not be verified.'
    case 'removed':
      return tool
        ? 'Tool turned off for this Agent only.'
        : 'Service detached from this Agent only.'
    case 'failed':
      return 'Could not complete this action.'
  }
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

export function PluginChoiceHistory({
  choices,
  tool = false,
}: {
  choices?: PluginChoice[]
  tool?: boolean
}) {
  return (
    <div aria-live="polite" className="conversation-plugin-receipts">
      {choices?.length ? (
        <>
          <div className="eyebrow">Your choices</div>
          <ol aria-label="Your choices">
            {choices.map((choice) => {
              const date = new Date(choice.at)
              const incomplete =
                choice.outcome === 'failed' ||
                choice.outcome.endsWith('-not-verified') ||
                choice.outcome === 'added-not-enabled'
              return (
                <li key={choice.id} data-incomplete={incomplete || undefined}>
                  <span className="conversation-plugin-receipt-icon" aria-hidden="true">
                    {incomplete ? <Minus size={13} /> : <Check size={13} />}
                  </span>
                  <div className="conversation-plugin-receipt-heading">
                    <strong>{actionLabel[choice.action]}</strong>
                    <time dateTime={date.toISOString()}>{dateFormat.format(date)}</time>
                  </div>
                  <p className="muted">
                    {outcomeLabel(choice, tool)}
                    {choice.issue ? ` ${MCP_ISSUE_MESSAGE[choice.issue]}` : ''}
                  </p>
                </li>
              )
            })}
          </ol>
        </>
      ) : null}
    </div>
  )
}
