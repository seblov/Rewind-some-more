import { scope } from './logger.js'
import { getSetting, setSetting } from './store.js'
import { titleWithHotkey } from '@shared/constants.js'
import type { HotkeyAction, HotkeyPressMode } from '@shared/types.js'

const log = scope('Hotkey')

export type { HotkeyAction, HotkeyPressMode }

interface HotkeySpec {
  setting:
    | 'saveReplayHotkey'
    | 'quickClipHotkey'
    | 'screenshotHotkey'
    | 'toggleRecordHotkey'
    | 'bookmarkHotkey'
    | 'pttHotkey'
  label: string
  defaultMode: HotkeyPressMode
}

export const HOTKEYS: Record<HotkeyAction, HotkeySpec> = {
  'save-replay': { setting: 'saveReplayHotkey', label: 'Save Replay', defaultMode: 'tap' },
  'save-quick-clip': { setting: 'quickClipHotkey', label: 'Save Quick Clip', defaultMode: 'tap' },
  screenshot: { setting: 'screenshotHotkey', label: 'Screenshot', defaultMode: 'tap' },
  'toggle-record': { setting: 'toggleRecordHotkey', label: 'Start / Stop Recording', defaultMode: 'tap' },
  bookmark: { setting: 'bookmarkHotkey', label: 'Add Bookmark', defaultMode: 'tap' },
  ptt: { setting: 'pttHotkey', label: 'Push-to-Talk (Mic)', defaultMode: 'hold' },
}

export const ACTIONS: HotkeyAction[] = Object.keys(HOTKEYS) as HotkeyAction[]

const MODIFIERS: Record<string, string[]> = {
  ctrl: ['CommandOrControl', 'Control', 'Ctrl'],
  alt: ['Alt', 'Option', 'AltGr'],
  shift: ['Shift'],
  meta: ['Command', 'Cmd', 'Super', 'Meta'],
}

/** Mouse tokens supported by uiohook-napi mousedown/wheel events. */
const MOUSE_BUTTON_NAMES: Record<number, string> = {
  3: 'MouseMiddle',
  4: 'Mouse4',
  5: 'Mouse5',
}

const MOUSE_NAME_TO_CODE: Record<string, { kind: 'mouse'; button: number } | { kind: 'wheel'; dir: 'up' | 'down' }> = {
  MouseMiddle: { kind: 'mouse', button: 3 },
  Mouse4: { kind: 'mouse', button: 4 },
  Mouse5: { kind: 'mouse', button: 5 },
  WheelUp: { kind: 'wheel', dir: 'up' },
  WheelDown: { kind: 'wheel', dir: 'down' },
}

/** Win32 XInput button bitmasks (XINPUT_GAMEPAD_*). */
const GAMEPAD_MASK: Record<string, number> = {
  GamepadDPadUp: 0x0001,
  GamepadDPadDown: 0x0002,
  GamepadDPadLeft: 0x0004,
  GamepadDPadRight: 0x0008,
  GamepadStart: 0x0010,
  GamepadBack: 0x0020,
  GamepadLS: 0x0040,
  GamepadRS: 0x0080,
  GamepadLB: 0x0100,
  GamepadRB: 0x0200,
  GamepadA: 0x1000,
  GamepadB: 0x2000,
  GamepadX: 0x4000,
  GamepadY: 0x8000,
}

const CHAR_TO_KEY: Record<string, number> = (() => {
  const K = require('uiohook-napi').UiohookKey as Record<string, number>
  return {
    ';': K.Semicolon, ':': K.Semicolon,
    '=': K.Equal, '+': K.Equal,
    ',': K.Comma, '<': K.Comma,
    '-': K.Minus, _: K.Minus,
    '.': K.Period, '>': K.Period,
    '/': K.Slash, '?': K.Slash,
    '`': K.Backquote, '~': K.Backquote,
    '[': K.BracketLeft, '{': K.BracketLeft,
    '\\': K.Backslash, '|': K.Backslash,
    ']': K.BracketRight, '}': K.BracketRight,
    "'": K.Quote, '"': K.Quote,
    '!': K[1], '@': K[2], '#': K[3], $: K[4],
    '%': K[5], '^': K[6], '&': K[7], '*': K[8],
    '(': K[9], ')': K[0],
  }
})()

export interface ParsedHotkey {
  device: 'keyboard' | 'mouse' | 'wheel' | 'gamepad'
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  keycode: number
  mouseButton?: number
  wheelDir?: 'up' | 'down'
  gamepadMask?: number
}

/** Parses `Alt+1`, `Mouse4`, `Ctrl+WheelUp`, `GamepadLB`, etc. Returns null if unsupported. */
export function parseHotkey(spec: string): ParsedHotkey | null {
  const parsed: ParsedHotkey = { device: 'keyboard', ctrl: false, alt: false, shift: false, meta: false, keycode: -1 }
  let keyPart: string | null = null

  for (const raw of spec.split('+').map((s) => s.trim()).filter(Boolean)) {
    const modifier = Object.keys(MODIFIERS).find((m) => MODIFIERS[m].includes(raw))
    if (modifier) {
      parsed[modifier as 'ctrl' | 'alt' | 'shift' | 'meta'] = true
    } else {
      keyPart = raw
    }
  }

  if (keyPart === null) return null

  if (keyPart in MOUSE_NAME_TO_CODE) {
    const m = MOUSE_NAME_TO_CODE[keyPart]
    if (m.kind === 'mouse') {
      parsed.device = 'mouse'
      parsed.mouseButton = m.button
      return parsed
    }
    parsed.device = 'wheel'
    parsed.wheelDir = m.dir
    return parsed
  }

  if (keyPart in GAMEPAD_MASK) {
    parsed.device = 'gamepad'
    parsed.gamepadMask = GAMEPAD_MASK[keyPart]
    return parsed
  }

  const uio = require('uiohook-napi').UiohookKey as Record<string, number>
  let keycode: number | undefined = typeof uio[keyPart] === 'number' ? uio[keyPart] : undefined

  if (keycode === undefined) {
    const digit = /^Key(\d+)$/.exec(keyPart)
    if (digit) keycode = Number(digit[1])
  }
  if (keycode === undefined) keycode = CHAR_TO_KEY[keyPart]
  if (keycode === undefined) return null

  parsed.keycode = keycode
  return parsed
}

const MODIFIER_KEYS = (() => {
  const K = require('uiohook-napi').UiohookKey as Record<string, number>
  return new Set([K.Ctrl, K.CtrlRight, K.Alt, K.AltRight, K.Shift, K.ShiftRight, K.Meta, K.MetaRight])
})()

const KEY_NAME = (() => {
  const K = require('uiohook-napi').UiohookKey as Record<string, number>
  const map = new Map<number, string>()
  for (const [name, code] of Object.entries(K)) {
    if (MODIFIER_KEYS.has(code)) continue
    map.set(code, name)
  }
  return map
})()

function formatMods(e: { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean }): string[] {
  const parts: string[] = []
  if (e.ctrlKey) parts.push('CommandOrControl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  if (e.metaKey) parts.push('Super')
  return parts
}

export function formatHotkeyEvent(e: {
  keycode: number
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}): string | null {
  if (MODIFIER_KEYS.has(e.keycode) || e.keycode === require('uiohook-napi').UiohookKey.Escape) return null
  const parts = formatMods(e)
  parts.push(KEY_NAME.get(e.keycode) ?? `Key${e.keycode}`)
  return parts.join('+')
}

interface Registration {
  action: HotkeyAction
  accelerator: string
  target: ParsedHotkey
  mode: HotkeyPressMode
  callback: () => void
  onRelease?: () => void
  held: boolean
  longPressTimer: ReturnType<typeof setTimeout> | null
  longPressFired: boolean
}

const registrations = new Map<HotkeyAction, Registration>()
let started = false
let startedOnce = false
let captureHandler: ((hotkey: string) => void) | null = null

// Live modifier tracking so mouse/wheel events can pair with modifiers.
const modState = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }

function getEffectivePressMode(action: HotkeyAction): HotkeyPressMode {
  const stored = getSetting('hotkeyPressModes') ?? {}
  return stored[action] ?? HOTKEYS[action].defaultMode
}

export function getHotkeyPressModes(): Record<HotkeyAction, HotkeyPressMode> {
  return Object.fromEntries(ACTIONS.map((a) => [a, getEffectivePressMode(a)])) as Record<HotkeyAction, HotkeyPressMode>
}

export function setHotkeyPressMode(action: HotkeyAction, mode: HotkeyPressMode): void {
  const current = { ...(getSetting('hotkeyPressModes') ?? {}) }
  current[action] = mode
  setSetting('hotkeyPressModes', current)
  const reg = registrations.get(action)
  if (reg) reg.mode = mode
}

function sameBinding(a: ParsedHotkey, b: ParsedHotkey): boolean {
  if (a.device !== b.device) return false
  if (a.device === 'gamepad') return a.gamepadMask === b.gamepadMask
  if (a.ctrl !== b.ctrl || a.alt !== b.alt || a.shift !== b.shift || a.meta !== b.meta) return false
  if (a.device === 'mouse') return a.mouseButton === b.mouseButton
  if (a.device === 'wheel') return a.wheelDir === b.wheelDir
  return a.keycode === b.keycode
}

/** Finds another action already bound to this combination (with same press mode). */
export function conflictingAction(action: HotkeyAction, accelerator: string): HotkeyAction | null {
  const target = parseHotkey(accelerator)
  if (!target) return null
  const mode = getEffectivePressMode(action)
  for (const [other, reg] of registrations) {
    if (other === action) continue
    // Allow tap + long-press on the same key (like Medal's tap-to-clip / long-press-to-bookmark)!
    if (sameBinding(target, reg.target) && reg.mode === mode) return other
  }
  return null
}

function triggerPressDown(reg: Registration): void {
  if (reg.held) return
  reg.held = true
  reg.longPressFired = false

  if (reg.mode === 'tap' || reg.mode === 'hold') {
    reg.callback()
    return
  }

  // Long-press mode: fire after `longPressMs` if still held.
  const delay = Math.max(200, Math.min(2000, getSetting('longPressMs') || 450))
  reg.longPressTimer = setTimeout(() => {
    reg.longPressTimer = null
    if (!reg.held) return
    reg.longPressFired = true
    reg.callback()
  }, delay)
}

function triggerPressUp(reg: Registration): void {
  if (!reg.held) return
  reg.held = false
  if (reg.longPressTimer) {
    clearTimeout(reg.longPressTimer)
    reg.longPressTimer = null
  }
  if (reg.mode === 'hold' && reg.onRelease) {
    reg.onRelease()
  }
}

function onKeyDown(e: any): void {
  modState.ctrlKey = !!e.ctrlKey
  modState.altKey = !!e.altKey
  modState.shiftKey = !!e.shiftKey
  modState.metaKey = !!e.metaKey

  if (captureHandler) {
    const formatted = formatHotkeyEvent(e)
    if (formatted) captureHandler(formatted)
    return
  }

  const pressed: ParsedHotkey = {
    device: 'keyboard',
    keycode: e.keycode,
    ctrl: !!e.ctrlKey,
    alt: !!e.altKey,
    shift: !!e.shiftKey,
    meta: !!e.metaKey,
  }

  for (const reg of registrations.values()) {
    if (sameBinding(pressed, reg.target)) triggerPressDown(reg)
  }
}

function onKeyUp(e: any): void {
  modState.ctrlKey = !!e.ctrlKey
  modState.altKey = !!e.altKey
  modState.shiftKey = !!e.shiftKey
  modState.metaKey = !!e.metaKey

  for (const reg of registrations.values()) {
    if (reg.target.device === 'keyboard' && e.keycode === reg.target.keycode) {
      triggerPressUp(reg)
    }
  }
}

function onMouseDown(e: any): void {
  const name = MOUSE_BUTTON_NAMES[Number(e.button)]
  if (!name) return
  if (captureHandler) {
    const parts = formatMods(modState)
    parts.push(name)
    captureHandler(parts.join('+'))
    return
  }
  const pressed: ParsedHotkey = {
    device: 'mouse',
    keycode: -1,
    mouseButton: Number(e.button),
    ctrl: modState.ctrlKey,
    alt: modState.altKey,
    shift: modState.shiftKey,
    meta: modState.metaKey,
  }
  for (const reg of registrations.values()) {
    if (sameBinding(pressed, reg.target)) triggerPressDown(reg)
  }
}

function onMouseUp(e: any): void {
  const btn = Number(e.button)
  for (const reg of registrations.values()) {
    if (reg.target.device === 'mouse' && reg.target.mouseButton === btn) {
      triggerPressUp(reg)
    }
  }
}

function onWheel(e: any): void {
  const dir: 'up' | 'down' = Number(e.rotation) < 0 ? 'up' : 'down'
  // Only fire wheel if a modifier is held during capture, or if explicitly bound.
  if (captureHandler) {
    if (!modState.ctrlKey && !modState.altKey && !modState.shiftKey) return
    const parts = formatMods(modState)
    parts.push(dir === 'up' ? 'WheelUp' : 'WheelDown')
    captureHandler(parts.join('+'))
    return
  }
  const pressed: ParsedHotkey = {
    device: 'wheel',
    keycode: -1,
    wheelDir: dir,
    ctrl: modState.ctrlKey,
    alt: modState.altKey,
    shift: modState.shiftKey,
    meta: modState.metaKey,
  }
  for (const reg of registrations.values()) {
    if (sameBinding(pressed, reg.target)) {
      reg.callback()
    }
  }
}

// ---------------------------------------------------------------------------
// Lazy Win32 XInput gamepad polling (0% CPU when no gamepad hotkey is bound)
// ---------------------------------------------------------------------------

let xinputGetState: ((userIndex: number, outBuf: Uint8Array) => number) | null | undefined
let gamepadTimer: ReturnType<typeof setInterval> | null = null
let lastGamepadButtons = 0

function loadXInput() {
  if (xinputGetState !== undefined) return xinputGetState
  if (process.platform !== 'win32') return (xinputGetState = null)
  const koffi = require('koffi')
  for (const dll of ['xinput1_4.dll', 'xinput9_1_0.dll', 'xinput1_3.dll']) {
    try {
      const lib = koffi.load(dll)
      xinputGetState = lib.func('uint32 XInputGetState(uint32 dwUserIndex, _Out_ uint8 *pState)')
      return xinputGetState
    } catch {
      // Try next XInput DLL version.
    }
  }
  return (xinputGetState = null)
}

function syncGamepadPolling(): void {
  const needed =
    captureHandler !== null ||
    [...registrations.values()].some((r) => r.target.device === 'gamepad')

  if (!needed) {
    if (gamepadTimer) {
      clearInterval(gamepadTimer)
      gamepadTimer = null
      lastGamepadButtons = 0
    }
    return
  }
  if (gamepadTimer) return
  const fn = loadXInput()
  if (!fn) return

  const buf = new Uint8Array(16)
  gamepadTimer = setInterval(() => {
    let mask = 0
    for (let i = 0; i < 4; i++) {
      try {
        if (fn(i, buf) === 0) {
          // XINPUT_STATE: DWORD dwPacketNumber (4 bytes), WORD wButtons (bytes 4..5)
          mask |= buf[4] | (buf[5] << 8)
        }
      } catch {
        // Ignore transient driver errors.
      }
    }

    const newlyPressed = mask & ~lastGamepadButtons
    const newlyReleased = lastGamepadButtons & ~mask
    lastGamepadButtons = mask

    if (captureHandler && newlyPressed) {
      for (const [name, bit] of Object.entries(GAMEPAD_MASK)) {
        if (newlyPressed & bit) {
          captureHandler(name)
          return
        }
      }
    }

    for (const reg of registrations.values()) {
      if (reg.target.device !== 'gamepad' || !reg.target.gamepadMask) continue
      if (newlyPressed & reg.target.gamepadMask) triggerPressDown(reg)
      if (newlyReleased & reg.target.gamepadMask) triggerPressUp(reg)
    }
  }, 35)
}

function ensureHookRunning(): void {
  const uio = require('uiohook-napi')

  if (!startedOnce) {
    uio.uIOhook.on('keydown', onKeyDown)
    uio.uIOhook.on('keyup', onKeyUp)
    uio.uIOhook.on('mousedown', onMouseDown)
    uio.uIOhook.on('mouseup', onMouseUp)
    uio.uIOhook.on('wheel', onWheel)
    startedOnce = true
  }

  if (!started) {
    try {
      uio.uIOhook.start()
      started = true
    } catch (e) {
      log.error('Failed to start input hook:', e)
    }
  }
  syncGamepadPolling()
}

export function registerHotkey(
  action: HotkeyAction,
  accelerator: string,
  callback: () => void,
  onRelease?: () => void,
): boolean {
  if (!accelerator) {
    registrations.delete(action)
    syncGamepadPolling()
    return true
  }
  const target = parseHotkey(accelerator)
  if (!target) {
    log.warn(`Unsupported key combination: ${accelerator}`)
    return false
  }
  const prev = registrations.get(action)
  if (prev?.longPressTimer) clearTimeout(prev.longPressTimer)
  registrations.set(action, {
    action,
    accelerator,
    target,
    mode: getEffectivePressMode(action),
    callback,
    onRelease,
    held: false,
    longPressTimer: null,
    longPressFired: false,
  })
  ensureHookRunning()
  log.info(`Registered ${action}: ${accelerator} (${getEffectivePressMode(action)})`)
  return true
}

export function installDefaultHotkeys(
  callbacks: Record<HotkeyAction, () => void>,
  releaseCallbacks?: Partial<Record<HotkeyAction, () => void>>,
): void {
  for (const action of ACTIONS) {
    const accelerator = getSetting(HOTKEYS[action].setting)
    if (!accelerator) continue

    const conflict = conflictingAction(action, accelerator)
    if (conflict) {
      log.warn(
        `Stored ${HOTKEYS[action].label} hotkey (${accelerator}) is already bound to ` +
        `${HOTKEYS[conflict].label}; leaving it unbound`,
      )
      setSetting(HOTKEYS[action].setting, '')
      continue
    }

    registerHotkey(action, accelerator, callbacks[action], releaseCallbacks?.[action])
  }
}

export function getHotkeys(): Record<HotkeyAction, string> {
  return Object.fromEntries(ACTIONS.map((a) => [a, getSetting(HOTKEYS[a].setting)])) as Record<HotkeyAction, string>
}

export function hotkeyTitle(action: HotkeyAction, outcome: string): string {
  return titleWithHotkey(outcome, getSetting(HOTKEYS[action].setting))
}

export function startCapture(handler: (hotkey: string) => void): void {
  captureHandler = handler
  ensureHookRunning()
}

export function stopCapture(): void {
  captureHandler = null
  for (const reg of registrations.values()) {
    reg.held = false
    if (reg.longPressTimer) {
      clearTimeout(reg.longPressTimer)
      reg.longPressTimer = null
    }
  }
  syncGamepadPolling()
}

export function shutdown(): void {
  for (const reg of registrations.values()) {
    if (reg.longPressTimer) clearTimeout(reg.longPressTimer)
  }
  registrations.clear()
  captureHandler = null
  if (gamepadTimer) {
    clearInterval(gamepadTimer)
    gamepadTimer = null
  }
  if (!started) return
  try {
    require('uiohook-napi').uIOhook.stop()
    started = false
    log.info('Input hook stopped')
  } catch (e) {
    log.warn('Failed to stop input hook on shutdown:', e)
  }
}
