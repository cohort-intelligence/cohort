export function workspaceError(
  error: string | null,
  storageError: string | null,
  scanError: string | null | undefined,
  connectionError: string | null | undefined,
) {
  return {
    message: error ?? storageError ?? scanError ?? connectionError,
    connection: !error && !storageError && !scanError && Boolean(connectionError),
  }
}
