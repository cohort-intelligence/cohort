interface DesktopWindow {
  webContents: { mainFrame: { url: string } }
}

interface InvokeIdentity {
  sender: object
  senderFrame: { url: string } | null
}

export function isRendererDocument(actual: string, expected: string): boolean {
  const actualURL = URL.parse(actual)
  const expectedURL = URL.parse(expected)
  if (!actualURL || !expectedURL) return false
  actualURL.hash = ''
  expectedURL.hash = ''
  return actualURL.href === expectedURL.href
}

export function requireTrustedSender(
  event: InvokeIdentity,
  window: DesktopWindow | null,
  expectedDocument: string,
): void {
  if (
    !window ||
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame
  ) {
    throw new Error('IPC is available only to the Cohort desktop window.')
  }
  if (!isRendererDocument(event.senderFrame.url, expectedDocument)) {
    throw new Error('Untrusted desktop document.')
  }
}
