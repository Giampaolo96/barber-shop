// "Quando?" a 390×844: un orario toccato mentre la fila dei giorni si sta ancora fermando apre il riepilogo
// (correzione del 2026-12-28, vista in CI: la fila che si fermava riscriveva l'indirizzo con replaceState e
// Next annullava la navigazione appena partita). "Indietro" torna al giorno dell'orario toccato, sia dal link
// sia con la cronologia. Il riepilogo è rallentato, così la fila si ferma sempre a navigazione in corso.
// Dati creati tramite l'admin demo (RLS attiva) e rimossi alla fine; cliente nuovo con email univoca.

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { formatInTimeZone } from 'date-fns-tz';

import { adminApi, cleanup, createBarber, createService, expectPath, plusDays, s, uniqueEmail, uniqueName } from './admin-helpers';
import { confirmHref, newestEmailId, waitForNewEmail } from './mailpit';
import { dayColumns, daysStrip, expectAtEdge, scrollRow, selectedDate, settle, stripDays, whenRow } from './when-row-helpers';

test.use({ viewport: { width: 390, height: 844 } });

const TZ = 'Europe/Rome';
const WHEN_PATH = '/prenota/quando';
const SUMMARY_PATH = '/prenota/riepilogo';
const SUMMARY_DELAY_MS = 600;

const latestConfirmLink = async (request: APIRequestContext, to: string, previousId: string | null): Promise<string> => {
  const href = confirmHref(await waitForNewEmail(request, to, previousId));
  expect(href, "link /auth/confirm nell'email").toBeDefined();
  const url = new URL(href ?? 'http://invalid.invalid');
  return `${url.pathname}${url.search}`;
};

const signUpCustomer = async (page: Page): Promise<void> => {
  const email = uniqueEmail('tocco');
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

/** Servizio con un barbiere aperto tutti i giorni 06:00–23:00 e cliente già loggato in `page`. */
const setUp = async (page: Page, request: APIRequestContext) => {
  const api = await adminApi(request);
  const data = { services: [] as string[], barbers: [] as string[] };
  const serviceId = await createService(api, { name: uniqueName('Tocco'), durationMin: 30, priceCents: 2000 });
  data.services.push(serviceId);
  const barberId = await createBarber(api, uniqueName('Alfa'), [serviceId]);
  data.barbers.push(barberId);
  await api.post(
    '/rest/v1/working_hours?select=id',
    [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ barber_id: barberId, weekday, start_time: '06:00', end_time: '23:00' })),
  );
  await signUpCustomer(page);
  await page.route(
    (url) => url.pathname === SUMMARY_PATH,
    async (route) => {
      await new Promise((done) => setTimeout(done, SUMMARY_DELAY_MS));
      await route.continue().catch(() => {}); // navigazione annullata nel frattempo
    },
  );
  return { api, data, serviceId };
};

const urlDay = (page: Page): string | null => new URL(page.url()).searchParams.get('giorno');

/**
 * Apre "Quando?", tocca nella striscia un giorno almeno 3 giorni dopo e poi, con la fila ancora in movimento,
 * il secondo orario di quel giorno. Tocchi sulle coordinate: locator.click aspetterebbe la fila ferma.
 * Restituisce il giorno dell'orario toccato, o null se il tocco è arrivato a fila già ferma.
 */
const tryTapWhileMoving = async (page: Page, serviceId: string): Promise<string | null> => {
  await page.goto(`${WHEN_PATH}?servizio=${serviceId}`);
  await settle(page);
  const from = await selectedDate(page);
  const day = (await stripDays(page)).find((date) => date >= plusDays(from, 3)) ?? '';
  expect(day, 'un giorno selezionabile almeno 3 giorni dopo').not.toBe('');

  // Il clic sull'orario come lo riceve la pagina: orario toccato e indirizzo in quel momento.
  await page.evaluate(() => {
    const win = window as unknown as { slotTap?: { href: string; url: string } };
    delete win.slotTap;
    document.addEventListener(
      'click',
      (event) => {
        const link = (event.target as Element).closest<HTMLAnchorElement>('[data-when-columns] a[href*="inizio="]');
        if (link) win.slotTap = { href: link.href, url: window.location.href };
      },
      { capture: true },
    );
  });

  const dayLink = await daysStrip(page).locator(`a[data-day="${day}"]`).boundingBox();
  if (!dayLink) throw new Error(`giorno ${day} non visibile nella striscia`);
  await page.touchscreen.tap(dayLink.x + dayLink.width / 2, dayLink.y + dayLink.height / 2);

  // Punto vicino al bordo destro che la colonna avrà da ferma: ci passa sopra già negli ultimi ~60 px.
  const point = await page.evaluate(
    (date) =>
      new Promise<{ x: number; y: number }>((done) => {
        const tick = () => {
          const column = document.querySelector(`[data-when-columns] section[data-day="${date}"]`);
          const slot = column?.querySelectorAll('a[href*="inizio="]')[1]?.getBoundingClientRect();
          if (slot && slot.left < 16 + slot.width - 14) done({ x: 16 + slot.width - 8, y: slot.top + slot.height / 2 });
          else requestAnimationFrame(tick);
        };
        tick();
      }),
    day,
  );
  await page.touchscreen.tap(point.x, point.y);

  const tap = await page.evaluate(() => (window as unknown as { slotTap?: { href: string; url: string } }).slotTap);
  if (!tap) throw new Error('il tocco non è arrivato su un orario');
  // A fila in movimento l'indirizzo ha ancora il giorno di partenza.
  if (new URL(tap.url).searchParams.get('giorno') !== from) return null;
  const start = new Date(new URL(tap.href).searchParams.get('inizio') ?? '');
  expect(formatInTimeZone(start, TZ, 'yyyy-MM-dd'), "giorno dell'orario toccato").toBe(day);
  return day;
};

/** Il tocco dipende dai tempi della macchina: se arriva tardi si riprepara, perché non proverebbe nulla. */
const tapSlotWhileMoving = async (page: Page, serviceId: string): Promise<string> => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const day = await tryTapWhileMoving(page, serviceId);
    if (day) return day;
  }
  throw new Error('nessun tocco arrivato con la fila in movimento');
};

for (const way of ['link', 'history'] as const) {
  test(`orario toccato con la fila in movimento: si apre il riepilogo e indietro (${way}) torna a quel giorno`, async ({
    page,
    request,
  }) => {
    const { api, data, serviceId } = await setUp(page, request);
    try {
      const day = await tapSlotWhileMoving(page, serviceId);
      await expectPath(page, SUMMARY_PATH);

      if (way === 'link') await page.locator('main').getByRole('link', { name: s('booking.back'), exact: true }).click();
      else await page.goBack();
      await expectPath(page, WHEN_PATH);
      await expect.poll(() => urlDay(page), "giorno nell'indirizzo").toBe(day);
      await expect.poll(() => selectedDate(page), 'giorno selezionato').toBe(day);
      await expectAtEdge(dayColumns(page, day).first(), 16, `colonna del ${day} al bordo sinistro`);
    } finally {
      await cleanup(api, data);
    }
  });
}

test("riepilogo in arrivo: un nuovo tocco sulla fila riattiva l'indirizzo", async ({ page, request }) => {
  const { api, data, serviceId } = await setUp(page, request);
  try {
    // Riepilogo che non risponde: la pagina resta su "Quando?" finché non si tocca di nuovo la fila.
    await page.route((url) => url.pathname === SUMMARY_PATH, () => {});
    const day = await tapSlotWhileMoving(page, serviceId);
    await settle(page);
    expect(urlDay(page), "a fila ferma resta il giorno dell'orario toccato").toBe(day);

    // Tocco sull'intestazione di una colonna (non su un orario), poi la fila torna all'inizio.
    const row = await whenRow(page).boundingBox();
    if (!row) throw new Error('fila non visibile');
    await page.touchscreen.tap(row.x + 40, row.y + 20);
    await scrollRow(page, { left: 0 });
    const first = (await stripDays(page))[0] ?? '';
    await expect.poll(() => urlDay(page), "giorno nell'indirizzo dopo il nuovo tocco").toBe(first);
  } finally {
    await cleanup(api, data);
  }
});
