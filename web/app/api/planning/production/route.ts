import { download, plantId, planningRoute, readBody, readForm } from '@/lib/planning-api';
import { productionFile, productionOverview, productionState, productionTemplate, switchModel } from '@/lib/planning-factory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** GET ?plant= : a factory's production history and the test on it. With &template=1 : the Excel asking for it. With &detail=1 : the overview and SKUs. */
export const GET = planningRoute(async (user, req) => {
  const p = new URL(req.url).searchParams, id = plantId(p.get('plant'));
  return p.has('template') ? download(await productionTemplate(user, id)) : p.has('detail') ? productionOverview(user, id) : productionState(user, id);
});

/** POST multipart plant, file: what the file says. With apply=1: keeps it. */
export const POST = planningRoute(async (user, req) => { const { form, file } = await readForm(req); return { check: await productionFile(user, plantId(form.get('plant')), file, form.get('apply') === '1') }; });

/** PUT {plant, enabled, reason}: whether SKU quantities may set the factory's level. */
export const PUT = planningRoute(async (user, req) => { const b = await readBody(req), id = plantId(b.plant); await switchModel(user, id, b); return productionState(user, id); });
