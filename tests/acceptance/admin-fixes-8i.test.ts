// Test di accettazione – FETTA 8i, punti 8 e 9 dell'audit (docs/audit/2026-10-30-ponytail.md),
// SPEC §11 riga 8i: la nota interna non si perde in silenzio, nessun barbiere doppio a un nuovo invio.
// Decisioni approvate dall'utente (fetta 8i):
// B) createManualBooking: se l'insert in booking_staff_notes fallisce, redirect a
//    `${bookingDetailPath(id)}?creata=1&nota=errore`; costante NOTE_ERROR_PARAM = 'nota' in
//    src/lib/calendar/paths.ts. Il dettaglio con nota=errore mostra
//    it.admin.calendar.detail.createdNoteFailed (role="alert") al posto di "Prenotazione creata".
// C) saveBarber: su una scheda NUOVA, se il salvataggio dei servizi abilitati fallisce, redirect
//    comunque a `/admin/barbieri/<id>?servizi=errore`; sulla modifica resta { status: 'error' }.
//    La scheda con servizi=errore mostra it.admin.barbers.servicesNotSaved (role="alert").
//
// Interfacce attese:
//   src/lib/calendar/paths.ts: NOTE_ERROR_PARAM = 'nota' (accanto a CREATED_PARAM = 'creata')
//   src/lib/calendar/actions.ts: createManualBooking(previous, formData) (invariata nella firma)
//   src/lib/admin/barber-actions.ts: saveBarber(previous, formData) (invariata nella firma)
//   src/i18n/it.ts: it.admin.calendar.detail.createdNoteFailed, it.admin.barbers.servicesNotSaved
//
// Database finto in memoria (stile barber-photo.test.ts): requireRole con l'admin, client
// Supabase che risponde per tabella e registra insert e redirect. Impostazioni e avvisi del
// calendario (getCalendarSettings, slotWarnings) sono sostituiti: qui non sono oggetto del test.
// Le pagine con gli avvisi sono verificate in tests/e2e/admin-fixes-8i.spec.ts.
// Non modificare durante l'implementazione (CLAUDE.md – Flusso di lavoro).

import { beforeEach, describe, expect, test, vi } from 'vitest';

type CalendarFormState = { status: string };
type BarberFormState = { status: string; futureBookings?: number | null };
type CalendarActions = {
  createManualBooking: (previous: CalendarFormState, formData: FormData) => Promise<CalendarFormState>;
};
type BarberActions = { saveBarber: (previous: BarberFormState, formData: FormData) => Promise<BarberFormState> };
type PathsModule = { NOTE_ERROR_PARAM?: unknown; CREATED_PARAM?: unknown };
type ItModule = { it: Record<string, unknown> };

const load = async <T>(specifier: string): Promise<T> => (await import(/* @vite-ignore */ specifier)) as T;

const NEW_BOOKING = 'bd000000-0000-4000-8000-0000000008a1';
const NEW_BARBER = 'b0000000-0000-4000-8000-0000000008a1';
const EXISTING_BARBER = 'b0000000-0000-4000-8000-000000000002';
const BARBER = 'b0000000-0000-4000-8000-000000000001';
const SERVICE = '50000000-0000-4000-8000-000000000001';

type DbError = { code: string; message: string };

const fake = vi.hoisted(() => ({
  /** Eventi in ordine: `insert:<tabella>`, `update:<tabella>`, `redirect:<url>`. */
  log: [] as string[],
  inserts: [] as Array<{ table: string; payload: unknown }>,
  failStaffNote: false,
  failBarberServices: false,
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  revalidatePath: () => undefined,
  revalidateTag: () => undefined,
  updateTag: () => undefined,
  refresh: () => undefined,
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined, delete: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock('next/navigation', () => {
  const leave = (kind: string) => (to?: string) => {
    fake.log.push(`redirect:${to ?? kind}`);
    throw Object.assign(new Error(`NEXT_${kind}`), { digest: `NEXT_${kind};replace;${to ?? ''};307;` });
  };
  return {
    redirect: leave('REDIRECT'),
    permanentRedirect: leave('REDIRECT'),
    notFound: leave('NOT_FOUND'),
    forbidden: leave('FORBIDDEN'),
    unauthorized: leave('UNAUTHORIZED'),
  };
});
vi.mock('@/lib/auth/current-user', () => {
  const user = { id: 'a0000000-0000-4000-8000-000000000001', role: 'admin', isBlocked: false, profileComplete: true };
  return {
    getCurrentUser: async () => user,
    loadCurrentUser: async () => user,
    requireRole: async (allowed: readonly string[]) => {
      if (!allowed.includes(user.role)) throw new Error('requireRole: ruolo non ammesso');
      return user;
    },
  };
});
vi.mock('@/lib/calendar/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCalendarSettings: async () => ({ timezone: 'Europe/Rome', granularityMin: 15 }),
  slotWarnings: async () => [],
}));
vi.mock('@/lib/db/server', () => ({ createClient: async () => fakeClient() }));
vi.mock('@/lib/db/admin', () => ({
  createAdminClient: () => {
    throw new Error('la service role non va usata');
  },
}));

// ---------------------------------------------------------------------------
// Client finto: risposte per tabella e azione
// ---------------------------------------------------------------------------
type Result = { data: unknown; error: DbError | null };

const respond = (table: string, action: string, payload: unknown): Result => {
  if (action === 'insert') {
    fake.log.push(`insert:${table}`);
    fake.inserts.push({ table, payload });
    if (table === 'bookings') return { data: [{ id: NEW_BOOKING }], error: null };
    if (table === 'barbers') return { data: [{ id: NEW_BARBER }], error: null };
    if (table === 'booking_staff_notes' && fake.failStaffNote) {
      return { data: null, error: { code: '42501', message: 'new row violates row-level security policy' } };
    }
    if (table === 'barber_services' && fake.failBarberServices) {
      return {
        data: null,
        error: { code: '23503', message: 'insert or update on table "barber_services" violates foreign key constraint' },
      };
    }
    return { data: [], error: null };
  }
  if (action === 'update') {
    fake.log.push(`update:${table}`);
    if (table === 'barbers') return { data: [{ id: EXISTING_BARBER }], error: null };
    return { data: [], error: null };
  }
  if (action === 'delete') return { data: [], error: null };
  // select
  if (table === 'services') return { data: [{ id: SERVICE, duration_min: 30, is_active: true }], error: null };
  if (table === 'barbers') return { data: [{ id: BARBER, is_active: true }], error: null };
  if (table === 'shop_settings') return { data: [{ timezone: 'Europe/Rome', slot_granularity_min: 15 }], error: null };
  return { data: [], error: null };
};

const builder = (table: string): unknown => {
  let action = 'select';
  let payload: unknown;
  const run = (): Result => respond(table, action, payload);
  const self: Record<string, unknown> = {};
  const chain = (fn?: (...args: unknown[]) => void) => (...args: unknown[]) => {
    fn?.(...args);
    return self;
  };
  Object.assign(self, {
    select: chain(),
    insert: chain((values) => {
      action = 'insert';
      payload = values;
    }),
    upsert: chain((values) => {
      action = 'insert';
      payload = values;
    }),
    update: chain((values) => {
      action = 'update';
      payload = values;
    }),
    delete: chain(() => {
      action = 'delete';
    }),
    eq: chain(),
    neq: chain(),
    in: chain(),
    is: chain(),
    gt: chain(),
    gte: chain(),
    lt: chain(),
    lte: chain(),
    order: chain(),
    limit: chain(),
    single: async () => {
      const result = run();
      if (result.error) return result;
      const rows = result.data as unknown[];
      return rows.length === 1
        ? { data: rows[0], error: null }
        : { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
    },
    maybeSingle: async () => {
      const result = run();
      if (result.error) return result;
      return { data: (result.data as unknown[])[0] ?? null, error: null };
    },
    then: (onFulfilled: (value: Result) => unknown, onRejected?: (reason: unknown) => unknown) =>
      Promise.resolve().then(run).then(onFulfilled, onRejected),
  });
  return self;
};

function fakeClient(): unknown {
  return {
    from: (table: string) => builder(table),
    rpc: async (name: string) => ({ data: null, error: { code: 'PGRST202', message: `function ${name} not found` } }),
  };
}

beforeEach(() => {
  fake.log = [];
  fake.inserts = [];
  fake.failStaffNote = false;
  fake.failBarberServices = false;
});

const IDLE = { status: 'idle' } as const;
const redirects = (): string[] =>
  fake.log.filter((event) => event.startsWith('redirect:')).map((event) => event.slice('redirect:'.length));
const inserts = (table: string): number => fake.inserts.filter((insert) => insert.table === table).length;

/** Esegue un'azione che deve finire con un redirect; restituisce l'URL. */
async function expectRedirect(run: () => Promise<unknown>): Promise<URL> {
  let outcome: unknown;
  try {
    outcome = await run();
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('NEXT_REDIRECT')) throw error;
  }
  const targets = redirects();
  expect(targets, `nessun redirect; esito: ${JSON.stringify(outcome)}; eventi: ${fake.log.join(' → ')}`).toHaveLength(1);
  return new URL(targets[0] ?? '', 'http://localhost');
}

// ---------------------------------------------------------------------------
// B) Nota interna della prenotazione manuale (audit punto 8)
// ---------------------------------------------------------------------------
const manualForm = (staffNote: string): FormData => {
  const data = new FormData();
  data.set('barberId', BARBER);
  data.set('serviceId', SERVICE);
  data.set('date', '2046-03-07');
  data.set('time', '10:00');
  data.set('customerKind', 'guest');
  data.set('guestName', 'Ospite 8i');
  data.set('guestPhone', '333 123 4567');
  data.set('staffNote', staffNote);
  return data;
};

describe('createManualBooking: nota interna non salvata (fetta 8i, audit punto 8, SPEC §6.2)', () => {
  test('NOTE_ERROR_PARAM = "nota" in src/lib/calendar/paths.ts, accanto a CREATED_PARAM = "creata"', async () => {
    const paths = await load<PathsModule>('@/lib/calendar/paths');
    expect(paths.CREATED_PARAM).toBe('creata');
    expect(paths.NOTE_ERROR_PARAM).toBe('nota');
  });

  test('insert della nota fallito → redirect al dettaglio con creata=1 e nota=errore', async () => {
    fake.failStaffNote = true;
    const { createManualBooking } = await load<CalendarActions>('@/lib/calendar/actions');

    const url = await expectRedirect(() => createManualBooking(IDLE, manualForm('Cliente allergico al talco')));

    expect(inserts('bookings')).toBe(1);
    expect(inserts('booking_staff_notes')).toBe(1);
    expect(url.pathname).toBe(`/admin/calendario/${NEW_BOOKING}`);
    expect(url.searchParams.get('creata')).toBe('1');
    expect(url.searchParams.get('nota')).toBe('errore');
  });

  test('insert della nota riuscito → redirect con creata=1, senza nota=errore', async () => {
    const { createManualBooking } = await load<CalendarActions>('@/lib/calendar/actions');

    const url = await expectRedirect(() => createManualBooking(IDLE, manualForm('Cliente allergico al talco')));

    expect(inserts('booking_staff_notes')).toBe(1);
    expect(url.pathname).toBe(`/admin/calendario/${NEW_BOOKING}`);
    expect(url.searchParams.get('creata')).toBe('1');
    expect(url.searchParams.has('nota')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// C) Servizi abilitati di un barbiere nuovo (audit punto 9)
// ---------------------------------------------------------------------------
const barberForm = (id: string | null): FormData => {
  const data = new FormData();
  if (id) data.set('id', id);
  data.set('displayName', 'Barbiere 8i');
  data.set('bio', '');
  data.set('isActive', 'on');
  data.append('serviceIds', SERVICE);
  return data;
};

describe('saveBarber: servizi non salvati (fetta 8i, audit punto 9, SPEC §6.5)', () => {
  test('scheda nuova, servizi falliti → un solo insert in barbers e redirect a /admin/barbieri/<id>?servizi=errore', async () => {
    fake.failBarberServices = true;
    const { saveBarber } = await load<BarberActions>('@/lib/admin/barber-actions');

    const url = await expectRedirect(() => saveBarber(IDLE, barberForm(null)));

    expect(inserts('barbers')).toBe(1);
    expect(inserts('barber_services')).toBe(1);
    expect(url.pathname).toBe(`/admin/barbieri/${NEW_BARBER}`);
    expect(url.searchParams.get('servizi')).toBe('errore');
    expect([...url.searchParams.keys()]).toEqual(['servizi']);
  });

  test('scheda nuova, servizi salvati → redirect alla scheda senza parametri', async () => {
    const { saveBarber } = await load<BarberActions>('@/lib/admin/barber-actions');

    const url = await expectRedirect(() => saveBarber(IDLE, barberForm(null)));

    expect(inserts('barbers')).toBe(1);
    expect(url.pathname).toBe(`/admin/barbieri/${NEW_BARBER}`);
    expect(url.search).toBe('');
  });

  test('scheda esistente, servizi falliti → { status: "error" } come prima, nessun redirect né insert in barbers', async () => {
    fake.failBarberServices = true;
    const { saveBarber } = await load<BarberActions>('@/lib/admin/barber-actions');

    const result = await saveBarber(IDLE, barberForm(EXISTING_BARBER));

    expect(result.status).toBe('error');
    expect(redirects()).toEqual([]);
    expect(inserts('barbers')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Testi (decisioni B e C: testi approvati dall'utente)
// ---------------------------------------------------------------------------
describe('testi degli avvisi in src/i18n/it.ts (fetta 8i)', () => {
  const text = async (path: string): Promise<unknown> => {
    let node: unknown = (await load<ItModule>('@/i18n/it')).it;
    for (const key of path.split('.')) node = (node as Record<string, unknown> | undefined)?.[key];
    return node;
  };

  test('it.admin.calendar.detail.createdNoteFailed', async () => {
    expect(await text('admin.calendar.detail.createdNoteFailed')).toBe(
      'Prenotazione creata, ma la nota non è stata salvata: aggiungila qui sotto',
    );
  });

  test('it.admin.barbers.servicesNotSaved', async () => {
    expect(await text('admin.barbers.servicesNotSaved')).toBe(
      'Barbiere creato, ma i servizi abilitati non sono stati salvati: selezionali e salva di nuovo',
    );
  });
});
