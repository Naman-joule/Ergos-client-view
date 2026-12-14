import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { syncLagMinutes } from '@/lib/queries/sync';
import { billStore } from '@/lib/electricity-bill-ftp';
import { currentBlock, istToday } from '@/lib/time';
import { href, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { Card } from '@/components/ui/Card';
import { Empty, Notice } from '@/components/ui/Empty';
import { Icon } from '@/components/ui/Icon';
import { BillUpload, DeleteBill } from '@/components/widgets/bills/BillUpload';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Electricity bills' };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const KIND: Record<string, string> = { 'application/pdf': 'PDF', 'image/jpeg': 'JPEG', 'image/png': 'PNG' };
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const shift = (m: string, by: number) => {
  const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};

interface BillRow { id: number; month: string; seq: number; original_name: string; content_type: string; size_bytes: number; uploaded: string }

export default async function ElectricityBillsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser('view_billing');
  const sp = await searchParams;
  const today = istToday();
  const isAdmin = user.permissions.has('admin_access');

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    // Before migration 016 runs, the table doesn't exist: say so instead of failing the page.
    const [{ ready }] = await q<{ ready: boolean }>(`SELECT to_regclass('public.electricity_bill') IS NOT NULL AS ready`);
    if (!ready) return { scope, sel, lag, missing: true } as const;
    const rows = await q<BillRow>(
      `SELECT id::int AS id, to_char(bill_month, 'YYYY-MM') AS month, seq, original_name, content_type, size_bytes,
              to_char(uploaded_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') AS uploaded
         FROM electricity_bill WHERE plant_id = $1 ORDER BY bill_month DESC, seq`, [sel.plant.plant_id]);
    return { scope, sel, lag, rows } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="bills" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  if ('missing' in view) {
    return (
      <Shell user={user} page="bills" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="Electricity bills aren’t set up in the database yet" icon="file">
          {isAdmin ? 'Run db/migrations/016_electricity_bills.sql in the Supabase SQL editor, then reload this page.' : 'Your Joulewise team is setting this up.'}
        </Empty>
      </Shell>
    );
  }
  const { sel, rows } = view;
  const thisMonth = today.slice(0, 7);
  const filesByMonth: Record<string, number> = {};
  for (const r of rows) filesByMonth[r.month] = (filesByMonth[r.month] ?? 0) + 1;
  const taken = Object.keys(filesByMonth);
  const months = taken.length;
  // the upload form starts on last month's bill, or the latest month before it that has none
  let start = shift(thisMonth, -1);
  for (let i = 0; i < 24 && taken.includes(start); i++) start = shift(start, -1);
  const years = [...new Set(rows.map((r) => r.month.slice(0, 4)))];
  const span = rows.length ? `${monthLabel(rows[rows.length - 1]!.month)} – ${monthLabel(rows[0]!.month)}` : '';
  const filesNote = rows.length > months ? ` · ${rows.length} files` : '';

  return (
    <Shell user={user} page="bills" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
      {isAdmin && !billStore.configured() ? <Notice>Uploads and viewing are switched off: set ELECTRICITY_BILL_FTP_URL on the server (an account for the bills folder only).</Notice> : null}
      <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied}
        clientHref={(c) => href('/reports/bills', { client: c.client_id })}
        plantHref={(p) => href('/reports/bills', { client: sel.client.client_id, plant: p.plant_id })} />

      <div className="ecv-stack">
        {isAdmin ? (
          <Card title="Upload an electricity bill" sub={`Admins only · stored on the bill server in ${sel.plant.name}’s own folder · a month can hold several files (the bill, a bundle, an annexure)`}>
            <BillUpload plantId={sel.plant.plant_id} plantName={sel.plant.name} defaultMonth={start} maxMonth={shift(thisMonth, 1)} filesByMonth={filesByMonth} />
          </Card>
        ) : null}

        <Card title={`Electricity bills · ${sel.plant.name}`}
          sub={rows.length ? `${months} month${months === 1 ? '' : 's'}${filesNote} · ${span}` : 'DISCOM bills for this plant, by month'}>
          {!rows.length ? (
            <Empty title="No bills uploaded yet" icon="receipt">
              {isAdmin ? 'Upload the first bill above.' : `Your Joulewise team uploads ${sel.plant.name}’s electricity bills here as they arrive.`}
            </Empty>
          ) : (
            <div className="ecv-table-wrap">
              <table className="ecv-table ecv-bills">
                <thead><tr><th>Bill month</th><th>File</th><th className="num">Size</th><th>Uploaded</th><th aria-label="Actions" /></tr></thead>
                {years.map((y) => (
                  <tbody key={y}>
                    {years.length > 1 ? <tr className="ecv-bills__year"><th colSpan={5} scope="rowgroup">{y}</th></tr> : null}
                    {rows.filter((r) => r.month.startsWith(y)).map((r, i, all) => (
                      <tr key={r.id} className={all[i - 1]?.month === r.month ? 'ecv-bills__more' : undefined}>
                        {all[i - 1]?.month === r.month ? null
                          : <td rowSpan={all.filter((x) => x.month === r.month).length}><b>{monthLabel(r.month)}</b></td>}
                        <td className="ecv-bills__name" title={r.original_name}>{r.original_name} <small className="eg-muted">{KIND[r.content_type] ?? ''}</small></td>
                        <td className="num">{size(r.size_bytes)}</td>
                        <td className="eg-muted">{r.uploaded}</td>
                        <td>
                          <span className="ecv-obl__cell">
                            <a className="ecv-sheet ecv-sheet--pdf" href={`/api/electricity-bills/file?id=${r.id}`} target="_blank" rel="noopener">
                              <Icon name="eye" size={13} />View</a>
                            <a className="ecv-sheet" href={`/api/electricity-bills/file?id=${r.id}&download=1`} download aria-label={`Download ${r.original_name}`}>
                              <Icon name="download" size={13} /></a>
                            {isAdmin ? <DeleteBill id={r.id} label={`${r.original_name} (${monthLabel(r.month)}, ${sel.plant.name})`} /> : null}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
          )}
        </Card>
      </div>
    </Shell>
  );
}
