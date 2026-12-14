import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import { readFileSync } from 'node:fs'
import { BRAND } from '../shared/brand'

const templateIcons = [
  new URL('../../resources/branding/trayTemplate.png', import.meta.url),
  new URL('../../resources/branding/trayTemplate@2x.png', import.meta.url),
]
const colorIcons = [
  new URL('../../resources/branding/tray.png', import.meta.url),
  new URL('../../resources/branding/tray@2x.png', import.meta.url),
]

export function createDesktopTray(
  actions: { show(): void; hide(): void; quit(): void },
  platform: NodeJS.Platform = process.platform,
): Tray {
  const image = nativeImage.createEmpty()
  const icons = platform === 'darwin' ? templateIcons : colorIcons
  icons.forEach((icon, index) =>
    image.addRepresentation({ scaleFactor: index + 1, buffer: readFileSync(icon) }),
  )
  if (image.isEmpty()) throw new Error(`${BRAND.displayName} could not load its tray icon.`)
  image.setTemplateImage(platform === 'darwin')
  const tray = new Tray(image)
  tray.setToolTip(BRAND.displayName)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Show ${BRAND.displayName}`, click: actions.show },
      { type: 'separator' },
      { label: `Quit ${BRAND.displayName}`, click: actions.quit },
    ]),
  )
  tray.on('click', actions.show)
  tray.on('double-click', actions.show)

  const minimize: MenuItemConstructorOptions = {
    id: 'cohort-minimize',
    label: platform === 'darwin' ? 'Minimize to Menu Bar' : 'Minimize to Tray',
    accelerator: 'CommandOrControl+Q',
    click: actions.hide,
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(platform === 'darwin'
        ? [
            {
              label: BRAND.displayName,
              submenu: [
                { role: 'about', label: `About ${BRAND.displayName}` },
                { type: 'separator' },
                { role: 'services' },
                { type: 'separator' },
                { role: 'hide', label: `Hide ${BRAND.displayName}` },
                { role: 'hideOthers' },
                { role: 'unhide' },
                { type: 'separator' },
                minimize,
              ],
            } satisfies MenuItemConstructorOptions,
          ]
        : []),
      {
        label: 'File',
        submenu:
          platform === 'darwin'
            ? [{ role: 'close' }]
            : [{ role: 'close' }, { type: 'separator' }, minimize],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  )
  return tray
}
