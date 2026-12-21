import { MODEL_PROVIDER, type NativeModelProviderKind } from '../../shared/model-provider'
import codexLogo from './account-logos/codex.png'
import claudeCodeLogo from './account-logos/claude-code.png'
import cursorLogo from './account-logos/cursor.svg'
import geminiLogo from './account-logos/gemini.png'
import copilotLogo from './account-logos/github-copilot.svg'
import zhipuLogo from './vendor-logos/zhipu.svg'
import deepseekLogo from './vendor-logos/deepseek.svg'
import minimaxLogo from './vendor-logos/minimax.svg'
import bailianLogo from './vendor-logos/bailian.svg'
import ollamaLogo from './vendor-logos/ollama.svg'

const logos: Record<NativeModelProviderKind, string> = {
  [MODEL_PROVIDER.codex]: codexLogo,
  [MODEL_PROVIDER.claudeCode]: claudeCodeLogo,
  [MODEL_PROVIDER.gemini]: geminiLogo,
  [MODEL_PROVIDER.cursor]: cursorLogo,
  [MODEL_PROVIDER.copilot]: copilotLogo,
}

const vendorImageLogos = {
  zhipu: zhipuLogo,
  deepseek: deepseekLogo,
  minimax: minimaxLogo,
  bailian: bailianLogo,
} as const

export type VendorLogoId =
  | NativeModelProviderKind
  | keyof typeof vendorImageLogos
  | 'kimi'
  | 'ollama'

function isNativeLogo(logo: VendorLogoId): logo is NativeModelProviderKind {
  return Object.hasOwn(logos, logo)
}

export function ProviderLogo({
  provider,
  size = 24,
}: {
  provider: NativeModelProviderKind
  size?: number
}) {
  const logo = logos[provider]
  const isCodex = provider === MODEL_PROVIDER.codex
  return isCodex || provider === MODEL_PROVIDER.copilot || provider === MODEL_PROVIDER.cursor ? (
    <span
      className="provider-logo provider-logo-mask"
      aria-hidden="true"
      style={{
        inlineSize: size,
        blockSize: size,
        maskImage: `url("${logo}")`,
        maskMode: isCodex ? 'luminance' : undefined,
      }}
    />
  ) : (
    <img className="provider-logo" src={logo} width={size} height={size} alt="" />
  )
}

export function VendorLogo({ logo, size = 16 }: { logo: VendorLogoId; size?: number }) {
  if (isNativeLogo(logo)) return <ProviderLogo provider={logo} size={size} />
  if (logo === 'ollama')
    return (
      <span
        className="provider-logo provider-logo-mask"
        aria-hidden="true"
        style={{
          inlineSize: size,
          blockSize: size,
          maskImage: `url("${ollamaLogo}")`,
        }}
      />
    )
  // Kimi's mark mixes a brand-blue dot with a theme-adaptive K glyph, so inline
  // SVG lets currentColor follow light, dark and forced-colors themes cleanly.
  if (logo === 'kimi')
    return (
      <svg
        className="provider-logo"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z"
          fill="#1783FF"
        />
        <path
          d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z"
          fill="currentColor"
        />
      </svg>
    )
  return (
    <img className="provider-logo" src={vendorImageLogos[logo]} width={size} height={size} alt="" />
  )
}
