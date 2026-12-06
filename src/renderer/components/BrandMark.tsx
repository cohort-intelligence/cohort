import { BRAND } from '../../shared/brand'

export function BrandMark({ symbol = false }: { symbol?: boolean }) {
  return (
    <span
      role="img"
      aria-label={BRAND.displayName}
      className={`brand-image ${symbol ? 'brand-symbol' : 'brand-wordmark'}`}
    />
  )
}
