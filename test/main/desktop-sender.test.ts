import { describe, expect, it } from 'vitest'
import { requireTrustedSender } from '../../src/main/desktop-sender'

function windowAt(url: string) {
  const window = { webContents: { mainFrame: { url } } }
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
  return { window, event }
}

describe('Desktop IPC identity', () => {
  it.each(['http://localhost:5173/', 'file:///application/renderer/index.html'])(
    'accepts only the expected document, including same-document fragments: %s',
    (expected) => {
      const { window, event } = windowAt(`${expected}#discussion`)
      expect(() => requireTrustedSender(event, window, expected)).not.toThrow()
    },
  )

  it('rejects another sender, a child frame, a missing frame, and an unavailable window', () => {
    const expected = 'file:///application/renderer/index.html'
    const { window, event } = windowAt(expected)
    expect(() => requireTrustedSender({ ...event, sender: {} }, window, expected)).toThrow(
      'IPC is available only',
    )
    expect(() =>
      requireTrustedSender({ ...event, senderFrame: { url: expected } }, window, expected),
    ).toThrow('IPC is available only')
    expect(() => requireTrustedSender({ ...event, senderFrame: null }, window, expected)).toThrow(
      'IPC is available only',
    )
    expect(() => requireTrustedSender(event, null, expected)).toThrow('IPC is available only')
  })

  it('rejects navigation to another document or a query that changes the expected URL', () => {
    const { window, event } = windowAt('file:///application/renderer/other.html')
    expect(() =>
      requireTrustedSender(event, window, 'file:///application/renderer/index.html'),
    ).toThrow('Untrusted desktop document')
    expect(() =>
      requireTrustedSender(event, window, 'file:///application/renderer/other.html?unexpected'),
    ).toThrow('Untrusted desktop document')
  })
})
