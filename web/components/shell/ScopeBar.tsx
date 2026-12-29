import type { ReactNode } from 'react';
import type { ClientRow, PlantRow, Scope } from '@/lib/queries/scope';
import { inr } from '@/lib/format';
import { iconSvg } from '@/lib/ui/icon-svg';
import { resolveLogoUrl } from '@/lib/logo';
import { ClientSwitcher, type ClientOption } from './ClientSwitcher';
import { PlantSwitcher, type AllPlants, type GroupOption, type PlantOption } from './PlantSwitcher';
import { StickyBar } from './StickyBar';

function initials(name: string): string {
  const words = name.replace(/\b(ltd|limited|pvt|private|inc|llp)\b\.?/gi, '').split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? '?').slice(0, 2)).toUpperCase();
}

function clientMeta(plants: PlantRow[]): string {
  const states = [...new Set(plants.map((p) => p.state).filter(Boolean))];
  const where = states.length === 0 ? '' : states.length <= 2 ? ` · ${states.join(', ')}` : ` · ${states.length} states`;
  return `${plants.length} plant${plants.length === 1 ? '' : 's'}${where}`;
}

/** The client and plant lists the switchers show, without links: each page adds its own. */
export function scopeOptions(scope: Scope, clientId: number): { clients: Omit<ClientOption, 'href'>[]; plants: Omit<PlantOption, 'href'>[] } {
  const byClient = (id: number) => scope.plants.filter((p) => p.client_id === id);
  return {
    clients: scope.clients.map((c) => ({
      id: c.client_id, name: c.name, initials: initials(c.alias_name || c.name), meta: clientMeta(byClient(c.client_id)), logo: resolveLogoUrl(c.logo_url),
    })),
    plants: byClient(clientId).map((p) => ({
      id: p.plant_id,
      name: p.name,
      location: p.discom ?? p.state,
      capacity: p.connected_load ? `${inr(p.connected_load, p.connected_load % 1 ? 2 : 0)} MW` : '—',
      voltage: p.voltage_level ? p.voltage_level.replace(/_kv$/i, ' kV') : '—',
      state: p.state,
      autoTrading: !!p.is_auto_trading_enabled,
    })),
  };
}

/** The switchers' icons, as markup a client component can take. */
export function scopeIcons() {
  const icon = (n: string, s = 14) => iconSvg(n, s);
  return {
    client: { chevron: icon('chevron-down', 16), check: icon('check', 16), search: icon('search', 16) },
    plant: { factory: icon('factory', 18), pin: icon('pin', 12), check: icon('check', 16), bolt: icon('bolt', 13), search: icon('search', 16), chevron: icon('chevron-down', 16) },
  };
}

/**
 * The page's scope: which client (switcher) and which plant (grid), plus page controls on the right
 * (day pager on Today, period on Savings).
 */
export function ScopeBar({ scope, client, plant, clientHref, plantHref, controls, below, sticky, denied, groupHref, group, all }: {
  scope: Scope; client: ClientRow; plant: PlantRow;
  clientHref: (c: ClientRow) => string; plantHref: (p: PlantRow) => string;
  controls?: ReactNode; below?: ReactNode;
  /** what follows the user down the page; default: the controls, else what's below */
  sticky?: ReactNode;
  /** the URL asked for a plant or client this user can't see; say so instead of silently switching */
  denied?: boolean;
  /** offer the client's whole group first in the plant list (the Overview only), linking here */
  groupHref?: string;
  /** the group is what the page shows */
  group?: boolean;
  /** the Savings & bill page's "All plants" entry, when that page offers it (see AllPlants) */
  all?: AllPlants;
}) {
  const opts = scopeOptions(scope, client.client_id);
  const clients: ClientOption[] = opts.clients.map((c) => ({ ...c, href: clientHref(scope.clients.find((x) => x.client_id === c.id)!) }));
  const plants: PlantOption[] = opts.plants.map((p) => ({ ...p, href: plantHref(scope.plants.find((x) => x.plant_id === p.id)!) }));
  const icons = scopeIcons();
  const mine = scope.plants.filter((p) => p.client_id === client.client_id);
  const mw = mine.reduce((a, p) => a + (p.connected_load ?? 0), 0);
  const groupOpt: GroupOption | null = groupHref && mine.length > 1
    ? { href: groupHref, selected: !!group, capacity: mw ? `${inr(mw, mw % 1 ? 2 : 0)} MW` : '—' } : null;
  return (
    <>
      {denied ? <div className="ecv-notice ecv-notice--warning" role="status">The link was for a plant your account can’t see. Showing {plant.name} instead.</div> : null}
      <section className="eg-glass ecv-scope" aria-label="Client and plant">
        <div className="ecv-scope__top">
          <div className="ecv-scope__pick">
            <ClientSwitcher clients={clients} currentId={client.client_id} icons={icons.client} />
            <PlantSwitcher plants={plants} selectedId={plant.plant_id} icons={icons.plant} group={groupOpt} all={all} />
          </div>
          {controls ? <div className="ecv-scope__controls">{controls}</div> : null}
        </div>
        {below}
      </section>
      {/* the compact bar carries the plant switcher too, so the plant can be changed from anywhere on the page */}
      <StickyBar title={<>{groupOpt?.selected || all?.selected ? 'All plants' : plant.name}<small>{client.alias_name || client.name}</small></>}
        plant={<PlantSwitcher plants={plants} selectedId={plant.plant_id} icons={icons.plant} group={groupOpt} all={all} />}>
        {sticky ?? controls ?? below}
      </StickyBar>
    </>
  );
}
