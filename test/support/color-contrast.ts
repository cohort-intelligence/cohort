export function colorChannels(value: string): number[] {
  const channels = value.match(/[\d.]+/g)?.map(Number)
  if (!channels || channels.length < 3) throw new Error(`Not an RGB color: ${value}`)
  return channels
}

function luminance(channels: readonly number[]): number {
  return channels
    .slice(0, 3)
    .map((channel) => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    .reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index]!, 0)
}

export function contrastRatio(text: readonly number[], background: readonly number[]): number {
  const foreground = luminance(text)
  const backdrop = luminance(background)
  return (Math.max(foreground, backdrop) + 0.05) / (Math.min(foreground, backdrop) + 0.05)
}
