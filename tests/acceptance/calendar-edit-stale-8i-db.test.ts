// Test di accettazione – FETTA 8i, punto 5 dell'audit (docs/audit/2026-10-30-ponytail.md):
// una modifica dell'admin non annulla uno spostamento concorrente (SPEC §6.3, §11 riga 8i).
// Decisioni approvate dall'utente (fetta 8i, punto A):
// - updateBookingSchema riceve i campi obbligatori expectedBarberId (uuid) ed expectedStartsAt
//   (istante ISO con offset obbligatorio), inviati dal modulo di modifica come campi nascosti;
// - updateBooking risponde { status: 'stale', values } se barbiere o inizio salvati sono diversi
//   da quelli attesi; l'update filtra anche su barber_id e starts_at letti e con 0 righe
//   aggiornate risponde 'stale' (non più 'forbidden');
// - il confronto è fra istanti: lo stesso istante con un offset diverso non è 'stale';
// - lo stato cambiato nel frattempo non conta come 'stale' (solo la posizione).
//
// updateBooking contro il database locale, come calendar-move-form-db.test.ts: requireRole e
// createClient sono mock che usano un admin reale (RLS e trigger veri); la service role serve
// solo al test per preparare i dati, simulare lo spostamento concorrente e pulire.
// Richiede lo stack Supabase locale avviato.
// Non modificare durante l'implementazione (CLAUDE.md – Flusso di lavoro).

import { execSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

type FormState = { status: string; warnings?: string[]; values?: Record<string, string> };
type ActionsModule = { updateBooking: (previous: FormState, formData: FormData) => Promise<FormState> };

const session = vi.hoisted(() => ({
  user: null as null | { id: string; role: 'barber' | 'admin' },
  client: null as unknown,
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
  notFound: () => {
    throw Object.assign(new Error('NEXT_NOT_FOUND'), { digest: 'NEXT_NOT_FOUND' });
  },
}));
vi.mock('@/lib/auth/current-user', () => {
  const current = () =>
    session.user && { id: session.user.id, role: session.user.role, isBlocked: false, profileComplete: true };
  return {
    getCurrentUser: async () => current(),
    loadCurrentUser: async () => current(),
    requireRole: async (allowed: readonly string[]) => {
      const user = current();
      if (!user || !allowed.includes(user.role)) {
        throw Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/admin;307;' });
      }
      return user;
    },
  };
});
vi.mock('@/lib/db/server', () => ({ createClient: async () => session.client }));

const KEYS = {
  NEXT_PUBLIC_SUPABASE_URL: 'API_URL',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'ANON_KEY',
  SUPABASE_SERVICE_ROLE_KEY: 'SERVICE_ROLE_KEY',
} as const;
function loadEnv(): void {
  if (Object.keys(KEYS).every((k) => process.env[k])) return;
  const status = execSync('npx supabase status -o env', { encoding: 'utf8', timeout: 90_000 });
  const vars = new Map<string, string>();
  for (const line of status.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim());
    if (m) vars.set(m[1], m[2]);
  }
  for (const [target, source] of Object.entries(KEYS)) {
    const value = vars.get(source);
    if (value) process.env[target] = value;
  }
}
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Ora di Roma in gennaio (UTC+1) come istante ISO UTC. */
const at = (date: string, time: string): string => new Date(`${date}T${time}:00+01:00`).toISOString();
const ms = (value: string): number => new Date(value).getTime();

/**
 * Hook eseguito una sola volta subito prima del PATCH su bookings dell'admin: simula uno
 * spostamento concorrente fra la lettura e la scrittura di updateBooking.
 */
const beforeBookingPatch = { hook: null as null | (() => Promise<void>) };

const ctx = {
  svc: null as unknown as SupabaseClient,
  serviceId: '',
  a: '', // barbiere A
  b: '', // barbiere B
  userId: '',
  admin: null as unknown as SupabaseClient,
};
let setupError: unknown = null;

const must = <T>(result: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  if (result.data === null) throw new Error(`${what}: nessun dato`);
  return result.data;
};

async function setup(): Promise<void> {
  loadEnv();
  for (const k of Object.keys(KEYS)) {
    if (!process.env[k]) throw new Error(`${k} mancante: avvia Supabase (npx supabase start)`);
  }
  ctx.svc = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, noSession);

  const settings = must(await ctx.svc.from('shop_settings').select('timezone').single(), 'impostazioni') as { timezone: string };
  if (settings.timezone !== 'Europe/Rome') throw new Error(`timezone del negozio inattesa: ${settings.timezone}`);

  const service = must(
    await ctx.svc
      .from('services')
      .insert({ name: `F8I Taglio ${tag}`, duration_min: 30, price_cents: 2000, is_active: true })
      .select('id')
      .single(),
    'servizio',
  ) as { id: string };
  ctx.serviceId = service.id;

  const email = `f8i-admin-${tag}@qa.test`;
  const password = `F8i-${tag}-password`;
  const created = await ctx.svc.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`createUser: ${created.error?.message}`);
  ctx.userId = created.data.user.id;
  must(
    await ctx.svc.from('profiles').update({ role: 'admin', full_name: `F8I Admin ${tag}` }).eq('id', ctx.userId).select('id'),
    'profilo',
  );
  // fetch dell'admin con l'hook dello spostamento concorrente
  const adminFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method === 'PATCH' && url.includes('/rest/v1/bookings') && beforeBookingPatch.hook) {
      const hook = beforeBookingPatch.hook;
      beforeBookingPatch.hook = null;
      await hook();
    }
    return fetch(input, init);
  };
  ctx.admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    ...noSession,
    global: { fetch: adminFetch },
  });
  const signIn = await ctx.admin.auth.signInWithPassword({ email, password });
  if (signIn.error) throw new Error(`login: ${signIn.error.message}`);

  const barbers = must(
    await ctx.svc
      .from('barbers')
      .insert([
        { display_name: `F8I A ${tag}`, is_active: true },
        { display_name: `F8I B ${tag}`, is_active: true },
      ])
      .select('id, display_name'),
    'barbieri',
  ) as Array<{ id: string; display_name: string }>;
  ctx.a = barbers.find((b) => b.display_name.startsWith('F8I A'))!.id;
  ctx.b = barbers.find((b) => b.display_name.startsWith('F8I B'))!.id;
  must(
    await ctx.svc
      .from('barber_services')
      .insert([ctx.a, ctx.b].map((barber_id) => ({ barber_id, service_id: ctx.serviceId })))
      .select('barber_id'),
    'abilitazioni',
  );
  // 09:00–13:00 e 15:00–19:00 ogni giorno: gli orari usati non generano avvisi.
  const hours = [ctx.a, ctx.b].flatMap((barber_id) =>
    [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => [
      { barber_id, weekday, start_time: '09:00', end_time: '13:00' },
      { barber_id, weekday, start_time: '15:00', end_time: '19:00' },
    ]),
  );
  must(await ctx.svc.from('working_hours').insert(hours).select('id'), 'orari');
}

beforeAll(async () => {
  try {
    await setup();
  } catch (error) {
    setupError = error;
  }
}, 180_000);

// Ambiente mancante: ogni test fallisce (non viene saltato)
beforeEach(() => {
  if (setupError) throw setupError;
  beforeBookingPatch.hook = null;
  session.user = { id: ctx.userId, role: 'admin' };
  session.client = ctx.admin;
});

afterAll(async () => {
  if (!ctx.svc) return;
  if (ctx.serviceId) await ctx.svc.from('bookings').delete().eq('service_id', ctx.serviceId);
  const barbers = [ctx.a, ctx.b].filter(Boolean);
  if (barbers.length > 0) await ctx.svc.from('barbers').delete().in('id', barbers);
  if (ctx.serviceId) await ctx.svc.from('services').delete().eq('id', ctx.serviceId);
  if (ctx.userId) await ctx.svc.auth.admin.deleteUser(ctx.userId);
}, 120_000);

// ---------------------------------------------------------------------------
// Utilità
// ---------------------------------------------------------------------------
type Saved = { barber_id: string; starts_at: string; price_cents: number; duration_min: number; status: string };

async function book(barberId: string, startsAt: string): Promise<string> {
  const row = must(
    await ctx.svc
      .from('bookings')
      .insert({
        guest_name: `F8I Ospite ${tag}`,
        guest_phone: '+390300008900',
        barber_id: barberId,
        service_id: ctx.serviceId,
        starts_at: startsAt,
        status: 'confirmed',
        source: 'manual',
      })
      .select('id')
      .single(),
    'prenotazione',
  ) as { id: string };
  return row.id;
}

async function saved(id: string): Promise<Saved> {
  return must(
    await ctx.svc.from('bookings').select('barber_id, starts_at, price_cents, duration_min, status').eq('id', id).single(),
    'lettura',
  ) as Saved;
}

/** Spostamento fatto da un'altra sessione (service role: nessun controllo sulla posizione). */
async function moveElsewhere(id: string, values: { startsAt: string; barberId?: string }): Promise<void> {
  must(
    await ctx.svc
      .from('bookings')
      .update({ starts_at: values.startsAt, ...(values.barberId ? { barber_id: values.barberId } : {}) })
      .eq('id', id)
      .select('id'),
    'spostamento concorrente',
  );
}

const form = (values: Record<string, string>): FormData => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

async function submit(values: Record<string, string>): Promise<FormState> {
  const { updateBooking } = (await import('@/lib/calendar/actions')) as unknown as ActionsModule;
  return updateBooking({ status: 'idle' }, form(values));
}

/** Modulo di modifica come lo invia la pagina aperta sulla posizione `date` `time` di `barberId`. */
const editForm = (
  id: string,
  barberId: string,
  date: string,
  time: string,
  changes: Record<string, string> = {},
): Record<string, string> => ({
  id,
  barberId,
  serviceId: ctx.serviceId,
  date,
  time,
  durationMin: '30',
  price: '20,00',
  expectedBarberId: barberId,
  expectedStartsAt: at(date, time),
  ...changes,
});

// ---------------------------------------------------------------------------
// Casi
// ---------------------------------------------------------------------------
describe('updateBooking: posizione attesa (fetta 8i, audit punto 5, SPEC §6.3)', () => {
  test('caso normale: posizione attesa uguale a quella salvata → saved, nuovo orario e prezzo salvati', async () => {
    const id = await book(ctx.a, at('2046-02-05', '10:00'));
    const result = await submit(editForm(id, ctx.a, '2046-02-05', '10:00', { time: '11:00', price: '25,00' }));

    expect(result).toEqual({ status: 'saved' });
    const row = await saved(id);
    expect(ms(row.starts_at)).toBe(ms(at('2046-02-05', '11:00')));
    expect(row.price_cents).toBe(2500);
    expect(row.barber_id).toBe(ctx.a);
  });

  test('spostata ad altra ora dopo l\'apertura del modulo → stale con i valori inviati, riga invariata', async () => {
    const id = await book(ctx.a, at('2046-02-06', '10:00'));
    // L'admin ha aperto il dettaglio alle 10:00; nel frattempo un'altra sessione sposta alle 11:00.
    const values = editForm(id, ctx.a, '2046-02-06', '10:00', { price: '99,00' });
    await moveElsewhere(id, { startsAt: at('2046-02-06', '11:00') });

    const result = await submit(values);

    expect(result.status).toBe('stale');
    expect(result.values).toMatchObject({ id, price: '99,00' });
    const row = await saved(id);
    expect(ms(row.starts_at)).toBe(ms(at('2046-02-06', '11:00')));
    expect(row.price_cents).toBe(2000);
    expect(row.barber_id).toBe(ctx.a);
  });

  test('spostata ad altro barbiere dopo l\'apertura del modulo → stale, riga invariata', async () => {
    const id = await book(ctx.a, at('2046-02-07', '10:00'));
    const values = editForm(id, ctx.a, '2046-02-07', '10:00', { price: '99,00' });
    await moveElsewhere(id, { startsAt: at('2046-02-07', '10:00'), barberId: ctx.b });

    const result = await submit(values);

    expect(result.status).toBe('stale');
    const row = await saved(id);
    expect(row.barber_id).toBe(ctx.b);
    expect(ms(row.starts_at)).toBe(ms(at('2046-02-07', '10:00')));
    expect(row.price_cents).toBe(2000);
  });

  test('stesso istante con offset diverso ("…T09:00:00Z" contro "…T10:00:00+01:00") → non stale, prezzo salvato', async () => {
    const id = await book(ctx.a, at('2046-02-08', '10:00'));
    const values = editForm(id, ctx.a, '2046-02-08', '10:00', {
      price: '30,00',
      expectedStartsAt: '2046-02-08T10:00:00+01:00',
    });
    // Il database restituisce lo stesso istante in UTC: le stringhe differiscono, gli istanti no.
    expect(ms(values.expectedStartsAt)).toBe(ms('2046-02-08T09:00:00Z'));

    const result = await submit(values);

    expect(result).toEqual({ status: 'saved' });
    const row = await saved(id);
    expect(row.price_cents).toBe(3000);
    expect(ms(row.starts_at)).toBe(ms(at('2046-02-08', '10:00')));
  });

  test('stato cambiato nel frattempo, posizione uguale → non stale (conta solo la posizione)', async () => {
    const id = await book(ctx.a, at('2046-02-09', '10:00'));
    const values = editForm(id, ctx.a, '2046-02-09', '10:00', { price: '15,00' });
    must(
      await ctx.svc.from('bookings').update({ status: 'cancelled_by_shop' }).eq('id', id).select('id'),
      'cambio di stato',
    );

    const result = await submit(values);

    expect(result).toEqual({ status: 'saved' });
    const row = await saved(id);
    expect(row.status).toBe('cancelled_by_shop');
    expect(row.price_cents).toBe(1500);
  });

  test('spostata fra la lettura e la scrittura → l\'update filtra sulla posizione letta: stale, non forbidden, riga invariata', async () => {
    const id = await book(ctx.a, at('2046-02-10', '10:00'));
    const values = editForm(id, ctx.a, '2046-02-10', '10:00', { price: '99,00' });
    // Lo spostamento concorrente avviene dopo che updateBooking ha letto la riga, subito prima del suo PATCH.
    let moved = false;
    beforeBookingPatch.hook = async () => {
      await moveElsewhere(id, { startsAt: at('2046-02-10', '11:00') });
      moved = true;
    };

    const result = await submit(values);

    expect(moved, 'updateBooking non ha inviato un PATCH su bookings').toBe(true);
    expect(result.status).toBe('stale');
    const row = await saved(id);
    expect(ms(row.starts_at)).toBe(ms(at('2046-02-10', '11:00')));
    expect(row.price_cents).toBe(2000);
  });

  test('senza posizione attesa → invalid, nulla salvato', async () => {
    const id = await book(ctx.a, at('2046-02-11', '10:00'));
    const withoutExpected = editForm(id, ctx.a, '2046-02-11', '10:00', { price: '99,00' });
    delete withoutExpected.expectedBarberId;
    delete withoutExpected.expectedStartsAt;

    const result = await submit(withoutExpected);

    expect(result.status).toBe('invalid');
    expect((await saved(id)).price_cents).toBe(2000);
  });
});
