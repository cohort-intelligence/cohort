import { inflateSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDesktopTray } from '../../src/main/desktop-tray'
import { BRAND } from '../../src/shared/brand'

interface MenuEntry {
  id?: string
  label?: string
  role?: string
  type?: string
  accelerator?: string
  click?(): void
  submenu?: MenuEntry[]
}

const mocks = vi.hoisted(() => ({
  image: {
    addRepresentation: vi.fn<(options: { scaleFactor: number; buffer: Buffer }) => void>(),
    isEmpty: vi.fn(() => false),
    setTemplateImage: vi.fn(),
  },
  tray: {
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    on: vi.fn<(event: string, listener: () => void) => void>(),
  },
  menu: vi.fn((items: MenuEntry[]) => ({ items })),
  setMenu: vi.fn(),
}))

vi.mock('electron', () => ({
  nativeImage: { createEmpty: () => mocks.image },
  Tray: vi.fn(function () {
    return mocks.tray
  }),
  Menu: { buildFromTemplate: mocks.menu, setApplicationMenu: mocks.setMenu },
}))

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function validateIcon(buffer: Buffer, size: number): void {
  expect(buffer.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect(buffer.readUInt32BE(16)).toBe(size)
  expect(buffer.readUInt32BE(20)).toBe(size)
  const compressed: Buffer[] = []
  for (let offset = 8; offset < buffer.length; ) {
    const length = buffer.readUInt32BE(offset)
    const typeAndData = buffer.subarray(offset + 4, offset + 8 + length)
    expect(crc32(typeAndData)).toBe(buffer.readUInt32BE(offset + 8 + length))
    if (typeAndData.toString('ascii', 0, 4) === 'IDAT') compressed.push(typeAndData.subarray(4))
    offset += length + 12
  }
  expect(inflateSync(Buffer.concat(compressed))).toHaveLength(size * (1 + size * 4))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.image.isEmpty.mockReturnValue(false)
})

describe('desktop tray', () => {
  it('updates the visible brand without changing the existing data directory', () => {
    expect(BRAND.displayName).toBe('cohort')
    expect(BRAND.appId).toBe('dev.cohort.workspace')
    expect(BRAND.dataDirectoryName).toBe('Cohort')
  })

  it.each(['darwin', 'win32'] as const)(
    'provides valid density-aware icons, restore actions and explicit quit on %s',
    (platform) => {
      const actions = { show: vi.fn(), hide: vi.fn(), quit: vi.fn() }
      createDesktopTray(actions, platform)
      expect(mocks.image.setTemplateImage).toHaveBeenCalledWith(platform === 'darwin')
      for (const [{ scaleFactor, buffer }] of mocks.image.addRepresentation.mock.calls) {
        validateIcon(buffer, scaleFactor * 16)
      }
      expect(mocks.image.addRepresentation.mock.calls.map(([image]) => image.scaleFactor)).toEqual([
        1, 2,
      ])
      expect(mocks.tray.setToolTip).toHaveBeenCalledWith('cohort')
      const trayMenu = mocks.menu.mock.calls[0]![0]
      expect(trayMenu.map((item) => item.label).filter(Boolean)).toEqual([
        'Show cohort',
        'Quit cohort',
      ])
      trayMenu[0]!.click!()
      trayMenu[2]!.click!()
      expect(actions.show).toHaveBeenCalledOnce()
      expect(actions.quit).toHaveBeenCalledOnce()
      for (const [, click] of mocks.tray.on.mock.calls) click()
      expect(actions.show).toHaveBeenCalledTimes(3)
      expect(mocks.tray.setContextMenu).toHaveBeenCalledWith({ items: trayMenu })
    },
  )

  it.each(['darwin', 'win32'] as const)(
    'maps the native quit shortcut to hiding without removing editing menus on %s',
    (platform) => {
      const actions = { show: vi.fn(), hide: vi.fn(), quit: vi.fn() }
      createDesktopTray(actions, platform)
      const menu = mocks.menu.mock.calls[1]![0]
      const entries = menu.flatMap((item) => item.submenu ?? [item])
      if (platform === 'darwin') {
        expect(entries.find((item) => item.role === 'about')?.label).toBe('About cohort')
        expect(entries.find((item) => item.role === 'hide')?.label).toBe('Hide cohort')
      }
      const minimize = entries.find((item) => item.id === 'cohort-minimize')!
      expect(minimize.accelerator).toBe('CommandOrControl+Q')
      minimize.click!()
      expect(actions.hide).toHaveBeenCalledOnce()
      expect(actions.quit).not.toHaveBeenCalled()
      expect(entries.some((item) => item.role === 'quit')).toBe(false)
      expect(entries.some((item) => item.role === 'close')).toBe(true)
      expect(menu.some((item) => item.role === 'editMenu')).toBe(true)
      expect(mocks.setMenu).toHaveBeenCalledWith({ items: menu })
    },
  )

  it('reports an invalid icon instead of hiding the only window without a working tray', () => {
    mocks.image.isEmpty.mockReturnValue(true)
    expect(() => createDesktopTray({ show: vi.fn(), hide: vi.fn(), quit: vi.fn() })).toThrow(
      'cohort could not load its tray icon.',
    )
    expect(mocks.tray.setContextMenu).not.toHaveBeenCalled()
  })
})
