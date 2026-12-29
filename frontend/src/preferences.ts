/** What this browser remembers about how the app looks. */
export interface Preferences {
  /** Percent of the normal size. */
  textSize: number
  /** Width of the papers and chats, in pixels. */
  left: number
  /** Part of the rest that the paper gets, from 0 to 1. */
  right: number
}

export const TEXT_SIZES = [
  { size: 90, label: 'Small' },
  { size: 100, label: 'Normal' },
  { size: 112.5, label: 'Large' },
  { size: 125, label: 'Very large' },
]
export const DEFAULTS: Preferences = { textSize: 100, left: 280, right: 0.5 }
export const LEFT = { min: 200, max: 480 }
export const RIGHT = { min: 0.25, max: 0.75 }

const within = (value: unknown, { min, max }: { min: number; max: number }, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback

/** Anything that is missing or out of range becomes a size that works. */
export const checkPreferences = (stored: Partial<Record<keyof Preferences, unknown>> | null): Preferences => ({
  textSize: TEXT_SIZES.find(({ size }) => size === stored?.textSize)?.size ?? DEFAULTS.textSize,
  left: within(stored?.left, LEFT, DEFAULTS.left),
  right: within(stored?.right, RIGHT, DEFAULTS.right),
})

const PLACE = 'preferences'

// A browser can refuse storage. The app then starts with the normal sizes.
export function loadPreferences(): Preferences {
  try {
    return checkPreferences(JSON.parse(localStorage.getItem(PLACE) ?? 'null'))
  } catch {
    return DEFAULTS
  }
}

export function savePreferences(preferences: Preferences) {
  try {
    localStorage.setItem(PLACE, JSON.stringify(preferences))
  } catch {}
}

/** All sizes of text are in rem, so the root decides. */
export const showTextSize = (textSize: number) => {
  document.documentElement.style.fontSize = `${textSize}%`
}
