// Percorsi del calendario dello staff. Sotto /admin/calendario: rotte aperte anche al barbiere
// (decideAccess).

export const CALENDAR_PATH = "/admin/calendario";
/** Parametro del dettaglio dopo la creazione di una manuale ("Prenotazione creata"). */
export const CREATED_PARAM = "creata";
/** Parametro del dettaglio quando la nota interna della manuale non si è salvata (valore "errore"). */
export const NOTE_ERROR_PARAM = "nota";

export const bookingDetailPath = (id: string): string => `${CALENDAR_PATH}/${id}`;

/** Nuova manuale precompilata (click su uno slot vuoto). */
export function newBookingPath(values: { barberId: string; date: string; time?: string }): string {
  const params = new URLSearchParams({ barbiere: values.barberId, data: values.date });
  if (values.time) params.set("ora", values.time);
  return `${CALENDAR_PATH}/nuova?${params.toString()}`;
}
