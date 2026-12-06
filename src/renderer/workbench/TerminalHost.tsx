import { useEffect, useRef, useState } from 'react'
import { Copy, Keyboard, Play, RotateCw } from 'lucide-react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { errorMessage } from '../../shared/contracts/errors'
import { TERMINAL_LIMITS, type TerminalInfo } from '../../shared/terminal'
import { terminalInputChunks } from './terminal-input'

const defaultTerminalFont = "'Cascadia Code', 'SFMono-Regular', Consolas, monospace"

function theme(element: HTMLElement): ITheme {
  const style = getComputedStyle(element)
  return {
    background: style.backgroundColor,
    foreground: style.color,
    cursor: style.color,
    selectionBackground: style.getPropertyValue('--terminal-selection').trim(),
    black: '#21252b',
    red: '#e06c75',
    green: '#98c379',
    yellow: '#e5c07b',
    blue: '#61afef',
    magenta: '#c678dd',
    cyan: '#56b6c2',
    white: '#d7dae0',
    brightBlack: '#7f848e',
    brightRed: '#ff7a85',
    brightGreen: '#b3df91',
    brightYellow: '#f5d491',
    brightBlue: '#81c4ff',
    brightMagenta: '#e499ff',
    brightCyan: '#79d4df',
    brightWhite: '#ffffff',
  }
}

export function TerminalHost({
  info,
  fontFamily,
  visible,
  autoStart,
  restart,
  focusTab,
}: {
  info: TerminalInfo
  fontFamily: string | null
  visible: boolean
  autoStart: boolean
  restart(): void
  focusTab(): void
}) {
  const mount = useRef<HTMLDivElement>(null)
  const instance = useRef<Terminal | null>(null)
  const fitInstance = useRef<(() => void) | null>(null)
  const startInstance = useRef<((focus?: boolean) => Promise<void>) | null>(null)
  const autoStartAttempted = useRef(false)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const infoRef = useRef(info)
  infoRef.current = info
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [selection, setSelection] = useState(false)
  const [tabFocus, setTabFocus] = useState(false)
  const tabFocusRef = useRef(tabFocus)
  tabFocusRef.current = tabFocus
  const focusTabRef = useRef(focusTab)
  focusTabRef.current = focusTab
  const platform = document.documentElement.dataset.platform
  const mac = platform === 'darwin'
  const fallback = mac ? `'Hack Nerd Font Mono', Hack, ${defaultTerminalFont}` : defaultTerminalFont
  const fontStack = fontFamily ? `${JSON.stringify(fontFamily)}, ${fallback}` : fallback
  const fontStackRef = useRef(fontStack)
  fontStackRef.current = fontStack
  const keyboardHelp = `${mac ? 'Command' : 'Ctrl'}+Shift+M switches Tab between shell completion and moving focus. Escape stays in the shell.`

  useEffect(() => {
    autoStartAttempted.current = false
    const element = mount.current
    if (!element) return
    let disposed = false
    let lastSequence = 0
    let writes = Promise.resolve()
    let inputFailed = false
    let lastSize: string | null = null
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
    const terminal = new Terminal({
      scrollback: TERMINAL_LIMITS.scrollback,
      fontFamily: fontStackRef.current,
      fontSize: 12,
      lineHeight: 1.25,
      cursorBlink: !reducedMotion.matches,
      cursorStyle: 'bar',
      minimumContrastRatio: 4.5,
      allowProposedApi: false,
      disableStdin: infoRef.current.status !== 'running',
      theme: theme(element),
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(element)
    instance.current = terminal
    const fail = (message: string): void => {
      if (!disposed) setError(message)
    }
    let accessibilityChanged = false
    const screenReader = window.cohort.terminal.onScreenReaderChanged((enabled) => {
      accessibilityChanged = true
      terminal.options.screenReaderMode = enabled
    })
    void window.cohort.terminal.screenReaderEnabled().then(
      (enabled) => {
        if (!disposed && !accessibilityChanged) terminal.options.screenReaderMode = enabled
      },
      (failure: unknown) =>
        fail(`Terminal accessibility could not be detected: ${errorMessage(failure)}`),
    )
    const resizeNative = (): void => {
      if (infoRef.current.status !== 'running') {
        lastSize = null
        return
      }
      if (!visibleRef.current) return
      const size = `${terminal.cols}:${terminal.rows}`
      if (lastSize === size) return
      lastSize = size
      void window.cohort.terminal
        .resize(info.id, { columns: terminal.cols, rows: terminal.rows })
        .catch((failure: unknown) => {
          lastSize = null
          fail(`Terminal resize failed: ${errorMessage(failure)}`)
        })
    }
    const fitVisible = (): void => {
      if (disposed || !visibleRef.current || !element.clientWidth || !element.clientHeight) return
      const dimensions = fit.proposeDimensions()
      if (!dimensions) return
      terminal.resize(
        Math.max(2, Math.min(dimensions.cols, TERMINAL_LIMITS.columns)),
        Math.max(1, Math.min(dimensions.rows, TERMINAL_LIMITS.rows)),
      )
      resizeNative()
    }
    fitInstance.current = fitVisible
    const output = window.cohort.terminal.subscribe((event) => {
      if (event.type !== 'data' || event.id !== info.id || disposed) return
      if (event.sequence !== lastSequence + 1) {
        fail('Terminal output arrived out of order. Restart the shell to reconnect safely.')
        terminal.options.disableStdin = true
        return
      }
      lastSequence = event.sequence
      terminal.write(event.data, () => {
        if (!disposed)
          void window.cohort.terminal
            .acknowledge(info.id, event.sequence)
            .catch((failure: unknown) =>
              fail(`Terminal output acknowledgement failed: ${errorMessage(failure)}`),
            )
      })
    })
    const input = terminal.onData((data) => {
      if (infoRef.current.status !== 'running' || inputFailed) return
      for (const chunk of terminalInputChunks(data)) {
        writes = writes
          .then(async () => {
            if (!disposed && !inputFailed) await window.cohort.terminal.write(info.id, chunk)
          })
          .catch((failure: unknown) => {
            inputFailed = true
            terminal.options.disableStdin = true
            fail(`Terminal input failed: ${errorMessage(failure)}. Restart to reconnect.`)
          })
      }
    })
    const resize = terminal.onResize(resizeNative)
    const selected = terminal.onSelectionChange(() => {
      if (!disposed) setSelection(terminal.hasSelection())
    })
    const handlers = [
      terminal.parser.registerOscHandler(52, () => true),
      terminal.parser.registerOscHandler(8, () => true),
    ]
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      const modifier = mac ? event.metaKey : event.ctrlKey
      if (modifier && event.key === ',') return false
      if (modifier && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault()
        setTabFocus((previous) => !previous)
        return false
      }
      const copy = modifier && event.key.toLowerCase() === 'c' && (mac || event.shiftKey)
      const paste = modifier && event.key.toLowerCase() === 'v' && (mac || event.shiftKey)
      if (copy) {
        event.preventDefault()
        if (terminal.hasSelection())
          void window.cohort
            .copy(terminal.getSelection())
            .catch((failure: unknown) =>
              fail(`Terminal selection could not be copied: ${errorMessage(failure)}`),
            )
        return false
      }
      if (paste) {
        event.preventDefault()
        void window.cohort.terminal.readClipboard(info.id).then(
          (text) => {
            if (!disposed) terminal.paste(text)
          },
          (failure: unknown) => fail(`Clipboard could not be pasted: ${errorMessage(failure)}`),
        )
        return false
      }
      if (tabFocusRef.current && event.key === 'Tab') return false
      return true
    })
    startInstance.current = async (focus = true) => {
      if (infoRef.current.status !== 'prepared') return
      setStarting(true)
      setError(null)
      fitVisible()
      try {
        await window.cohort.terminal.start(info.id, {
          columns: Math.max(2, Math.min(terminal.cols, TERMINAL_LIMITS.columns)),
          rows: Math.max(1, Math.min(terminal.rows, TERMINAL_LIMITS.rows)),
        })
        if (!disposed && focus && visibleRef.current) terminal.focus()
      } catch (failure) {
        fail(`Terminal could not start: ${errorMessage(failure)}`)
      } finally {
        if (!disposed) setStarting(false)
      }
    }
    const observer = new ResizeObserver(fitVisible)
    observer.observe(element)
    const appearance = new MutationObserver(() => {
      terminal.options.theme = theme(element)
      fitVisible()
    })
    appearance.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style'],
    })
    const motion = (): void => {
      terminal.options.cursorBlink = !reducedMotion.matches
    }
    reducedMotion.addEventListener('change', motion)
    document.fonts.addEventListener('loadingdone', fitVisible)
    void document.fonts.ready.then(fitVisible)
    fitVisible()
    return () => {
      disposed = true
      observer.disconnect()
      appearance.disconnect()
      reducedMotion.removeEventListener('change', motion)
      document.fonts.removeEventListener('loadingdone', fitVisible)
      output()
      screenReader()
      input.dispose()
      resize.dispose()
      selected.dispose()
      for (const handler of handlers) handler.dispose()
      terminal.dispose()
      instance.current = null
      fitInstance.current = null
      startInstance.current = null
    }
  }, [info.id])

  useEffect(() => {
    if (instance.current) instance.current.options.disableStdin = info.status !== 'running'
    if (info.status === 'running') fitInstance.current?.()
  }, [info.status])
  useEffect(() => {
    const terminal = instance.current
    if (!terminal || !visible) return
    if (terminal.options.fontFamily !== fontStack) terminal.options.fontFamily = fontStack
    fitInstance.current?.()
    if (terminal.rows > 0) terminal.refresh(0, terminal.rows - 1)
  }, [visible, fontStack])
  useEffect(() => {
    let active = true
    if ((autoStart || visible) && info.status === 'prepared' && !autoStartAttempted.current) {
      const shouldFocus = autoStart
      queueMicrotask(() => {
        if (!active || autoStartAttempted.current) return
        autoStartAttempted.current = true
        void startInstance.current?.(shouldFocus)
      })
    }
    return () => {
      active = false
    }
  }, [autoStart, visible, info.id, info.status])

  const status =
    info.status === 'running'
      ? `${info.shell ?? 'Shell'} / PID ${info.pid}`
      : info.status === 'prepared'
        ? 'Not started'
        : info.status === 'exited'
          ? `Exited / code ${info.exitCode ?? 'unknown'}`
          : info.status
  return (
    <div
      className="terminal-host"
      data-terminal-id={info.id}
      data-terminal-pid={info.pid ?? ''}
      data-terminal-status={info.status}
      hidden={!visible}
    >
      <div className="workbench-terminal-toolbar">
        <span className="terminal-status" role="status">
          {status}
        </span>
        <button
          className="icon-button"
          aria-label="Copy terminal selection"
          title="Copy terminal selection"
          disabled={!selection}
          onClick={() => {
            const value = instance.current?.getSelection()
            if (value)
              void window.cohort
                .copy(value)
                .catch((failure: unknown) =>
                  setError(`Selection could not be copied: ${errorMessage(failure)}`),
                )
          }}
        >
          <Copy size={14} />
        </button>
        {info.status === 'prepared' ? (
          <button
            key="start"
            className="workbench-terminal-start"
            disabled={starting}
            onClick={() => void startInstance.current?.()}
          >
            <Play size={13} />
            {starting ? 'Starting...' : 'Start terminal'}
          </button>
        ) : (
          <button
            key="restart"
            className="icon-button"
            aria-label="Restart terminal"
            title="Restart terminal"
            disabled={starting || info.status === 'starting' || info.status === 'closing'}
            onClick={restart}
          >
            <RotateCw size={14} />
          </button>
        )}
      </div>
      <p className="terminal-started-in" title={info.context.directory}>
        Started in {info.context.directory}
      </p>
      {(error || info.message) && (
        <p className="workbench-local-error" role="alert">
          {error ?? info.message}
        </p>
      )}
      {info.status === 'prepared' && (
        <p className="workbench-terminal-intro">
          A local interactive shell, separate from your Agent. Its starting directory is not a
          sandbox.
        </p>
      )}
      <div
        className="terminal-emulator"
        ref={mount}
        aria-label="Interactive terminal"
        aria-describedby={`${info.id}-keyboard-help`}
      />
      <div className="terminal-footer">
        <button
          className="icon-button terminal-tab-mode"
          aria-label="Terminal Tab focus mode"
          title={keyboardHelp}
          aria-pressed={tabFocus}
          onClick={() => setTabFocus((previous) => !previous)}
        >
          <Keyboard size={13} />
          Tab: {tabFocus ? 'move focus' : 'completion'}
        </button>
        <button className="icon-button" onClick={() => focusTabRef.current()}>
          Leave terminal
        </button>
      </div>
      <span className="sr-only" id={`${info.id}-keyboard-help`}>
        {keyboardHelp}
      </span>
    </div>
  )
}
