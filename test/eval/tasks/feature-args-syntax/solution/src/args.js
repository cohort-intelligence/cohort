/**
 * Parses `--name value`, `--name=value`, bare `--flag` and `--no-flag` options.
 * Every other argument, and everything after a bare `--`, is positional.
 */
export function parseArgs(argv) {
  const options = {}
  const positional = []
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (argument === '--') {
      positional.push(...argv.slice(index + 1))
      break
    }
    if (!argument.startsWith('--')) {
      positional.push(argument)
      continue
    }
    const body = argument.slice(2)
    const equals = body.indexOf('=')
    if (equals !== -1) {
      options[body.slice(0, equals)] = body.slice(equals + 1)
      continue
    }
    if (body.startsWith('no-')) {
      options[body.slice(3)] = false
      continue
    }
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      options[body] = next
      index++
    } else {
      options[body] = true
    }
  }
  return { options, positional }
}
