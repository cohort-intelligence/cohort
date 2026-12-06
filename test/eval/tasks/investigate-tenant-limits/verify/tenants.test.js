import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadConfig } from '../src/config.js'
import { DEFAULTS } from '../src/defaults.js'
import { createTenant } from '../src/tenants.js'

const documented = {
  plan: 'standard',
  limits: { seats: 5, projects: 10, storageGb: 20 },
  features: { sso: false, audit: false, regions: ['eu'] },
}

test('a custom tenant does not change later default tenants or the defaults', () => {
  const overrides = {
    plan: 'enterprise',
    limits: { seats: 500 },
    features: { sso: true, regions: ['eu', 'us'] },
  }
  const custom = createTenant('big', overrides)
  assert.equal(custom.describe(), 'big: enterprise, 500 seats, 10 projects, regions eu+us')
  assert.deepEqual(custom.config, {
    plan: 'enterprise',
    limits: { seats: 500, projects: 10, storageGb: 20 },
    features: { sso: true, audit: false, regions: ['eu', 'us'] },
  })

  const plain = createTenant('small')
  assert.equal(plain.describe(), 'small: standard, 5 seats, 10 projects, regions eu')
  assert.deepEqual(plain.config, documented)
  assert.deepEqual(DEFAULTS, documented)
  assert.deepEqual(overrides, {
    plan: 'enterprise',
    limits: { seats: 500 },
    features: { sso: true, regions: ['eu', 'us'] },
  })
})

test('tenant settings are independent of the defaults and of each other', () => {
  const first = loadConfig()
  const second = loadConfig({ limits: { projects: 3 } })
  first.limits.seats = 99
  first.features.regions.push('ap')
  second.features.audit = true
  assert.deepEqual(DEFAULTS, documented)
  assert.deepEqual(loadConfig(), documented)
  assert.deepEqual(second.limits, { seats: 5, projects: 3, storageGb: 20 })
})

test('overrides still merge key by key and replace arrays', () => {
  assert.deepEqual(loadConfig({ features: { regions: [] }, extra: { nested: { on: true } } }), {
    ...documented,
    features: { sso: false, audit: false, regions: [] },
    extra: { nested: { on: true } },
  })
})
