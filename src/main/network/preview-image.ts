import { lookup } from 'node:dns'
import { get } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { Readable } from 'node:stream'
import { ATTACHMENT_LIMITS } from '../../shared/attachments'
import { readResponseBody } from './response-body'

const localIPv4 = new BlockList()
for (const [prefix, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const)
  localIPv4.addSubnet(prefix, bits)
const publicIPv6 = new BlockList()
publicIPv6.addSubnet('2000::', 3, 'ipv6')

function isPublicAddress(address: string): boolean {
  return isIP(address) === 6 ? publicIPv6.check(address, 'ipv6') : !localIPv4.check(address)
}

export async function fetchPreviewImage(url: string, signal: AbortSignal): Promise<Buffer> {
  const target = new URL(url)
  const address = target.hostname.replace(/^\[|\]$/g, '')
  const privateAddress = (): Error => new Error('Remote image previews require a public address.')
  if (isIP(address) && !isPublicAddress(address)) throw privateAddress()

  // Validate the address used by the HTTPS connection, not a separate DNS lookup.
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(
      target,
      {
        agent: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        headers: { accept: 'image/png, image/jpeg, image/webp' },
        lookup: (hostname, options, callback) =>
          lookup(hostname, { family: options.family }, (error, ip, family) => {
            const failure = error ?? (isPublicAddress(ip) ? null : privateAddress())
            if (options.all) callback(failure, [{ address: ip, family }])
            else callback(failure, ip, family)
          }),
      },
      resolve,
    ).once('error', reject)
  })
  if (response.statusCode !== 200) {
    response.destroy()
    throw new Error(`Image could not be loaded directly (HTTP ${response.statusCode}).`)
  }
  return readResponseBody({ body: Readable.toWeb(response) }, ATTACHMENT_LIMITS.imageBytes, {
    empty: 'The image response was empty.',
    tooLarge: 'Image previews are limited to 20 MiB.',
  })
}
