import { AnimatePresence, m } from 'framer-motion'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router'
import { Logo } from './components/Logo'
import { Menu } from './components/Menu'
import { Nav } from './components/Nav'
import { supabase } from './lib/supabase'
import { trackingSnippet } from './lib/tracker'
import { parseISO, toISO, todayISO } from './lib/utils'

interface Site {
  id: string
  name: string
  domain: string
}
interface Row {
  name: string
  n: number
}
interface Point {
  bucket: string
  views: number
  visitors: number
}
interface Stats {
  views: number
  visitors: number
  live: number
  series: Point[]
  pages: Row[]
  sources: Row[]
  devices: Row[]
}

const PERIODS = [
  { days: 1, label: 'Oggi' },
  { days: 7, label: '7 gg' },
  { days: 30, label: '30 gg' },
  { days: 90, label: '90 gg' },
  { days: 0, label: 'Tutto' },
]

const DEVICES: Record<string, { label: string; icon: string }> = {
  mobile: { label: 'Telefono', icon: 'ri-smartphone-line' },
  tablet: { label: 'Tablet', icon: 'ri-tablet-line' },
  desktop: { label: 'Computer', icon: 'ri-computer-line' },
}

const num = new Intl.NumberFormat('it-IT')
const dayFmt = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' })
const monthFmt = new Intl.DateTimeFormat('it-IT', { month: 'short', year: 'numeric' })

const SETUP_HINT = 'Tabelle non trovate: esegui supabase/analytics.sql nel SQL Editor di Supabase.'
const errorText = (e: { code?: string; message?: string }) =>
  e.code === 'PGRST205' || e.code === 'PGRST202' || e.code === '42P01'
    ? SETUP_HINT
    : 'Impossibile caricare i dati. Controlla la connessione e riprova.'

type Unit = 'hour' | 'day' | 'week' | 'month'
interface Bar {
  key: string
  label: string
  views: number
  visitors: number
}

const UNIT_TITLE: Record<Unit, string> = {
  hour: 'Oggi, per ora',
  day: 'Per giorno',
  week: 'Per settimana',
  month: 'Per mese',
}

/**
 * Barre del grafico, anche per gli intervalli senza visite.
 * "Tutto" parte dal primo giorno con visite; oltre 90 giorni raggruppa per
 * settimana, oltre un anno per mese. I visitatori sono la somma dei visitatori
 * giornalieri (il codice anonimo cambia ogni giorno).
 */
function chartData(series: Point[], days: number): { unit: Unit; bars: Bar[] } {
  const by = new Map(series.map((p) => [p.bucket, p]))
  const pad = (n: number) => String(n).padStart(2, '0')

  if (days === 1) {
    const bars = Array.from({ length: new Date().getHours() + 1 }, (_, h) => {
      const p = by.get(`${todayISO()}T${pad(h)}:00`)
      return { key: String(h), label: `${pad(h)}:00`, views: p?.views ?? 0, visitors: p?.visitors ?? 0 }
    })
    return { unit: 'hour', bars }
  }

  let n = days
  if (days === 0) {
    const first = series[0]?.bucket.slice(0, 10) ?? todayISO()
    n = Math.round((parseISO(todayISO()).getTime() - parseISO(first).getTime()) / 86_400_000) + 1
  }
  const unit: Unit = n > 365 ? 'month' : n > 90 ? 'week' : 'day'

  const groups = new Map<string, Bar>()
  for (let i = 0; i < n; i++) {
    const d = todayISO(i - n + 1)
    const dt = parseISO(d)
    let key = d
    let label = dayFmt.format(dt)
    if (unit === 'month') {
      key = d.slice(0, 7)
      label = monthFmt.format(dt)
    } else if (unit === 'week') {
      const monday = new Date(dt)
      monday.setDate(dt.getDate() - ((dt.getDay() + 6) % 7))
      key = toISO(monday)
      label = `sett. ${dayFmt.format(monday)}`
    }
    const p = by.get(`${d}T00:00`)
    const g = groups.get(key) ?? { key, label, views: 0, visitors: 0 }
    g.views += p?.views ?? 0
    g.visitors += p?.visitors ?? 0
    groups.set(key, g)
  }
  return { unit, bars: [...groups.values()] }
}

export default function Visits() {
  const { siteId } = useParams()
  const nav = useNavigate()
  const [sites, setSites] = useState<Site[] | null>(null)
  const [days, setDays] = useState(() => {
    const saved = localStorage.getItem('visite:days')
    return saved === null ? 7 : Number(saved) // 0 = tutto
  })
  const [result, setResult] = useState<{ key: string; stats: Stats } | null>(null)
  const [error, setError] = useState('')
  const [dialog, setDialog] = useState<'new' | 'code' | null>(null)
  const [sitesVersion, setSitesVersion] = useState(0)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let alive = true
    supabase
      .from('sites')
      .select('id,name,domain')
      .order('created_at')
      .then(({ data, error }) => {
        if (!alive) return
        if (error) setError(errorText(error))
        setSites(data ?? [])
      })
    return () => {
      alive = false
    }
  }, [sitesVersion])

  const site =
    sites?.find((s) => s.id === siteId) ??
    sites?.find((s) => s.id === localStorage.getItem('visite:site')) ??
    sites?.[0]
  const key = site ? `${site.id}:${days}` : ''
  const stats = result?.key === key ? result.stats : null

  const currentId = site?.id

  useEffect(() => {
    if (!currentId) return
    let alive = true
    supabase.rpc('site_stats', { p_site: currentId, p_days: days || 36500 }).then(({ data, error }) => {
      if (!alive) return
      if (error) return setError(errorText(error))
      setError('')
      setResult({ key: `${currentId}:${days}`, stats: data as Stats })
    })
    return () => {
      alive = false
    }
  }, [currentId, days, tick])

  // Aggiorna ogni minuto e quando torni sulla scheda
  useEffect(() => {
    const refresh = () => document.visibilityState === 'visible' && setTick((t) => t + 1)
    const t = window.setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  const pickSite = (id: string) => {
    localStorage.setItem('visite:site', id)
    nav(`/visite/${id}`)
  }

  const pickDays = (d: number) => {
    localStorage.setItem('visite:days', String(d))
    setDays(d)
  }

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b border-zinc-200/70 bg-zinc-50/85 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center gap-2 px-4 py-3 sm:gap-3">
          <Logo className="size-8 rounded-lg shadow-sm shadow-zinc-900/20" />
          <Nav />
          <div className="flex-1" />
          <Menu />
          <button type="button" onClick={() => setDialog('new')} className="btn-primary" title="Aggiungi sito">
            <i className="ri-add-line text-base" />
            <span className="hidden sm:inline">Sito</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 pt-4 pb-16">
        {error && (
          <p className="mb-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            <i className="ri-error-warning-line" /> {error}
          </p>
        )}

        {sites === null ? (
          <Spinner />
        ) : !site ? (
          !error && (
            <div className="rounded-xl border border-dashed border-zinc-300 px-6 py-16 text-center">
              <i className="ri-line-chart-line text-3xl text-zinc-300" />
              <p className="mt-2 font-medium">Nessun sito monitorato</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-zinc-500">
                Aggiungi un sito e incolla il codice nelle sue pagine. Niente cookie, nessun banner da mostrare.
              </p>
              <button type="button" onClick={() => setDialog('new')} className="btn-primary mt-4">
                <i className="ri-add-line" /> Aggiungi sito
              </button>
            </div>
          )
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <div className="-mx-4 flex flex-1 items-center gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
                {sites.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => pickSite(s.id)}
                    className={`flex h-8 shrink-0 items-center gap-2 rounded-full border px-3 text-sm transition ${
                      s.id === site.id
                        ? 'border-zinc-900 bg-zinc-900 text-white'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900'
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
              <div className="flex shrink-0 gap-0.5 rounded-lg bg-zinc-200/60 p-0.5">
                {PERIODS.map((p) => (
                  <button
                    key={p.days}
                    type="button"
                    onClick={() => pickDays(p.days)}
                    className={`h-7 rounded-md px-2.5 text-xs font-medium transition ${
                      days === p.days ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-900'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            {!stats ? (
              <Spinner />
            ) : (
              <Dashboard stats={stats} days={days} />
            )}

            <div className="mt-6 flex flex-wrap items-center justify-between gap-2 text-sm text-zinc-500">
              <span className="flex items-center gap-1.5">
                <i className="ri-shield-check-line text-emerald-600" />
                Senza cookie · nessun IP salvato
              </span>
              <button type="button" onClick={() => setDialog('code')} className="btn">
                <i className="ri-code-s-slash-line" /> Codice e impostazioni
              </button>
            </div>
          </>
        )}
      </main>

      <AnimatePresence>
        {dialog === 'new' && (
          <Modal key="new" title="Aggiungi sito" onClose={() => setDialog(null)}>
            <NewSiteForm
              onCreated={(s) => {
                setSites((list) => [...(list ?? []), s])
                pickSite(s.id)
                setDialog('code')
              }}
            />
          </Modal>
        )}
        {dialog === 'code' && site && (
          <Modal key="code" title={site.name} onClose={() => setDialog(null)}>
            <SiteSettings
              site={site}
              onDeleted={() => {
                localStorage.removeItem('visite:site')
                setDialog(null)
                setSitesVersion((v) => v + 1)
                nav('/visite', { replace: true })
              }}
            />
          </Modal>
        )}
      </AnimatePresence>
    </div>
  )
}

function Spinner() {
  return (
    <div className="py-16 text-center text-zinc-400">
      <i className="ri-loader-4-line animate-spin text-2xl" />
    </div>
  )
}

function Dashboard({ stats, days }: { stats: Stats; days: number }) {
  const perVisit = stats.visitors ? stats.views / stats.visitors : 0
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="Visitatori" value={num.format(stats.visitors)} />
        <Kpi label="Visualizzazioni" value={num.format(stats.views)} />
        <Kpi label="Pagine per visita" value={perVisit.toLocaleString('it-IT', { maximumFractionDigits: 1 })} />
        <Kpi
          label="Online ora"
          value={num.format(stats.live)}
          extra={
            stats.live > 0 && (
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
              </span>
            )
          }
        />
      </div>

      <Chart series={stats.series} days={days} />

      <div className="grid gap-3 md:grid-cols-3">
        <TopList title="Pagine" rows={stats.pages} unit="visualizzazioni" />
        <TopList title="Provenienza" rows={stats.sources} unit="visitatori" />
        <TopList
          title="Dispositivi"
          rows={stats.devices}
          unit="visitatori"
          render={(name) => (
            <span className="flex items-center gap-2">
              <i className={`${DEVICES[name]?.icon ?? 'ri-question-line'} text-zinc-400`} />
              {DEVICES[name]?.label ?? name}
            </span>
          )}
        />
      </div>
    </div>
  )
}

function Kpi({ label, value, extra }: { label: string; value: string; extra?: ReactNode }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm shadow-zinc-900/[0.03]">
      <div className="flex items-center justify-between text-xs font-medium tracking-wide text-zinc-500 uppercase">
        {label}
        {extra}
      </div>
      <div className="mt-1.5 text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  )
}

function Chart({ series, days }: { series: Point[]; days: number }) {
  const [hover, setHover] = useState<number | null>(null)
  const { unit, bars: points } = chartData(series, days)
  const max = Math.max(1, ...points.map((p) => p.views))
  const shown = hover !== null ? points[hover] : null
  const totalVisitors = points.reduce((s, p) => s + p.visitors, 0)
  const ticks = [0, Math.floor((points.length - 1) / 2), points.length - 1]

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm shadow-zinc-900/[0.03]">
      <div className="mb-4 flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">
          {shown ? shown.label : UNIT_TITLE[unit]}
        </span>
        <span className="flex items-center gap-3 text-xs text-zinc-500 tabular-nums">
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm bg-zinc-900" />
            {num.format(shown ? shown.visitors : totalVisitors)} visitatori
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm bg-zinc-200" />
            {num.format(shown ? shown.views : points.reduce((s, p) => s + p.views, 0))} visualizzazioni
          </span>
        </span>
      </div>
      <div className="flex h-40 items-end gap-px" onMouseLeave={() => setHover(null)}>
        {points.map((p, i) => (
          <div
            key={p.key}
            onMouseEnter={() => setHover(i)}
            className="relative flex h-full flex-1 items-end justify-center"
          >
            <div
              className={`absolute bottom-0 w-full max-w-6 rounded-t-sm transition-colors ${hover === i ? 'bg-zinc-300' : 'bg-zinc-200'}`}
              style={{ height: `${(p.views / max) * 100}%` }}
            />
            <div
              className="absolute bottom-0 w-full max-w-6 rounded-t-sm bg-zinc-900"
              style={{ height: `${(p.visitors / max) * 100}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-zinc-400">
        {ticks.map((t, i) => (
          <span key={i}>{points[t]?.label ?? ''}</span>
        ))}
      </div>
    </div>
  )
}

function TopList({
  title,
  rows,
  unit,
  render,
}: {
  title: string
  rows: Row[]
  unit: string
  render?: (name: string) => ReactNode
}) {
  const max = Math.max(1, ...rows.map((r) => r.n))
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm shadow-zinc-900/[0.03]">
      <h3 className="mb-3 text-xs font-medium tracking-wide text-zinc-500 uppercase">{title}</h3>
      {rows.length === 0 ? (
        <p className="py-2 text-sm text-zinc-400">Nessun dato</p>
      ) : (
        <ul className="space-y-1">
          {rows.map((r) => (
            <li
              key={r.name}
              title={`${num.format(r.n)} ${unit}`}
              className="relative flex items-center justify-between gap-3 px-2 py-1.5 text-sm"
            >
              <span className="absolute inset-y-0 left-0 rounded-md bg-zinc-100" style={{ width: `${(r.n / max) * 100}%` }} />
              <span className="relative min-w-0 truncate">{render ? render(r.name) : r.name}</span>
              <span className="relative text-zinc-500 tabular-nums">{num.format(r.n)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <m.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      className="fixed inset-0 z-40 grid place-items-center overflow-y-auto bg-zinc-900/20 p-4"
    >
      <m.div
        initial={{ y: 8 }}
        animate={{ y: 0 }}
        exit={{ y: 8 }}
        transition={{ duration: 0.15 }}
        className="w-full max-w-lg rounded-xl bg-white shadow-2xl shadow-zinc-900/10"
      >
        <div className="flex h-14 items-center justify-between border-b border-zinc-100 pr-3 pl-5">
          <h2 className="font-semibold">{title}</h2>
          <button type="button" title="Chiudi (Esc)" onClick={onClose} className="icon-btn">
            <i className="ri-close-line text-lg" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </m.div>
    </m.div>
  )
}

function NewSiteForm({ onCreated }: { onCreated: (s: Site) => void }) {
  const [name, setName] = useState('')
  const [domain, setDomain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const clean = domain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\/.*$/, '')
    const { data, error } = await supabase
      .from('sites')
      .insert({ name: name.trim() || clean, domain: clean })
      .select('id,name,domain')
      .single()
    setBusy(false)
    if (error) return setError(errorText(error))
    onCreated(data)
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block">
        <span className="mb-1.5 block text-xs font-medium text-zinc-500">Dominio</span>
        <input
          autoFocus
          required
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
          placeholder="pizzeriadamarco.it"
          className="input"
        />
      </label>
      <label className="block">
        <span className="mb-1.5 block text-xs font-medium text-zinc-500">Nome (facoltativo)</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Pizzeria Da Marco" className="input" />
      </label>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end pt-1">
        <button type="submit" disabled={busy} className="btn-primary disabled:opacity-60">
          {busy ? <i className="ri-loader-4-line animate-spin" /> : 'Crea e mostra il codice'}
        </button>
      </div>
    </form>
  )
}

function SiteSettings({ site, onDeleted }: { site: Site; onDeleted: () => void }) {
  const [copied, setCopied] = useState(false)
  const code = trackingSnippet(site.id)

  const remove = async () => {
    if (!confirm(`Eliminare "${site.name}" e tutte le sue visite? Non si può annullare.`)) return
    const { error } = await supabase.from('sites').delete().eq('id', site.id)
    if (error) alert('Eliminazione non riuscita.')
    else onDeleted()
  }

  return (
    <div className="space-y-4 text-sm">
      <div>
        <p className="text-zinc-600">
          Incolla questo codice prima di <code className="rounded bg-zinc-100 px-1">&lt;/head&gt;</code> in tutte le
          pagine di <b>{site.domain}</b>.
        </p>
        <div className="relative mt-2">
          <pre className="max-h-48 overflow-auto rounded-lg bg-zinc-900 p-3 pr-12 text-xs leading-relaxed text-zinc-100">
            {code}
          </pre>
          <button
            type="button"
            title="Copia"
            onClick={() => {
              navigator.clipboard.writeText(code)
              setCopied(true)
              setTimeout(() => setCopied(false), 1200)
            }}
            className={`absolute top-2 right-2 grid size-8 place-items-center rounded-md bg-white/10 text-zinc-300 transition hover:bg-white/20 hover:text-white ${copied ? 'text-emerald-400' : ''}`}
          >
            <i className={copied ? 'ri-check-line' : 'ri-file-copy-line'} />
          </button>
        </div>
      </div>

      <p className="flex gap-2 rounded-lg bg-zinc-50 p-3 text-zinc-600">
        <i className="ri-user-unfollow-line mt-0.5 text-zinc-400" />
        <span>
          Per non contare le tue visite apri una volta{' '}
          <a
            href={`https://${site.domain}/?notrack`}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-zinc-900 underline underline-offset-2"
          >
            {site.domain}/?notrack
          </a>{' '}
          da ogni browser che usi.
        </span>
      </p>

      <div className="flex items-center justify-between border-t border-zinc-100 pt-4">
        <span className="text-zinc-400">Elimina il sito e le sue statistiche</span>
        <button type="button" onClick={remove} className="btn text-red-600 hover:border-red-200 hover:bg-red-50">
          <i className="ri-delete-bin-6-line" /> Elimina
        </button>
      </div>
    </div>
  )
}
