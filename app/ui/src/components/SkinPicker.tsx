import { useSyncExternalStore } from 'react'
import { Palette } from 'lucide-react'
import { toast } from 'sonner'
import { getSkin, setSkin, subscribeSkin } from '../lib/skin'
import { SKINS, type Skin } from '../skins'
import { Menu, MenuItem } from './Menu'
import { useContextMenu } from './useContextMenu'

const SOLARIZED: Omit<Skin, 'load' | 'id'> & { id: null } = {
  id: null,
  name: 'Solarized',
  light: ['#fdf6e3', '#f4eddb', '#3a5660', '#1f74b5'],
  dark: ['#002b36', '#00212b', '#adbbba', '#1f74b5'],
}

function Sample({ colors: [page, chrome, text, accent] }: { colors: Skin['light'] }) {
  return (
    <span className="flex overflow-hidden" style={{ width: 26, height: 18, background: page }}>
      <span style={{ width: 8, background: chrome }} />
      <span className="flex flex-col justify-center" style={{ gap: 3, paddingLeft: 4 }}>
        <span style={{ width: 11, height: 2, background: text }} />
        <span style={{ width: 7, height: 3, background: accent }} />
      </span>
    </span>
  )
}

export function SkinPicker({ size = 15, className = 'w-7 h-7' }: { size?: number; className?: string }) {
  const current = useSyncExternalStore(subscribeSkin, getSkin)
  const menu = useContextMenu()
  const pick = (id: string | null) => setSkin(id).catch(e => {
    console.error('[skin]', e)
    toast.error('The theme did not load')
  })

  return (
    <>
      <button
        type="button"
        className={`chrome-icon-btn flex items-center justify-center cursor-pointer rounded shrink-0 ${className}`}
        onClick={menu.position ? menu.close : menu.openFromTrigger}
        title="Theme colors"
        aria-label="Theme colors"
        aria-haspopup="menu"
        aria-expanded={menu.position !== null}
      >
        <Palette size={size} />
      </button>
      {menu.position && (
        <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
          {[SOLARIZED, ...SKINS].map(skin => (
            <MenuItem
              key={skin.name}
              radio
              checked={skin.id === current}
              onClick={() => void pick(skin.id)}
              label={
                <span className="flex items-center gap-2 py-1 pr-1 whitespace-nowrap">
                  <span className="flex shrink-0 overflow-hidden rounded border border-[var(--sol-border)]" aria-hidden="true">
                    <Sample colors={skin.light} /><Sample colors={skin.dark} />
                  </span>
                  {skin.name}
                </span>
              }
            />
          ))}
        </Menu>
      )}
    </>
  )
}
