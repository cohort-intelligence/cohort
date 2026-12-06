export interface CredentialCipher {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
  getSelectedStorageBackend?(): string
}

export async function credentialCipher(
  supplied: CredentialCipher | undefined,
  label: string,
): Promise<CredentialCipher> {
  try {
    const cipher = supplied ?? (await import('electron')).safeStorage
    if (!cipher?.isEncryptionAvailable() || cipher.getSelectedStorageBackend?.() === 'basic_text')
      throw new Error('Secure storage is unavailable.')
    return cipher
  } catch {
    throw new Error(
      `Secure ${label} credential encryption is unavailable. No plaintext fallback is allowed.`,
    )
  }
}
