import 'server-only';
import type { Query } from '../db';

/** Rooftop solar is left out of the app: it sits behind the factory's own meter, so it isn't open-access solar and must
 *  not be set off against the meter. The database marks it only by name ("Rooftop C3 Solar world"). For a
 *  plant_gen_con_mapping aliased `m`. */
export const OA_SOLAR_LINK = `m.is_active AND NOT EXISTS (
  SELECT 1 FROM plant g WHERE g.plant_id = m.source_plant_id AND g.name ILIKE 'rooftop%')`;

/** The open-access solar plants that feed a plant, and its share of each. */
export const solarLinks = (q: Query, plantId: number) => q<{ source_plant_id: number; s_t_ratio: number }>(
  `SELECT m.source_plant_id, m.s_t_ratio FROM plant_gen_con_mapping m WHERE m.target_plant_id = $1 AND ${OA_SOLAR_LINK}`, [plantId]);
