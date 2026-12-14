import type { AppInfo } from '../../src/shared/app-updates'
import { PRODUCT_LINKS } from '../../src/shared/brand'

export const updateAppInfo: AppInfo = {
  repositoryUrl: PRODUCT_LINKS.repositoryUrl,
  releasesUrl: PRODUCT_LINKS.releasesUrl,
  issuesUrl: PRODUCT_LINKS.issuesUrl,
  licenseUrl: PRODUCT_LINKS.licenseUrl,
  license: PRODUCT_LINKS.license,
  name: 'cohort',
  version: '0.1.0',
  packaged: false,
  platform: 'win32',
  arch: 'x64',
  electron: '42.0.0',
  chromium: '148.0.0.0',
  node: '24.0.0',
  osRelease: '10.0.26100',
}
