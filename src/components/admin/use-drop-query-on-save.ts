"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Dopo un salvataggio riuscito toglie dall'indirizzo la query con un avviso già risolto (review
 * fetta 8i: `?servizi=errore`, `?creata=1&nota=errore`), così l'avviso non torna. `state` fa
 * ripartire l'effetto a ogni nuovo esito dell'azione.
 */
export function useDropQueryOnSave(saved: boolean, state: unknown, param: string): void {
  const router = useRouter();
  useEffect(() => {
    if (!saved) return;
    const url = new URL(window.location.href);
    // Le pagine con questi avvisi non hanno altri parametri: si torna al solo percorso.
    if (url.searchParams.has(param)) router.replace(url.pathname, { scroll: false });
  }, [saved, state, param, router]);
}
