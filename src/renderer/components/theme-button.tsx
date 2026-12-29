import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Palette } from 'lucide-react'
import { api, unwrap } from '../lib/api'
import { QK } from '../lib/queries'
import { THEMES } from '@shared/constants.js'
import type { ThemeName } from '@shared/types.js'
import { Menu, MenuItem } from './ui'

/**
 * The theme picker, in the titlebar so it is reachable from the main page.
 *
 * Uses the shared accessible Menu component for outside-click dismissal,
 * arrow-key navigation, Escape focus return, and mutual exclusion.
 */
export function ThemeButton() {
  const [open, setOpen] = useState(false)
  const client = useQueryClient()
  const { data: current } = useQuery({
    queryKey: QK.setting('theme'),
    queryFn: () => unwrap(api.getTheme()),
    staleTime: Infinity,
  })

  const select = (value: ThemeName) => {
    void api.setTheme(value).then(() => client.invalidateQueries({ queryKey: QK.setting('theme') }))
  }

  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      label="Theme"
      align="end"
      trigger={
        <button
          type="button"
          aria-label="Theme"
          title="Theme"
          className="flex h-7 w-7 items-center justify-center rounded text-ink-muted transition-colors hover:bg-raised hover:text-ink"
        >
          <Palette className="h-4 w-4" strokeWidth={1.5} />
        </button>
      }
    >
      {THEMES.map((t) => {
        const active = (current ?? 'graphite') === t.value
        return (
          <MenuItem key={t.value} selected={active} onSelect={() => select(t.value)}>
            <span className="flex-1">{t.label}</span>
            {active ? <Check className="h-3.5 w-3.5 text-accent-text" strokeWidth={2} aria-hidden="true" /> : null}
          </MenuItem>
        )
      })}
    </Menu>
  )
}
