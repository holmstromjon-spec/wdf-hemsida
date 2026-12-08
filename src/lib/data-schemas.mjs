// The rules for the YAML data files in src/data, shared by the site build (src/lib/data.ts) and the
// edit chat on /admin/redigera/ (netlify/lib/editor.mjs), so a change from the chat is checked
// exactly like the build will check it.
import { z } from 'zod';

const Text = z.object({ rubrik: z.string(), text: z.string() });
const Datum = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'datum som ÅÅÅÅ-MM-DD');
// A red band that hides itself after the date in "till" (shop campaign, closed office on Kontakt).
const Band = z.object({ rubrik: z.string(), text: z.string().optional(), till: Datum });

export const SiteSchema = z.object({
  namn: z.string(),
  orgnr: z.string(),
  epost: z.email(),
  telefon: z.string(),
  telefon_href: z.string().startsWith('tel:'),
  telefon_not: z.string(),
  adress: z.object({ gata: z.string(), postnummer: z.string(), ort: z.string() }),
  swish: z.string(),
  sociala: z.object({ facebook: z.url(), instagram: z.url() }),
  google: z.object({ vagbeskrivning: z.url(), karta_embed: z.url(), recension: z.url() }),
  oppettider: z.array(z.object({ dag: z.string(), tid: z.string() })),
  citat: z.object({ text: z.string(), namn: z.string(), titel: z.string() }),
  trustindex_widget: z.string().regex(/^[a-zA-Z0-9]*$/, 'bara bokstäver och siffror'),
  dans_se: z.object({ shop: z.url(), script: z.url() }),
  // Red band at the top of Kontakt (e.g. office closed), shown through the "till" date.
  stangt: Band.optional(),
});

export const TerminSchema = z.object({
  // true hides the term box on /schema/ (between terms).
  dold: z.boolean().optional(),
  rubrik: z.string(),
  notis: z.string().optional(),
  punkter: z.array(z.string()),
  datum: z.array(z.object({ etikett: z.string(), varde: z.string() })),
  anmalan_text: z.string(),
});

export const Schemagrupp = z.object({
  namn: z.string(),
  dagar: z.array(
    z.object({
      dag: z.string(),
      pass: z.array(z.object({ tid: z.string(), klass: z.string() })),
    }),
  ),
});
const Schemadel = z.object({ intro: z.string(), grupper: z.array(Schemagrupp) });
export const SchemaSchema = z.object({
  veckoschema: Schemadel,
  tavlingsschema: Schemadel,
  // Between terms: the schedule is hidden on /schema/ and on the start page, and this text is shown.
  pausat: z.object({ rubrik: z.string(), text: z.string().optional() }).optional(),
});

const Prisrad = z.object({ namn: z.string(), pris: z.string(), info: z.string() });
export const PriserSchema = z.object({
  kurser: z.object({ intro: z.string(), rader: z.array(Prisrad) }),
  presentkort: z.object({ intro: z.string(), rader: z.array(Prisrad) }),
  information: z.array(Text),
});

export const BokningsvillkorSchema = z.array(Text);

export const ButikSchema = z.object({
  oppen: z.boolean(),
  meddelande: z.string().optional(),
  kampanj: Band.optional(),
  stangt_meddelande: z.string(),
  namntryck_max: z.number().int().positive(),
  namntryck_info: z.string(),
  produkter: z.array(
    z.object({
      id: z.string().regex(/^[a-z0-9-]+$/),
      namn: z.string(),
      pris: z.number().int().positive(),
      storlek: z.enum(['vuxen', 'junior', 'ingen']),
      bild: z.string(),
    }),
  ),
  storlekar: z.object({ vuxen: z.array(z.string()), junior: z.array(z.string()) }),
});

/** Schema per data file, keyed by its path in the repo. */
export const DATA_SCHEMAS = {
  'src/data/site.yaml': SiteSchema,
  'src/data/termin.yaml': TerminSchema,
  'src/data/schema.yaml': SchemaSchema,
  'src/data/priser.yaml': PriserSchema,
  'src/data/bokningsvillkor.yaml': BokningsvillkorSchema,
  'src/data/butik.yaml': ButikSchema,
};

export { z };
