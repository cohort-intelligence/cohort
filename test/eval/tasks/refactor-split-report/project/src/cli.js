import { formatCurrency, renderReport, summarize } from './report.js'

/** Prints the report, or only the grand total with `--total`. */
export function run(orders, argv = []) {
  if (argv.includes('--total')) return formatCurrency(summarize(orders).total)
  return renderReport(orders)
}
