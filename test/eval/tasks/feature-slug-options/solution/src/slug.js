/**
 * Turns a title into a URL slug: lower-case words joined by `separator`.
 * `maxLength` drops whole words from the end; a first word that is too long is cut.
 */
export function slugify(title, { separator = '-', maxLength = Infinity } = {}) {
  const words = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  if (!words.length) return ''
  let slug = words[0].slice(0, maxLength)
  for (const word of words.slice(1)) {
    const next = `${slug}${separator}${word}`
    if (next.length > maxLength) break
    slug = next
  }
  return slug
}
