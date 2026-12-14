export const BRAND = {
  displayName: 'cohort',
  appId: 'dev.cohort.workspace',
  dataDirectoryName: 'Cohort',
} as const

export const GITHUB_REPOSITORY = { owner: 'cohort-intelligence', repo: 'cohort' } as const
const repositoryUrl = `https://github.com/${GITHUB_REPOSITORY.owner}/${GITHUB_REPOSITORY.repo}`

export const PRODUCT_LINKS = {
  repositoryUrl,
  releasesUrl: `${repositoryUrl}/releases`,
  issuesUrl: `${repositoryUrl}/issues`,
  licenseUrl: `${repositoryUrl}/blob/main/LICENSE`,
  license: 'Apache-2.0',
  tagline: 'A desktop coding workspace for agent teams',
} as const

export const SETTINGS_FILENAME = 'settings.yaml'
