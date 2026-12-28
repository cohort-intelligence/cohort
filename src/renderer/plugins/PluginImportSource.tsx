import { FolderOpen } from 'lucide-react'

import type { PluginImportState } from './usePluginImport'
function autofocus(element: HTMLElement | null): void {
  // React autoFocus runs before showModal; native autofocus participates in dialog focus.
  if (element) element.autofocus = true
}
export function renderPluginImportSource({
  id,
  type,
  form,
  direct,
}: {
  id: string
  type: 'skill' | 'mcp'
  form: PluginImportState
  direct: boolean
}) {
  const {
    value,
    setValue,
    method,
    setMethod,
    name,
    setName,
    url,
    setUrl,
    command,
    setCommand,
    args,
    setArgs,
    environment,
    setEnvironment,
    configuration,
    setConfiguration,
    authentication,
    setAuthentication,
    header,
    setHeader,
    headerVariable,
    setHeaderVariable,
    execute,
  } = form
  return type === 'skill' ? (
    <div className="field">
      <label htmlFor={`${id}-source`}>Skill folder or GitHub URL</label>
      <div className="plugin-source-input">
        <input
          id={`${id}-source`}
          ref={autofocus}
          required
          type="text"
          value={value}
          maxLength={4096}
          autoComplete="off"
          spellCheck={false}
          placeholder="Local folder path or https://github.com/owner/repo/tree/main/skills"
          onChange={(event) => setValue(event.target.value)}
        />
        <button
          type="button"
          aria-label="Choose Skill folder"
          onClick={() =>
            void execute(async () => {
              const path = await window.cohort.choosePluginDirectory()
              if (path) setValue(path)
            })
          }
        >
          <FolderOpen size={15} aria-hidden="true" />
          Browse…
        </button>
      </div>
      <span className="muted">
        {direct
          ? 'Adds all Skills in the source without running scripts. To choose individual Skills, import from the global library.'
          : 'Accepts a single SKILL.md directory, a multi-Skill folder, or a public GitHub URL.'}
      </span>
    </div>
  ) : (
    <>
      {!form.conversationSetup && (
        <label className="field">
          Connection
          <select
            value={method}
            onChange={(event) =>
              setMethod(
                event.target.value === 'config'
                  ? 'config'
                  : event.target.value === 'stdio'
                    ? 'stdio'
                    : 'http',
              )
            }
          >
            <option value="http">HTTP service address</option>
            <option value="config">Paste MCP configuration</option>
            <option value="stdio">Local process (advanced)</option>
          </select>
        </label>
      )}
      {method === 'config' ? (
        <label className="field">
          MCP configuration JSON
          <textarea
            ref={autofocus}
            required
            rows={direct ? 5 : 8}
            spellCheck={false}
            value={configuration}
            maxLength={256000}
            placeholder={'{"mcpServers": {"service": {"url": "https://example.com/mcp"}}}'}
            onChange={(event) => setConfiguration(event.target.value)}
          />
        </label>
      ) : (
        <>
          <label className="field">
            Service name
            <input
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {method === 'http' ? (
            <>
              <label className="field">
                Service address
                <input
                  ref={autofocus}
                  required
                  type="url"
                  maxLength={4096}
                  value={url}
                  placeholder="https://example.com/mcp"
                  onChange={(event) => setUrl(event.target.value)}
                />
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={authentication}
                  onChange={(event) => setAuthentication(event.target.checked)}
                />
                This service needs an authentication header
              </label>
              {authentication && (
                <div className="plugin-field-pair">
                  <label className="field">
                    Header name
                    <input
                      required
                      value={header}
                      onChange={(event) => setHeader(event.target.value)}
                    />
                  </label>
                  <label className="field">
                    Credential reference
                    <input
                      required
                      value={headerVariable}
                      onChange={(event) => setHeaderVariable(event.target.value)}
                    />
                  </label>
                </div>
              )}
            </>
          ) : (
            <>
              <label className="field">
                Command
                <input
                  ref={autofocus}
                  required
                  value={command}
                  maxLength={4096}
                  placeholder="npx"
                  onChange={(event) => setCommand(event.target.value)}
                />
              </label>
              <label className="field">
                Arguments (one per line)
                <textarea rows={4} value={args} onChange={(event) => setArgs(event.target.value)} />
              </label>
              <label className="field">
                Environment variable names (one per line)
                <textarea
                  rows={2}
                  value={environment}
                  onChange={(event) => setEnvironment(event.target.value)}
                />
              </label>
            </>
          )}
        </>
      )}
      {(!direct || method === 'stdio') && (
        <p className="muted">Local commands run only when you select Start and check.</p>
      )}
    </>
  )
}
