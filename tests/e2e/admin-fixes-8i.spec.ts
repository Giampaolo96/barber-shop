// Test di accettazione – FETTA 8i (SPEC §11 riga 8i): correzioni dell'area admin dai punti 5, 8 e 9
// di docs/audit/2026-10-30-ponytail.md. Decisioni approvate dall'utente (fetta 8i):
// A) il modulo di modifica (EditBookingForm) invia come campi nascosti expectedBarberId ed
//    expectedStartsAt, la posizione letta all'apertura della pagina; se nel frattempo la
//    prenotazione è stata spostata, updateBooking risponde "stale" e il modulo mostra
//    it.admin.calendar.errors.stale; la prenotazione resta dov'è (SPEC §6.3).
// B) /admin/calendario/[id]?creata=1&nota=errore mostra it.admin.calendar.detail.createdNoteFailed
//    con role="alert", al posto di it.admin.calendar.detail.created (SPEC §6.2).
// C) un barbiere nuovo i cui servizi abilitati non si salvano porta comunque alla sua scheda,
//    /admin/barbieri/<id>?servizi=errore, con it.admin.barbers.servicesNotSaved (role="alert"):
//    nessun barbiere doppio (SPEC §6.5).
// I casi limite sono nei test Vitest (calendar-edit-stale-8i-db.test.ts, admin-fixes-8i.test.ts).
// Non modificare durante l'implementazione (CLAUDE.md – Flusso di lavoro).

import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

import {
  adminApi,
  cleanup,
  clearBookings,
  createBooking,
  DESKTOP,
  expectPath,
  field,
  instant,
  linkOrButton,
  loginAsAdmin,
  moveBookingViaApi,
  romeWinter,
  s,
  saveButton,
  SEED,
  testDate,
  uniqueName,
  type AdminApi,
} from './admin-helpers';

test.use({ viewport: DESKTOP });

type BookingRow = { id: string; barber_id: string; starts_at: string; price_cents: number };

const bookingRow = async (api: AdminApi, id: string): Promise<BookingRow | undefined> => {
  const rows = await api.get<BookingRow[]>(`/rest/v1/bookings?select=id,barber_id,starts_at,price_cents&id=eq.${id}`);
  return rows[0];
};

const alertWith = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text });

// SPEC §6.3 + audit punto 5 (decisione A)
test('modifica dopo uno spostamento fatto da un\'altra sessione → messaggio stale, la prenotazione resta all\'orario nuovo', async ({
  page,
}) => {
  const api = await adminApi(page.request);
  const date = testDate();
  await clearBookings(api, [SEED.luca], date);
  const id = await createBooking(api, { barberId: SEED.luca, serviceId: SEED.taglio, startsAt: romeWinter(date, '10:00') });
  try {
    const original = await bookingRow(api, id);
    expect(original?.price_cents).toBeGreaterThan(0);

    await loginAsAdmin(page);
    await page.goto(`/admin/calendario/${id}`);
    const form = page.getByRole('form', { name: s('admin.calendar.edit.title') });
    await expect(form).toBeVisible();

    // Un'altra sessione sposta la prenotazione mentre il dettaglio è aperto sulle 10:00.
    await moveBookingViaApi(api, id, { startsAt: romeWinter(date, '11:00') });

    await field(form, 'admin.calendar.edit.priceLabel').fill('99,00');
    await form.getByRole('button', { name: s('admin.calendar.edit.saveChanges'), exact: true }).click();

    await expect(alertWith(page, s('admin.calendar.errors.stale'))).toBeVisible();
    const after = await bookingRow(api, id);
    expect(instant(after?.starts_at ?? '')).toBe(instant(romeWinter(date, '11:00')));
    expect(after?.barber_id).toBe(SEED.luca);
    expect(after?.price_cents).toBe(original?.price_cents);
  } finally {
    await cleanup(api, { bookings: [id] });
  }
});

// SPEC §6.2 + audit punto 8 (decisione B)
test('dettaglio con creata=1&nota=errore → avviso createdNoteFailed al posto di "Prenotazione creata"', async ({ page }) => {
  const api = await adminApi(page.request);
  const date = testDate();
  await clearBookings(api, [SEED.luca], date);
  const id = await createBooking(api, { barberId: SEED.luca, serviceId: SEED.taglio, startsAt: romeWinter(date, '10:00') });
  try {
    await loginAsAdmin(page);
    await page.goto(`/admin/calendario/${id}?creata=1&nota=errore`);

    await expect(alertWith(page, s('admin.calendar.detail.createdNoteFailed'))).toBeVisible();
    await expect(page.getByText(s('admin.calendar.detail.created'), { exact: true })).toHaveCount(0);
  } finally {
    await cleanup(api, { bookings: [id] });
  }
});

// SPEC §6.5 + audit punto 9 (decisione C)
test('barbiere nuovo con servizi non salvabili → si arriva alla sua scheda con l\'avviso, un solo barbiere creato', async ({
  page,
}) => {
  const api = await adminApi(page.request);
  const name = uniqueName('Barbiere 8i');
  const findBarbers = () =>
    api.get<Array<{ id: string }>>(`/rest/v1/barbers?select=id&display_name=eq.${encodeURIComponent(name)}`);
  try {
    await loginAsAdmin(page);
    await page.goto('/admin/barbieri');
    await linkOrButton(page, s('admin.barbers.new')).click();
    await field(page, 'admin.barbers.displayNameLabel').fill(name);
    await page
      .getByRole('group', { name: s('admin.barbers.servicesLabel'), exact: true })
      .getByRole('checkbox', { name: 'Taglio', exact: true })
      .check();
    // Servizio inesistente: l'insert in barber_services viola la FK, dopo che la scheda è già creata.
    const missingService = randomUUID();
    await field(page, 'admin.barbers.displayNameLabel').evaluate((input, serviceId) => {
      const extra = document.createElement('input');
      extra.type = 'hidden';
      extra.name = 'serviceIds';
      extra.value = serviceId;
      (input as HTMLInputElement).form?.append(extra);
    }, missingService);
    await saveButton(page).click();

    await expect(page).toHaveURL(/\/admin\/barbieri\/[0-9a-f-]{36}\?servizi=errore$/);
    await expect(alertWith(page, s('admin.barbers.servicesNotSaved'))).toBeVisible();

    const created = await findBarbers();
    expect(created).toHaveLength(1);
    await expectPath(page, `/admin/barbieri/${created[0]?.id}`);
  } finally {
    const ids = (await findBarbers()).map((row) => row.id);
    if (ids.length > 0) await cleanup(api, { barbers: ids });
  }
});
