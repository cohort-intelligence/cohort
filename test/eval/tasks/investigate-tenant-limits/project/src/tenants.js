import { loadConfig } from './config.js'

/** Creates a tenant record with its effective settings. */
export function createTenant(name, overrides) {
  const config = loadConfig(overrides)
  return {
    name,
    config,
    canAddSeat: (used) => used < config.limits.seats,
    describe: () =>
      `${name}: ${config.plan}, ${config.limits.seats} seats, ` +
      `${config.limits.projects} projects, regions ${config.features.regions.join('+')}`,
  }
}
