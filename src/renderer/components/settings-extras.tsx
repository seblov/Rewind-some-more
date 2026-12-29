import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Layers, Mic, Plus, Radio, Share2, Sparkles, Trash2 } from 'lucide-react'
import { api, formatBytes, read } from '../lib/api'
import { QK, configQuery } from '../lib/queries'
import { useBackgroundAction } from '../lib/context'
import { Button, Row, Section, Switch, cn } from './ui'
import type {
  BufferStorageMode,
  OverlayCorner,
  RiotAutoClipConfig,
  VoiceTriggerPhrase,
} from '@shared/types.js'

// ---------------------------------------------------------------------------
// Storage Size Estimator + Disk-Spilled Buffer Toggle (inside Quality)
// ---------------------------------------------------------------------------

export function StorageEstimatorAndBufferRow() {
  const client = useQueryClient()
  const { runAction } = useBackgroundAction()
  const { data: config } = useQuery(configQuery)
  const { data: storage } = useQuery({
    queryKey: QK.setting('storage-usage'),
    queryFn: () => read(api.getStorageUsage(), null),
  })
  const { data: quality } = useQuery({
    queryKey: ['vitals', 'quality'],
    queryFn: () => read(api.getVisualQuality(), 'balanced'),
  })
  const { data: codec } = useQuery({
    queryKey: ['vitals', 'codec'],
    queryFn: () => read(api.getVideoCodec(), 'h264'),
  })
  const { data: resolution } = useQuery({
    queryKey: ['vitals', 'resolution'],
    queryFn: () => read(api.getOutputResolution(), 'native'),
  })
  const { data: bufMode } = useQuery({
    queryKey: ['bufferStorageMode'],
    queryFn: () => read(api.getBufferStorageMode(), 'memory' as BufferStorageMode),
  })

  const est = useMemo(() => {
    const baseMbps = quality === 'low' ? 4 : quality === 'quality' ? 20 : 10
    const fpsMult = (config?.fps ?? 30) >= 120 ? 1.8 : (config?.fps ?? 30) >= 60 ? 1.35 : 1.0
    const resMult = resolution === '720p' ? 0.55 : resolution === '1080p' ? 0.85 : 1.15
    const codecMult = codec === 'av1' ? 0.65 : codec === 'hevc' ? 0.78 : 1.0
    const mbps = Math.max(1.5, baseMbps * fpsMult * resMult * codecMult)
    const durSec = config?.bufferDuration ?? 60
    const bytesPerSec = (mbps * 1_000_000) / 8
    const clipBytes = bytesPerSec * durSec
    const hourBytes = bytesPerSec * 3600
    const hoursLeft = storage?.freeBytes ? storage.freeBytes / hourBytes : null
    return { mbps, clipBytes, hourBytes, hoursLeft, durSec }
  }, [quality, codec, resolution, config?.fps, config?.bufferDuration, storage?.freeBytes])

  const changeBufferMode = (mode: BufferStorageMode) => {
    void runAction(async () => {
      const res = await api.setBufferStorageMode(mode)
      if (!res.success) throw new Error(res.error)
      await client.invalidateQueries({ queryKey: ['bufferStorageMode'] })
    })
  }

  return (
    <div className="space-y-4 pt-2 border-t border-line">
      <Row
        label="Replay Buffer Storage"
        description="Keep the replay window in memory for speed, or spill longer buffers to temporary disk segments to cap RAM"
      >
        <div className="flex gap-1.5">
          {(['memory', 'disk'] as const).map((m) => (
            <Button
              key={m}
              size="sm"
              variant={bufMode === m ? 'primary' : 'outline'}
              onClick={() => changeBufferMode(m)}
            >
              {m === 'memory' ? 'Memory (RAM)' : 'Disk-Spilled'}
            </Button>
          ))}
        </div>
      </Row>

      <div className="rounded-lg border border-line bg-raised/60 px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-ink">Estimated Storage Usage</span>
          <span className="tabular text-ink-muted">~{est.mbps.toFixed(1)} Mbps</span>
        </div>
        <div className="mt-2 grid grid-cols-3 gap-2 text-center">
          <div className="rounded bg-surface px-2 py-1.5">
            <div className="text-[10px] uppercase text-ink-faint">{est.durSec}s Clip</div>
            <div className="tabular font-semibold text-ink">{formatBytes(est.clipBytes)}</div>
          </div>
          <div className="rounded bg-surface px-2 py-1.5">
            <div className="text-[10px] uppercase text-ink-faint">Per Hour</div>
            <div className="tabular font-semibold text-ink">{formatBytes(est.hourBytes)}</div>
          </div>
          <div className="rounded bg-surface px-2 py-1.5">
            <div className="text-[10px] uppercase text-ink-faint">Drive Capacity</div>
            <div className="tabular font-semibold text-ink">
              {est.hoursLeft !== null ? `~${est.hoursLeft.toFixed(0)} hrs` : '—'}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Riot Auto-Clip (League of Legends & Valorant)
// ---------------------------------------------------------------------------

export function AutoClipSection() {
  const client = useQueryClient()
  const { runAction } = useBackgroundAction()
  const { data } = useQuery({
    queryKey: ['riotAutoClip'],
    queryFn: () =>
      read(api.getRiotAutoClip(), {
        enabled: false,
        lolEnabled: true,
        valorantEnabled: true,
        events: { kill: true, multikill: true, ace: true, firstBlood: true, win: true },
        cooldownSec: 15,
      } as RiotAutoClipConfig),
  })

  const cfg: RiotAutoClipConfig = data ?? {
    enabled: false,
    lolEnabled: true,
    valorantEnabled: true,
    events: { kill: true, multikill: true, ace: true, firstBlood: true, win: true },
    cooldownSec: 15,
  }

  const update = (patch: Partial<RiotAutoClipConfig>) => {
    const next: RiotAutoClipConfig = { ...cfg, ...patch, events: { ...cfg.events, ...(patch.events ?? {}) } }
    void runAction(async () => {
      const res = await api.setRiotAutoClip(next)
      if (!res.success) throw new Error(res.error)
      await client.invalidateQueries({ queryKey: ['riotAutoClip'] })
    })
  }

  return (
    <Section icon={<Sparkles className="h-4 w-4" />} title="Riot Auto-Clip (LoL & Valorant)">
      <div className="space-y-4">
        <Row
          label="Enable Auto-Clipping"
          description="Automatically save clips or bookmarks for supported Riot games without game injection. Idle when not playing."
        >
          <Switch label="Enable Auto-Clipping" checked={cfg.enabled} onChange={(enabled) => update({ enabled })} />
        </Row>

        <div className={cn('space-y-3', !cfg.enabled && 'pointer-events-none opacity-50')}>
          <Row label="League of Legends" description="Reads live match events from the local League client">
            <Switch label="League of Legends" checked={cfg.lolEnabled} onChange={(lolEnabled) => update({ lolEnabled })} />
          </Row>
          <Row label="Valorant" description="Watches local match logs for highlights">
            <Switch label="Valorant" checked={cfg.valorantEnabled} onChange={(valorantEnabled) => update({ valorantEnabled })} />
          </Row>

          <div className="space-y-1.5 pt-1">
            <span className="text-xs font-medium text-ink">Trigger Events</span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {(
                [
                  ['kill', 'Kills'],
                  ['multikill', 'Multikills'],
                  ['ace', 'Ace'],
                  ['firstBlood', 'First Blood'],
                  ['win', 'Match Win'],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-2 rounded border border-line bg-raised px-2.5 py-1.5 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={cfg.events[key]}
                    onChange={(e) => update({ events: { ...cfg.events, [key]: e.target.checked } })}
                    className="accent-accent"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          <Row label="Cooldown (seconds)" description="Minimum seconds between consecutive auto-clips">
            <input
              type="number"
              min={3}
              max={120}
              defaultValue={cfg.cooldownSec}
              onBlur={(e) => update({ cooldownSec: Math.max(3, Math.min(120, Number(e.target.value) || 15)) })}
              className="h-7 w-20 rounded border border-line bg-raised px-2 text-xs text-ink"
            />
          </Row>
        </div>
      </div>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Offline Voice-Triggered Clipping
// ---------------------------------------------------------------------------

export function VoiceClipSection() {
  const client = useQueryClient()
  const { runAction } = useBackgroundAction()
  const { data } = useQuery({
    queryKey: ['voiceClipping'],
    queryFn: () =>
      read(api.getVoiceClipping(), {
        enabled: false,
        phrases: [] as VoiceTriggerPhrase[],
        running: false,
        engine: 'windows-sapi',
      }),
  })

  const [newPhrase, setNewPhrase] = useState('')
  const [testing, setTesting] = useState(false)
  const [lastDetected, setLastDetected] = useState<string | null>(null)

  useEffect(() => {
    return api.on('voice-test-detected', (p) => {
      setLastDetected(p.phrase)
    })
  }, [])

  const enabled = data?.enabled ?? false
  const phrases = data?.phrases ?? []

  const save = (nextEnabled: boolean, nextPhrases: VoiceTriggerPhrase[]) => {
    void runAction(async () => {
      const res = await api.setVoiceClipping({ enabled: nextEnabled, phrases: nextPhrases })
      if (!res.success) throw new Error(res.error)
      await client.invalidateQueries({ queryKey: ['voiceClipping'] })
    })
  }

  const addPhrase = () => {
    const clean = newPhrase.trim()
    if (!clean) return
    save(enabled, [
      ...phrases,
      { id: `vp-${Date.now()}`, phrase: clean, action: 'save-quick-clip', seconds: 30 },
    ])
    setNewPhrase('')
  }

  const toggleTest = async () => {
    if (testing) {
      await api.stopVoiceTest()
      setTesting(false)
      return
    }
    setLastDetected(null)
    setTesting(true)
    await api.startVoiceTest()
    setTimeout(() => setTesting(false), 10_500)
  }

  return (
    <Section icon={<Mic className="h-4 w-4" />} title="Offline Voice Clipping">
      <div className="space-y-4">
        <Row
          label="Enable Voice Triggers"
          description="Uses built-in offline Windows Speech recognition. Uses 0 MB RAM when disabled."
        >
          <Switch label="Enable Voice Triggers" checked={enabled} onChange={(v) => save(v, phrases)} />
        </Row>

        <div className="space-y-2">
          <span className="text-xs font-medium text-ink">Trigger Phrases</span>
          {phrases.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 rounded border border-line bg-raised px-2.5 py-1.5">
              <span className="flex-1 text-xs font-medium text-ink">&ldquo;{p.phrase}&rdquo;</span>
              <select
                value={p.action}
                onChange={(e) =>
                  save(
                    enabled,
                    phrases.map((x) => (x.id === p.id ? { ...x, action: e.target.value as VoiceTriggerPhrase['action'] } : x)),
                  )
                }
                className="h-6 rounded border border-line bg-surface px-1.5 text-[11px] text-ink"
              >
                <option value="save-quick-clip">Quick Clip</option>
                <option value="save-replay">Full Buffer</option>
                <option value="bookmark">Bookmark</option>
              </select>
              <Button
                variant="ghost"
                size="iconSm"
                aria-label="Remove phrase"
                onClick={() => save(enabled, phrases.filter((x) => x.id !== p.id))}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}

          <div className="flex gap-2">
            <input
              type="text"
              value={newPhrase}
              onChange={(e) => setNewPhrase(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addPhrase()}
              placeholder='e.g. "Rewind clip that"'
              className="h-7 flex-1 rounded border border-line bg-raised px-2.5 text-xs text-ink"
            />
            <Button size="sm" onClick={addPhrase} disabled={!newPhrase.trim()}>
              <Plus className="h-3.5 w-3.5" /> Add Phrase
            </Button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 rounded border border-line bg-surface px-3 py-2">
          <div className="text-xs">
            <div className="font-medium text-ink">Voice Trigger Test (10s)</div>
            <div className="text-[11px] text-ink-faint">
              {lastDetected
                ? `Detected: "${lastDetected}"!`
                : testing
                  ? 'Listening on default microphone… say one of your phrases'
                  : 'Test recognition accuracy without saving clips'}
            </div>
          </div>
          <Button size="sm" variant={testing ? 'danger' : 'outline'} onClick={() => void toggleTest()}>
            <Radio className={cn('h-3.5 w-3.5', testing && 'animate-pulse')} />
            {testing ? 'Stop Test' : 'Start Test'}
          </Button>
        </div>
      </div>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Native Lightweight In-Game Overlay
// ---------------------------------------------------------------------------

export function OverlaySection() {
  const client = useQueryClient()
  const { runAction } = useBackgroundAction()
  const { data } = useQuery({
    queryKey: ['nativeOverlay'],
    queryFn: () =>
      read(api.getNativeOverlay(), {
        enabled: true,
        corner: 'top-right' as OverlayCorner,
        showStatus: true,
        available: false,
      }),
  })

  const cfg = data ?? { enabled: true, corner: 'top-right' as OverlayCorner, showStatus: true, available: false }

  const update = (patch: Partial<{ enabled: boolean; corner: OverlayCorner; showStatus: boolean }>) => {
    const next = { enabled: cfg.enabled, corner: cfg.corner, showStatus: cfg.showStatus, ...patch }
    void runAction(async () => {
      const res = await api.setNativeOverlay(next)
      if (!res.success) throw new Error(res.error)
      await client.invalidateQueries({ queryKey: ['nativeOverlay'] })
    })
  }

  return (
    <Section icon={<Layers className="h-4 w-4" />} title="Native In-Game Overlay">
      <div className="space-y-4">
        <Row
          label="Enable Native Overlay"
          description={
            cfg.available
              ? 'Displays lightweight corner status indicators and save alerts over borderless games.'
              : 'Native overlay is unavailable on this platform; standard desktop alerts are used instead.'
          }
        >
          <Switch label="Enable Native Overlay" checked={cfg.enabled} onChange={(enabled) => update({ enabled })} />
        </Row>

        <Row label="Show Corner Status Pill" description="Display a compact recording indicator in the selected corner">
          <Switch label="Show Corner Status Pill" checked={cfg.showStatus} onChange={(showStatus) => update({ showStatus })} />
        </Row>

        <Row label="Corner Position" description="Choose where alerts and the status indicator appear">
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                ['top-left', 'Top Left'],
                ['top-right', 'Top Right'],
                ['bottom-left', 'Bottom Left'],
                ['bottom-right', 'Bottom Right'],
              ] as const
            ).map(([c, label]) => (
              <Button
                key={c}
                size="sm"
                variant={cfg.corner === c ? 'primary' : 'outline'}
                onClick={() => update({ corner: c })}
              >
                {label}
              </Button>
            ))}
          </div>
        </Row>

        <div>
          <Button size="sm" variant="outline" onClick={() => void api.testNativeOverlay()}>
            Show Test Toast
          </Button>
        </div>
      </div>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Discord Rich Presence & Webhook Share
// ---------------------------------------------------------------------------

export function IntegrationsSection() {
  const client = useQueryClient()
  const { runAction } = useBackgroundAction()
  const { data } = useQuery({
    queryKey: ['discordSettings'],
    queryFn: () => read(api.getDiscordSettings(), { rpcEnabled: false, webhookUrl: '' }),
  })

  const [webhookDraft, setWebhookDraft] = useState('')
  const rpcEnabled = data?.rpcEnabled ?? false

  useEffect(() => {
    if (data?.webhookUrl !== undefined) setWebhookDraft(data.webhookUrl)
  }, [data?.webhookUrl])

  const save = (nextRpc: boolean, nextUrl: string) => {
    void runAction(async () => {
      const res = await api.setDiscordSettings({ rpcEnabled: nextRpc, webhookUrl: nextUrl })
      if (!res.success) throw new Error(res.error)
      await client.invalidateQueries({ queryKey: ['discordSettings'] })
    })
  }

  return (
    <Section icon={<Share2 className="h-4 w-4" />} title="Discord Integrations">
      <div className="space-y-4">
        <Row
          label="Discord Rich Presence (RPC)"
          description="Shows 'Clipping <Game>' or 'Recording <Game>' on your Discord profile via local IPC."
        >
          <Switch label="Discord Rich Presence" checked={rpcEnabled} onChange={(v) => save(v, webhookDraft)} />
        </Row>

        <div className="space-y-1.5">
          <span className="text-xs font-medium text-ink">Discord Channel Webhook URL</span>
          <p className="text-[11px] text-ink-faint">
            Enables one-click &ldquo;Send to Discord&rdquo; in Library &amp; Theater Player (auto-compresses to fit Discord&apos;s limit).
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              value={webhookDraft}
              onChange={(e) => setWebhookDraft(e.target.value)}
              placeholder="https://discord.com/api/webhooks/..."
              className="h-7 flex-1 rounded border border-line bg-raised px-2.5 text-xs text-ink"
            />
            <Button size="sm" onClick={() => save(rpcEnabled, webhookDraft)}>
              Save URL
            </Button>
          </div>
        </div>
      </div>
    </Section>
  )
}
