// "Quando?" aperta con un caricamento completo (indirizzo diretto o ricarica): toccato un orario senza cambiare
// giorno, la cronologia (gesto indietro, freccia del browser) deve rimostrare "Quando?", non solo il suo
// indirizzo (correzione del 2026-12-29). Prima l'apertura cancellava lo stato di Next dalla voce della
// cronologia e il ritorno lasciava sullo schermo il riepilogo. booking-back-to-day.spec.ts non lo vede: lì si
// cambia giorno prima di toccare l'orario, e quel cambio rimette lo stato.
// Dati creati tramite l'admin demo (RLS attiva) e rimossi alla fine; cliente nuovo con email univoca.

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { adminApi, cleanup, createBarber, createService, expectPath, s, uniqueEmail, uniqueName } from './admin-helpers';
import { confirmHref, newestEmailId, waitForNewEmail } from './mailpit';
import { dayColumns, expectAtEdge, selectedDate, settle, whenRow } from './when-row-helpers';

test.use({ viewport: { width: 390, height: 844 } });

const WHEN_PATH = '/prenota/quando';
const SUMMARY_PATH = '/prenota/riepilogo';

const latestConfirmLink = async (request: APIRequestContext, to: string, previousId: string | null): Promise<string> => {
  const href = confirmHref(await waitForNewEmail(request, to, previousId));
  expect(href, "link /auth/confirm nell'email").toBeDefined();
  const url = new URL(href ?? 'http://invalid.invalid');
  return `${url.pathname}${url.search}`;
};

const signUpCustomer = async (page: Page): Promise<void> => {
  const email = uniqueEmail('cronologia');
  await page.goto('/accedi');
  const before = await newestEmailId(page.request, email);
  await page.getByLabel(s('auth.customerLogin.emailLabel')).fill(email);
  await page.getByRole('button', { name: s('auth.customerLogin.submit') }).click();
  await expect(page.getByText(s('auth.customerLogin.linkSent'))).toBeVisible();
  await page.goto(await latestConfirmLink(page.request, email, before));
  await page.locator('main form').getByRole('button', { name: s('auth.confirmLink.submit') }).click();
  await expectPath(page, '/profilo/completa');
  await page.getByLabel(s('auth.completeProfile.fullNameLabel')).fill(uniqueName('Cliente'));
  await page.getByLabel(s('auth.completeProfile.phoneLabel')).fill(`+39 333 ${Math.floor(1_000_000 + Math.random() * 8_999_999)}`);
  await page.getByLabel(s('auth.completeProfile.privacyConsentLabel')).check();
  await page.getByRole('button', { name: s('auth.completeProfile.submit') }).click();
  await expectPath(page, '/');
};

for (const opening of ['apertura diretta', 'ricarica'] as const) {
  test(`${opening} di "Quando?", orario dello stesso giorno: la cronologia rimostra "Quando?"`, async ({ page, request }) => {
    const api = await adminApi(request);
    const data = { services: [] as string[], barbers: [] as string[] };
    try {
      const serviceId = await createService(api, { name: uniqueName('Cronologia'), durationMin: 30, priceCents: 2000 });
      data.services.push(serviceId);
      const barberId = await createBarber(api, uniqueName('Alfa'), [serviceId]);
      data.barbers.push(barberId);
      await api.post(
        '/rest/v1/working_hours?select=id',
        [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ barber_id: barberId, weekday, start_time: '06:00', end_time: '23:00' })),
      );
      await signUpCustomer(page);

      await page.goto(`${WHEN_PATH}?servizio=${serviceId}`);
      await settle(page);
      if (opening === 'ricarica') {
        await page.reload();
        await settle(page);
      }
      const day = await selectedDate(page);
      const urlDay = () => new URL(page.url()).searchParams.get('giorno');
      expect(urlDay(), "giorno nell'indirizzo all'apertura").toBe(day);

      await dayColumns(page, day).first().getByRole('link').first().click();
      const confirm = page.getByRole('button', { name: s('booking.summary.confirm'), exact: true });
      await expect(confirm).toBeVisible();
      await expectPath(page, SUMMARY_PATH);

      await page.goBack();
      await expectPath(page, WHEN_PATH);
      expect(urlDay(), "giorno nell'indirizzo dopo il ritorno").toBe(day);
      await expect(whenRow(page), '"Quando?" di nuovo sullo schermo').toBeVisible();
      await expect(confirm, 'riepilogo non più sullo schermo').toHaveCount(0);
      expect(await selectedDate(page), 'giorno selezionato').toBe(day);
      await expectAtEdge(dayColumns(page, day).first(), 16, `colonna del ${day} al bordo sinistro`);
    } finally {
      await cleanup(api, data);
    }
  });
}
