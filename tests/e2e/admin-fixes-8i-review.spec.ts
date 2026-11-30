// Migliorie della review della fetta 8i (M1–M3, approvate dall'utente il 2026-11-30): un avviso
// sparisce quando il problema è risolto, e dopo "stale" il modulo di modifica mostra i dati nuovi.

import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

import {
  adminApi,
  cleanup,
  clearBookings,
  createBooking,
  DESKTOP,
  field,
  linkOrButton,
  loginAsAdmin,
  moveBookingViaApi,
  romeWinter,
  s,
  saveButton,
  SEED,
  testDate,
  uniqueName,
} from './admin-helpers';

test.use({ viewport: DESKTOP });

const alertWith = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text });

// M3
test('dopo "stale" il modulo di modifica mostra il nuovo orario e il prezzo salvato', async ({ page }) => {
  const api = await adminApi(page.request);
  const date = testDate();
  await clearBookings(api, [SEED.luca], date);
  const id = await createBooking(api, { barberId: SEED.luca, serviceId: SEED.taglio, startsAt: romeWinter(date, '10:00') });
  try {
    await loginAsAdmin(page);
    await page.goto(`/admin/calendario/${id}`);
    const form = page.getByRole('form', { name: s('admin.calendar.edit.title') });
    const price = field(form, 'admin.calendar.edit.priceLabel');
    const original = await price.inputValue();

    await moveBookingViaApi(api, id, { startsAt: romeWinter(date, '11:00') });
    await price.fill('99,00');
    await form.getByRole('button', { name: s('admin.calendar.edit.saveChanges'), exact: true }).click();

    await expect(alertWith(page, s('admin.calendar.errors.stale'))).toBeVisible();
    await expect(form.locator('input[name="time"]')).toHaveValue('11:00');
    await expect(price).toHaveValue(original);
  } finally {
    await cleanup(api, { bookings: [id] });
  }
});

// M2
test('l\'avviso della nota non salvata sparisce dopo aver salvato la nota', async ({ page }) => {
  const api = await adminApi(page.request);
  const date = testDate();
  await clearBookings(api, [SEED.luca], date);
  const id = await createBooking(api, { barberId: SEED.luca, serviceId: SEED.taglio, startsAt: romeWinter(date, '10:00') });
  try {
    await loginAsAdmin(page);
    await page.goto(`/admin/calendario/${id}?creata=1&nota=errore`);
    const alert = alertWith(page, s('admin.calendar.detail.createdNoteFailed'));
    await expect(alert).toBeVisible();

    await field(page, 'admin.calendar.detail.staffNoteTitle').fill('Nota reinserita');
    await page.getByRole('button', { name: s('admin.calendar.detail.saveNote'), exact: true }).click();

    await expect(alert).toHaveCount(0);
  } finally {
    await cleanup(api, { bookings: [id] });
  }
});

// M1
test('l\'avviso dei servizi non salvati sparisce dopo averli salvati di nuovo', async ({ page }) => {
  const api = await adminApi(page.request);
  const name = uniqueName('Barbiere 8i M1');
  const findBarbers = () =>
    api.get<Array<{ id: string }>>(`/rest/v1/barbers?select=id&display_name=eq.${encodeURIComponent(name)}`);
  const taglio = (scope: Page) =>
    scope
      .getByRole('group', { name: s('admin.barbers.servicesLabel'), exact: true })
      .getByRole('checkbox', { name: 'Taglio', exact: true });
  try {
    await loginAsAdmin(page);
    await page.goto('/admin/barbieri');
    await linkOrButton(page, s('admin.barbers.new')).click();
    await field(page, 'admin.barbers.displayNameLabel').fill(name);
    await taglio(page).check();
    await field(page, 'admin.barbers.displayNameLabel').evaluate((input, serviceId) => {
      const extra = document.createElement('input');
      extra.type = 'hidden';
      extra.name = 'serviceIds';
      extra.value = serviceId;
      (input as HTMLInputElement).form?.append(extra);
    }, randomUUID());
    await saveButton(page).click();
    const alert = alertWith(page, s('admin.barbers.servicesNotSaved'));
    await expect(alert).toBeVisible();

    await taglio(page).check();
    await saveButton(page).click();

    await expect(alert).toHaveCount(0);
  } finally {
    const ids = (await findBarbers()).map((row) => row.id);
    if (ids.length > 0) await cleanup(api, { barbers: ids });
  }
});

// Review veloce, punto 3: "stale" con dati del server identici (posizione attesa diversa da quella
// salvata, simulata alterando il campo nascosto) → il modulo torna ai dati salvati. Lo garantisce il
// reset dei campi che React 19 fa dopo un'azione del form (verificato: passa anche senza contatore).
test('dopo "stale" con dati del server invariati il modulo non mostra i valori digitati', async ({ page }) => {
  const api = await adminApi(page.request);
  const date = testDate();
  await clearBookings(api, [SEED.luca], date);
  const id = await createBooking(api, { barberId: SEED.luca, serviceId: SEED.taglio, startsAt: romeWinter(date, '10:00') });
  try {
    await loginAsAdmin(page);
    await page.goto(`/admin/calendario/${id}`);
    const form = page.getByRole('form', { name: s('admin.calendar.edit.title') });
    const price = field(form, 'admin.calendar.edit.priceLabel');
    const original = await price.inputValue();

    await form
      .locator('input[name="expectedStartsAt"]')
      .evaluate((input, value) => ((input as HTMLInputElement).value = value), romeWinter(date, '09:00'));
    await price.fill('99,00');
    await form.getByRole('button', { name: s('admin.calendar.edit.saveChanges'), exact: true }).click();

    await expect(alertWith(page, s('admin.calendar.errors.stale'))).toBeVisible();
    await expect(price).toHaveValue(original);
  } finally {
    await cleanup(api, { bookings: [id] });
  }
});

// Review veloce, punto 2: dopo il salvataggio della nota l'indirizzo perde ?creata=1&nota=errore,
// quindi l'avviso non torna nemmeno se la nota viene poi cancellata.
test('salvata la nota, l\'indirizzo perde nota=errore e l\'avviso non torna cancellandola', async ({ page }) => {
  const api = await adminApi(page.request);
  const date = testDate();
  await clearBookings(api, [SEED.luca], date);
  const id = await createBooking(api, { barberId: SEED.luca, serviceId: SEED.taglio, startsAt: romeWinter(date, '10:00') });
  try {
    await loginAsAdmin(page);
    await page.goto(`/admin/calendario/${id}?creata=1&nota=errore`);
    const note = field(page, 'admin.calendar.detail.staffNoteTitle');
    const save = page.getByRole('button', { name: s('admin.calendar.detail.saveNote'), exact: true });

    await note.fill('Nota reinserita');
    await save.click();
    await expect(page).toHaveURL(new RegExp(`/admin/calendario/${id}$`));

    await note.fill('');
    await save.click();
    await expect
      .poll(async () => (await api.get(`/rest/v1/booking_staff_notes?select=booking_id&booking_id=eq.${id}`)).length)
      .toBe(0);
    await page.reload();
    await expect(field(page, 'admin.calendar.detail.staffNoteTitle')).toHaveValue('');
    await expect(alertWith(page, s('admin.calendar.detail.createdNoteFailed'))).toHaveCount(0);
  } finally {
    await cleanup(api, { bookings: [id] });
  }
});

// Review veloce, punto 1: risalvata la scheda (anche senza servizi, scelta voluta) l'indirizzo
// perde ?servizi=errore e l'avviso sparisce.
test('risalvata la scheda senza servizi, l\'indirizzo perde servizi=errore e l\'avviso sparisce', async ({ page }) => {
  const api = await adminApi(page.request);
  const name = uniqueName('Barbiere 8i R1');
  const findBarbers = () =>
    api.get<Array<{ id: string }>>(`/rest/v1/barbers?select=id&display_name=eq.${encodeURIComponent(name)}`);
  try {
    await loginAsAdmin(page);
    await page.goto('/admin/barbieri');
    await linkOrButton(page, s('admin.barbers.new')).click();
    await field(page, 'admin.barbers.displayNameLabel').fill(name);
    await field(page, 'admin.barbers.displayNameLabel').evaluate((input, serviceId) => {
      const extra = document.createElement('input');
      extra.type = 'hidden';
      extra.name = 'serviceIds';
      extra.value = serviceId;
      (input as HTMLInputElement).form?.append(extra);
    }, randomUUID());
    await saveButton(page).click();
    const alert = alertWith(page, s('admin.barbers.servicesNotSaved'));
    await expect(alert).toBeVisible();

    await saveButton(page).click();

    await expect(page).toHaveURL(/\/admin\/barbieri\/[0-9a-f-]{36}$/);
    await expect(alert).toHaveCount(0);
  } finally {
    const ids = (await findBarbers()).map((row) => row.id);
    if (ids.length > 0) await cleanup(api, { barbers: ids });
  }
});
