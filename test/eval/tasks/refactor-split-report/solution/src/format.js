/** Formats an integer number of cents, for example 123456 as "$1,234.56". */
export function formatCurrency(cents) {
  const sign = cents < 0 ? '-' : ''
  const absolute = Math.abs(cents)
  const whole = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}$${whole}.${String(absolute % 100).padStart(2, '0')}`
}

/** Pads the cells of each row so that columns line up; the last column is right-aligned. */
export function padColumns(rows) {
  const widths = []
  for (const row of rows)
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length)
    })
  return rows.map((row) =>
    row
      .map((cell, index) =>
        index === row.length - 1 ? cell.padStart(widths[index]) : cell.padEnd(widths[index]),
      )
      .join('  '),
  )
}
