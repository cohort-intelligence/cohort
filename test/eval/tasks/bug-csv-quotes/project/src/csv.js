/** Parses one CSV line into fields. A field may be wrapped in double quotes. */
export function parseLine(line) {
  return line.split(',').map((field) => {
    const trimmed = field.trim()
    return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed
  })
}

/** Parses CSV text with a header line into one object per row. */
export function parse(text) {
  const [header, ...rows] = text.split(/\r?\n/).filter((line) => line.length > 0)
  const names = parseLine(header)
  return rows.map((row) =>
    Object.fromEntries(parseLine(row).map((value, index) => [names[index], value])),
  )
}
