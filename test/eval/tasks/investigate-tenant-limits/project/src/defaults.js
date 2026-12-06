/** Documented defaults for a new tenant. */
export const DEFAULTS = {
  plan: 'standard',
  limits: { seats: 5, projects: 10, storageGb: 20 },
  features: { sso: false, audit: false, regions: ['eu'] },
}
