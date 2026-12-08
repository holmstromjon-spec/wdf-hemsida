// Loads the YAML data files in src/data and validates them, so a typo in a data file
// fails the build with a clear message instead of breaking a page silently.
// The rules themselves are in data-schemas.mjs (shared with the edit chat on /admin/redigera/).
import { parse } from 'yaml';
import { fetchSchedule } from './schema-sheet.mjs';
import {
  z,
  SiteSchema,
  TerminSchema,
  SchemaSchema,
  Schemagrupp,
  PriserSchema,
  BokningsvillkorSchema,
  ButikSchema,
} from './data-schemas.mjs';

import siteRaw from '../data/site.yaml?raw';
import terminRaw from '../data/termin.yaml?raw';
import schemaRaw from '../data/schema.yaml?raw';
import priserRaw from '../data/priser.yaml?raw';
import bokningsvillkorRaw from '../data/bokningsvillkor.yaml?raw';
import butikRaw from '../data/butik.yaml?raw';

function load<T extends z.ZodType>(name: string, raw: string, schema: T): z.infer<T> {
  const result = schema.safeParse(parse(raw));
  if (!result.success) {
    throw new Error(`src/data/${name}.yaml är felaktig:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const site = load('site', siteRaw, SiteSchema);
export const termin = load('termin', terminRaw, TerminSchema);

const schemaFil = load('schema', schemaRaw, SchemaSchema);

/**
 * The schedule comes from the Google Sheet (see schema-sheet.mjs). If Google does not answer
 * or the sheet cannot be read, the build keeps the schedule that is live on the site now
 * (/schema.json), and only as a last resort uses the copy in src/data/schema.yaml.
 * The intro texts always come from schema.yaml. SCHEMA_SOURCE=fil skips the network.
 */
async function loadSchema() {
  const intro = (grupper: { veckoschema: Schemagrupp[]; tavlingsschema: Schemagrupp[] }, kalla: string) => ({
    veckoschema: { intro: schemaFil.veckoschema.intro, grupper: grupper.veckoschema },
    tavlingsschema: { intro: schemaFil.tavlingsschema.intro, grupper: grupper.tavlingsschema },
    kalla,
  });
  const fromFile = () => intro({ veckoschema: schemaFil.veckoschema.grupper, tavlingsschema: schemaFil.tavlingsschema.grupper }, 'src/data/schema.yaml');
  if (process.env.SCHEMA_SOURCE === 'fil') return fromFile();

  try {
    const sheet = await fetchSchedule();
    if (!sheet.fel.length) return intro(sheet, 'Google-arket');
    console.warn(`[schema] Google-arket har fel och används inte:\n- ${sheet.fel.join('\n- ')}`);
  } catch (err) {
    console.warn(`[schema] Kunde inte hämta Google-arket: ${(err as Error).message}`);
  }
  try {
    const res = await fetch(PUBLISHED_SCHEMA_URL, { signal: AbortSignal.timeout(15000) });
    const live = SchemaSchema.parse(await res.json());
    console.warn('[schema] Använder schemat som redan är publicerat på sajten.');
    return intro({ veckoschema: live.veckoschema.grupper, tavlingsschema: live.tavlingsschema.grupper }, 'senast publicerade');
  } catch (err) {
    console.warn(`[schema] Kunde inte heller hämta ${PUBLISHED_SCHEMA_URL} (${(err as Error).message}). Använder src/data/schema.yaml.`);
    return fromFile();
  }
}

type Schemagrupp = z.infer<typeof Schemagrupp>;
const PUBLISHED_SCHEMA_URL = 'https://wilsondancefactory.se/schema.json';

export const schema = { ...(await loadSchema()), pausat: schemaFil.pausat };

export const priser = load('priser', priserRaw, PriserSchema);
export const bokningsvillkor = load('bokningsvillkor', bokningsvillkorRaw, BokningsvillkorSchema);
export const butik = load('butik', butikRaw, ButikSchema);

export type Butik = typeof butik;
