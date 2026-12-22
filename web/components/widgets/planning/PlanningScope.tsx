'use client';
import { usePathname, useSearchParams } from 'next/navigation';
import { ClientSwitcher, type ClientOption } from '@/components/shell/ClientSwitcher';
import { PlantSwitcher, type PlantOption } from '@/components/shell/PlantSwitcher';
import { usePlantTags } from './plant-tags';

type Icons = { client: { chevron: string; check: string; search: string }; plant: Record<'factory' | 'pin' | 'check' | 'bolt' | 'search' | 'chevron', string> };

/**
 * The client and plant dropdowns of the Planning pages: the app's own switchers, listing only planned factories.
 * Links keep the page's other settings (month, year), read from the address as it is now, since the pages change
 * it as you work; a plant picked inside the page (a Seasonality row) shows here too.
 */
export function PlanningScope({ clients, plants, clientId, plantId, denied, icons }: {
  clients: Omit<ClientOption, 'href'>[]; plants: Omit<PlantOption, 'href'>[]; clientId: number; plantId: number; denied?: boolean; icons: Icons;
}) {
  const path = usePathname(), sp = useSearchParams(), tags = usePlantTags();
  const kept = [...sp.entries()].filter(([k]) => k !== 'client' && k !== 'plant' && k !== 'factory');
  const href = (q: Record<string, number>) => `${path}?${new URLSearchParams([...Object.entries(q).map(([k, v]) => [k, String(v)]), ...kept])}`;
  const asked = Number(sp.get('plant')), selected = plants.some((p) => p.id === asked) ? asked : plantId;
  return (
    <>
      {denied ? <div className="ecv-notice ecv-notice--warning" role="status">The link was for a factory that isn’t planned or that your account can’t see. Showing {plants.find((p) => p.id === plantId)?.name} instead.</div> : null}
      <section className="eg-glass ecv-scope" aria-label="Client and plant">
        <div className="ecv-scope__top">
          <div className="ecv-scope__pick">
            <ClientSwitcher clients={clients.map((c) => ({ ...c, href: href({ client: c.id }) }))} currentId={clientId} icons={icons.client} />
            <PlantSwitcher plants={plants.map((p) => ({ ...p, href: href({ client: clientId, plant: p.id }), tag: tags[p.id] }))} selectedId={selected} icons={icons.plant} />
          </div>
        </div>
      </section>
    </>
  );
}
