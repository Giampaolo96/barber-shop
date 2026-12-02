// "Quando?" a 390×844: la colonna di un barbiere scorre in verticale senza barra di scorrimento
// (scrollbar-width none) e con altri orari sotto mostra la sfumatura in fondo, l'unico segnale che scorre.
// Dati creati tramite l'admin demo (RLS attiva) e rimossi alla fine; cliente nuovo con email univoca.

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { formatInTimeZone } from 'date-fns-tz';

import { adminApi, cleanup, createBarber, createService, expectPath, plusDays, s, uniqueEmail, uniqueName } from './admin-helpers';
import { confirmHref, newestEmailId, waitForNewEmail } from './mailpit';
import { whenColumn } from './when-row-helpers';

test.use({ viewport: { width: 390, height: 844 } });

const latestConfirmLink = async (request: APIRequestContext, to: string, previousId: string | null): Promise<string> => {
  const href = confirmHref(await waitForNewEmail(request, to, previousId));
  expect(href, "link /auth/confirm nell'email").toBeDefined();
  const url = new URL(href ?? 'http://invalid.invalid');
  return `${url.pathname}${url.search}`;
};

const signUpCustomer = async (page: Page): Promise<void> => {
  const email = uniqueEmail('scrollbar');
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

test('colonna senza barra di scorrimento verticale, con la sfumatura in fondo quando ci sono altri orari sotto', async ({
  page,
  request,
}) => {
  const api = await adminApi(request);
  const data = { services: [] as string[], barbers: [] as string[] };
  try {
    const serviceId = await createService(api, { name: uniqueName('Scrollbar'), durationMin: 30, priceCents: 2000 });
    data.services.push(serviceId);
    const name = uniqueName('Alfa');
    const barberId = await createBarber(api, name, [serviceId]);
    data.barbers.push(barberId);
    // 06:00–23:00 tutti i giorni: molti più orari di quanti ne stanno nella colonna.
    await api.post(
      '/rest/v1/working_hours?select=id',
      [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ barber_id: barberId, weekday, start_time: '06:00', end_time: '23:00' })),
    );
    await signUpCustomer(page);
    const day = plusDays(formatInTimeZone(new Date(), 'Europe/Rome', 'yyyy-MM-dd'), 1);
    await page.goto(`/prenota/quando?servizio=${serviceId}&giorno=${day}`);
    const column = whenColumn(page, name, day);
    await expect(column.getByRole('link').first()).toBeVisible();

    const state = () =>
      column.evaluate((section) => {
        const list = [...section.querySelectorAll<HTMLElement>('*')].find((el) => getComputedStyle(el).overflowY === 'auto');
        const fade = [...section.querySelectorAll<HTMLElement>('[aria-hidden="true"]')].find((el) =>
          getComputedStyle(el).backgroundImage.includes('gradient'),
        );
        return {
          scrollable: !!list && list.scrollHeight > list.clientHeight,
          scrollbarWidth: list ? getComputedStyle(list).scrollbarWidth : null,
          // Larghezza della barra classica (0 se nascosta o sovrapposta).
          gutter: list ? list.offsetWidth - list.clientWidth : null,
          fadeVisible: !!fade && fade.getBoundingClientRect().height > 0,
        };
      });

    await expect.poll(async () => (await state()).fadeVisible, 'sfumatura in fondo con altri orari sotto').toBe(true);
    const { scrollable, scrollbarWidth, gutter } = await state();
    expect(scrollable, 'la colonna scorre in verticale').toBe(true);
    expect(scrollbarWidth, 'scrollbar-width della colonna').toBe('none');
    expect(gutter, 'nessuno spazio occupato dalla barra').toBe(0);
  } finally {
    await cleanup(api, data);
  }
});
