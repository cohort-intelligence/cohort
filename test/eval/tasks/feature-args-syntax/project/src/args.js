/**
 * Parses `--name value` options and bare `--flag` switches.
 * Every other argument is positional.
 */
export function parseArgs(argv) {
  const options = {}
  const positional = []
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (!argument.startsWith('--')) {
      positional.push(argument)
      continue
    }
    const name = argument.slice(2)
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      options[name] = next
      index++
    } else {
      options[name] = true
    }
  }
  return { options, positional }
}
