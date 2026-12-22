import { download, month, plantId, planningRoute, readForm } from '@/lib/planning-api';
import { skuFile, skuTemplateFile } from '@/lib/planning-service';
import { PlanError } from '@/lib/planning/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** GET ?plant=&month= : the Excel to send the plant manager. */
export const GET = planningRoute(async (user, req) => {
  const p = new URL(req.url).searchParams;
  return download(await skuTemplateFile(user, plantId(p.get('plant')), month(p.get('month'))));
});

/** POST multipart plant, month, file: what the file says. With version and inputs: puts it in the draft too. */
export const POST = planningRoute(async (user, req) => {
  const { form, file } = await readForm(req);
  let apply: { version: unknown; inputs: unknown } | null = null;
  if (form.has('version')) {
    try { apply = { version: Number(form.get('version')), inputs: JSON.parse(String(form.get('inputs') ?? 'null')) }; } catch { throw new PlanError('The request is not readable.'); }
  }
  return { check: await skuFile(user, plantId(form.get('plant')), month(form.get('month')), file, apply) };
});
