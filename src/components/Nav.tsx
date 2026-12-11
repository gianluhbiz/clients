import { Link, useLocation } from 'react-router'

/** Selettore di sezione nell'header: Clienti / Visite */
export function Nav() {
  const visits = useLocation().pathname.startsWith('/visite')
  const tab = (active: boolean) =>
    `flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition ${
      active ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-900'
    }`

  return (
    <nav className="flex shrink-0 items-center gap-0.5 rounded-lg bg-zinc-200/60 p-0.5">
      <Link to="/" title="Clienti" className={tab(!visits)}>
        <i className="ri-group-line" />
        <span className="hidden sm:inline">Clienti</span>
      </Link>
      <Link to="/visite" title="Visite" className={tab(visits)}>
        <i className="ri-line-chart-line" />
        <span className="hidden sm:inline">Visite</span>
      </Link>
    </nav>
  )
}
