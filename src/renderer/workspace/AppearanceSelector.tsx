import { Monitor, Moon, Sun } from 'lucide-react'
import { APPEARANCE, type AppearancePreference, type ColorScheme } from './appearance'

interface Props {
  preference: AppearancePreference
  colorScheme: ColorScheme
  changePreference(value: string): Promise<void>
  disabled?: boolean
  describedBy?: string
}

export function AppearanceSelector({
  preference,
  colorScheme,
  changePreference,
  disabled,
  describedBy,
}: Props) {
  const Icon =
    preference === APPEARANCE.system ? Monitor : colorScheme === APPEARANCE.dark ? Moon : Sun
  return (
    <label
      className="appearance-selector"
      title={
        preference === APPEARANCE.system
          ? `Following system appearance (${colorScheme})`
          : `${colorScheme === APPEARANCE.dark ? 'Dark' : 'Light'} appearance`
      }
    >
      <Icon size={15} aria-hidden="true" />
      <select
        aria-label="Appearance"
        aria-describedby={describedBy}
        value={preference}
        disabled={disabled}
        onChange={(event) => void changePreference(event.target.value)}
      >
        <option value={APPEARANCE.system}>System</option>
        <option value={APPEARANCE.light}>Light</option>
        <option value={APPEARANCE.dark}>Dark</option>
      </select>
    </label>
  )
}
