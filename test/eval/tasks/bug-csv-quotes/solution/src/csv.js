/** Parses one CSV line into fields. A field may be wrapped in double quotes. */
export function parseLine(line) {
  const fields = []
  let index = 0
  for (;;) {
    while (line[index] === ' ') index++
    let value = ''
    if (line[index] === '"') {
      index++
      while (index < line.length) {
        if (line[index] === '"') {
          if (line[index + 1] !== '"') break
          value += '"'
          index += 2
        } else value += line[index++]
      }
      index++
      while (index < line.length && line[index] !== ',') index++
    } else {
      const end = line.indexOf(',', index)
      value = line.slice(index, end === -1 ? line.length : end).trim()
      index = end === -1 ? line.length : end
    }
    fields.push(value)
    if (index >= line.length) return fields
    index++
  }
}

/** Parses CSV text with a header line into one object per row. */
export function parse(text) {
  const [header, ...rows] = text.split(/\r?\n/).filter((line) => line.length > 0)
  const names = parseLine(header)
  return rows.map((row) =>
    Object.fromEntries(parseLine(row).map((value, index) => [names[index], value])),
  )
}
