import type { ReactNode } from 'react';
import Link from 'next/link';
import { Icon } from '../ui/Icon';
import { ThemeToggle } from './ThemeToggle';
import { LiveRefresh } from './LiveRefresh';
import { NavGroup } from './NavGroup';
import { UserMenu } from './UserMenu';
import { AskLauncher } from '../ask/AskPanel';
import { iconSvg } from '@/lib/ui/icon-svg';
import { blockEnd } from '@/lib/time';
import type { SessionUser } from '@/lib/auth';
import { ago, timeState } from '@/lib/time-state';
import { isInternal } from '@/lib/audience';

export type Page = 'overview' | 'energy' | 'savings' | 'billing' | 'savings-bill' | 'prices' | 'reports' | 'load' | 'settlement' | 'bills' | 'account'
  | 'plan' | 'season' | 'production' | 'iexbill';
/** Page titles: a lead and one word in accent, as Harmony's screen headlines do. */
const TITLES: Record<Page, [string, string]> = {
  overview: ['Plant', 'overview'], energy: ['Your', 'energy'], savings: ['Your', 'savings'], billing: ['Billing and', 'costing'],
  'savings-bill': ['Savings and', 'bill'],
  prices: ['IEX', 'prices'], reports: ['IEX obligation', 'reports'], load: ['Plant load', 'report'],
  settlement: ['Consumption and', 'settlement'], bills: ['Electricity', 'bills'], account: ['Your', 'account'],
  plan: ['Month', 'plan'], season: ['Plan', 'seasonality'], production: ['Production', 'history'], iexbill: ['IEX', 'billing'],
};
/** The Energy hub's views the sidebar lists; `energy` on a page says which one is showing. */
export type EnergyView = 'day' | 'last7' | 'mtd' | 'custom' | 'settlement';

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '·';
}

/**
 * App frame. One <nav>, three presentations (CSS only):
 *   laptop ≥ 1180  sidebar with labels
 *   tablet 600–1179  72 px icon rail
 *   phone ≤ 599  bottom tab bar in thumb reach
 * Five destinations: Energy, Savings, Billing, IEX prices, and Reports, a group with its pages (Plant load, IEX obligation, Electricity bills).
 * Joulewise staff also get Planning: Month plan, Seasonality and Production.
 * The top bar carries the page title and ONE time badge (live / delayed / stale). A stale sync also opens the
 * reserved notice slot under the top bar; the slot is always in the layout, so nothing below it moves.
 */
export function Shell({ user, page, energy, title, liveBlock, syncLag, themeMode, live = false, dataTo, children }: {
  user: SessionUser; page: Page; energy?: EnergyView;
  /** headline in place of the page's: a lead and one word in accent */
  title?: [string, string]; liveBlock: number; syncLag: number | null;
  themeMode: 'dark' | 'light';
  /** the selected plant's latest meter reading, IST 'YYYY-MM-DD HH:MM': the badge then shows how fresh the plant's data is */
  dataTo?: string | null; live?: boolean; children: ReactNode;
}) {
  const state = timeState(syncLag);
  const internal = isInternal(user);
  const role = user.role === 'admin' ? 'Admin' : user.role === 'manager' ? 'Manager' : 'Client';
  type Item = { page: Page; href: string; icon: Parameters<typeof Icon>[0]['name']; label: string; show: boolean };
  const canEnergy = user.permissions.has('view_today');
  const overview: Item = { page: 'overview', href: '/', icon: 'apps', label: 'Overview', show: canEnergy || user.permissions.has('view_savings') };
  const energyViews = [
    { key: 'day', href: '/energy', label: 'Today' },
    { key: 'settlement', href: '/energy?view=settlement', label: 'ToD settlement' },
  ];
  const money: Item[] = [
    { page: 'savings', href: '/savings', icon: 'rupee', label: 'Savings', show: user.permissions.has('view_savings') },
    { page: 'billing', href: '/billing', icon: 'receipt', label: 'Billing', show: user.permissions.has('view_billing') },
    // review page: the savings and the DISCOM bill on one page (remove once it replaces the two above)
    { page: 'savings-bill', href: '/savings-bill', icon: 'rupee', label: 'Savings & bill (review)', show: user.permissions.has('view_savings') || user.permissions.has('view_billing') },
    { page: 'iexbill', href: '/iex-billing', icon: 'file', label: 'IEX billing', show: user.permissions.has('iex_billing') },
  ];
  const market: Item[] = [
    { page: 'prices', href: '/market/prices', icon: 'antenna', label: 'IEX prices', show: user.permissions.has('view_iex') },
  ];
  // Reports: a group with its own pages, each behind its own permission
  const reports = [
    { page: 'load' as Page, href: '/reports/plant-load', label: 'Plant load', show: canEnergy },
    { page: 'settlement' as Page, href: '/reports/consumption-settlement', label: 'Consumption & settlement', show: canEnergy },
    { page: 'reports' as Page, href: '/market/reports', label: 'IEX obligation', show: user.permissions.has('view_iex') },
    { page: 'bills' as Page, href: '/reports/bills', label: 'Electricity bills', show: user.permissions.has('view_billing') },
  ].filter((r) => r.show);
  // Planning: Joulewise staff only
  const planning = user.permissions.has('manage_planning') ? [
    { page: 'plan' as Page, href: '/planning', label: 'Month plan' },
    { page: 'season' as Page, href: '/planning/seasonality', label: 'Seasonality' },
    { page: 'production' as Page, href: '/planning/production', label: 'Production' },
  ] : [];
  const link = (i: Item) => (
    <Link key={i.page} className="eg-nav__item ecv-nav__item" href={i.href} aria-current={page === i.page ? 'page' : undefined} title={i.label}>
      <Icon name={i.icon} size={19} /><span className="ecv-nav__label">{i.label}</span>
    </Link>
  );
  const group = (label: string) => <div className="eg-overline eg-nav__group ecv-nav__group" aria-hidden="true">{label}</div>;
  const marketShown = market.some((i) => i.show) || reports.length > 0;
  // The badge answers "how fresh is what I'm looking at?". With a plant's meter data (dataTo) that's the time of
  // its latest reading: a logger that uploads once a day is behind even when the sync is healthy. A stale sync
  // still wins, since then nothing is arriving at all.
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dataAge = dataTo ? (Date.now() - Date.parse(`${dataTo.replace(' ', 'T')}:00+05:30`)) / 60_000 : null;
  const dataLabel = dataTo ? `${Number(dataTo.slice(8, 10))} ${MON[Number(dataTo.slice(5, 7)) - 1]}, ${dataTo.slice(11)}` : '';
  const badgeState = state === 'stale' || dataAge == null ? state : dataAge <= 45 ? 'live' : 'delayed';
  const badge = state === 'stale'
    ? { text: syncLag === null ? 'Not synced' : `Stale · ${ago(syncLag)}`, title: internal ? 'Data has not been synced from ergOS for over 90 minutes.' : 'Data hasn’t updated for over 90 minutes.' }
    : dataAge != null
      ? dataAge <= 45
        ? { text: `Live · ${dataTo!.slice(11)}`, title: `Meter data up to ${dataLabel} IST, ${ago(Math.max(1, dataAge))}.` }
        : { text: `Data to ${dataLabel}`, title: `The plant's latest meter reading is from ${dataLabel} IST (${ago(dataAge)}). Its data logger may upload once a day; newer readings appear when it does.` }
      : state === 'live'
        ? { text: `Live · ${blockEnd(liveBlock)}`, title: `Current block B${liveBlock}, ending ${blockEnd(liveBlock)} IST. Data synced ${syncLag != null ? ago(syncLag) : ''}.` }
        : { text: `Delayed · ${ago(syncLag!)}`, title: internal ? `The last sync from ergOS was ${ago(syncLag!)}. It normally runs every 15 minutes.` : `Last updated ${ago(syncLag!)}. Data normally updates every 15 minutes.` };
  return (
    <div className="eg-screen ecv-screen" data-page={page}>
      <aside className="eg-side ecv-side">
        <div className="eg-brand">
          <span className="eg-wordmark">erg<i>OS</i></span>
          <span className="eg-chip ecv-side__role"><Icon name="shield" size={14} />{role}</span>
        </div>
        <nav className="eg-nav ecv-nav" aria-label="Main">
          {overview.show || canEnergy ? group('Monitor') : null}
          {overview.show ? link(overview) : null}
          {canEnergy ? (
            <NavGroup label="Energy" icon={<Icon name="bolt" size={19} />} chevron={<Icon name="chevron-down" size={16} />}
              current={page === 'energy'}
              items={energyViews.map((v) => ({ href: v.href, label: v.label, current: page === 'energy' && energy === v.key }))} />
          ) : null}
          {money.some((i) => i.show) ? group('Money') : null}
          {money.filter((i) => i.show).map(link)}
          {marketShown ? group('Market') : null}
          {market.filter((i) => i.show).map(link)}
          {reports.length > 1 ? (
            <NavGroup label="Reports" icon={<Icon name="file" size={19} />} chevron={<Icon name="chevron-down" size={16} />}
              current={reports.some((r) => r.page === page)}
              items={reports.map((r) => ({ href: r.href, label: r.label, current: r.page === page }))} />
          ) : reports.length === 1 ? (
            <Link className="eg-nav__item ecv-nav__item" href={reports[0]!.href} aria-current={page === reports[0]!.page ? 'page' : undefined} title={reports[0]!.label}>
              <Icon name="file" size={19} /><span className="ecv-nav__label">Reports</span>
            </Link>
          ) : null}
          {planning.length ? (
            <>
              {group('Plan')}
              <NavGroup label="Planning" icon={<Icon name="calendar" size={19} />} chevron={<Icon name="chevron-down" size={16} />}
                current={planning.some((p) => p.page === page)}
                items={planning.map((p) => ({ href: p.href, label: p.label, current: p.page === page }))} />
            </>
          ) : null}
        </nav>
        <div className="eg-side__foot ecv-side__foot"><b>Need help?</b>Your Joulewise account manager can explain any figure.</div>
      </aside>
      <main className="eg-main" id="main">
        <header className="eg-topbar ecv-topbar">
          <h1 className="ecv-title">{(title ?? TITLES[page])[0]} <span className="ecv-title__accent">{(title ?? TITLES[page])[1]}</span></h1>
          <div className="eg-topbar__end">
            <span className={`ecv-badge ecv-badge--${badgeState}`} role="status" aria-live="polite" title={badge.title}>
              <span className="ecv-badge__dot" aria-hidden="true" />{badge.text}
            </span>
            <ThemeToggle moonSvg={iconSvg('moon', 18)} defaultMode={themeMode} />
            {user.permissions.has('view_nl_query') ? <AskLauncher /> : null}
            {/* user menu: who is signed in, account settings, sign out (a bare arrow icon wasn't recognisable) */}
            <UserMenu summary={initials(user.name)} label={`Account menu for ${user.name}`} title={`${user.name} · ${user.email}`}>
              <div className="ecv-usermenu__panel" role="menu">
                <div className="ecv-usermenu__who"><b>{user.name}</b><span>{user.email}</span><span>{role}</span></div>
                <Link role="menuitem" className="ecv-usermenu__item" href="/account"><Icon name="shield" size={16} />Account and password</Link>
                <form method="post" action="/logout">
                  <button role="menuitem" className="ecv-usermenu__item" type="submit"><Icon name="arrow-right" size={16} />Sign out</button>
                </form>
              </div>
            </UserMenu>
          </div>
        </header>
        <div className={`ecv-slot${state === 'stale' ? ' is-open' : ''}`} aria-hidden={state !== 'stale'}>
          {state === 'stale' ? (
            <div className="ecv-notice ecv-notice--warning ecv-slot__inner">
              {internal ? (syncLag === null ? 'Nothing has been synced from ergOS yet.' : `Data is stale: the last sync from ergOS was ${ago(syncLag)}.`) : (syncLag === null ? 'No data has arrived yet.' : `Data hasn’t updated for ${ago(syncLag).replace(' ago', '')}. We’re on it.`)}{internal ? ' Figures stop at the last synced block.' : ' Figures show everything received so far.'}
            </div>
          ) : null}
        </div>
        {children}
      </main>
      {live ? <LiveRefresh /> : null}
    </div>
  );
}
