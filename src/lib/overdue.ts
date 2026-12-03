/**
 * La vara del vencimiento: qué peldaños cuentan y con qué días base.
 *
 * Vive aparte de `insights.ts` porque lo necesitan también las preferencias del
 * usuario (`practice-storage.ts`), y `insights.ts` ya importa de allí el reloj
 * de días: dejarlo en el mismo sitio cerraba un ciclo de módulos y `DEFAULT_PREFS`
 * se evaluaba con la base a `undefined`.
 */

/**
 * **Los cuatro peldaños que se mantienen.** `learning` no entra: es el taller,
 * no el repertorio; una tune que aún se está aprendiendo no forma parte de la
 * base que hay que sostener, y mezclarla con las demás falsea el tamaño. El
 * backlog (`to_learn`) tampoco: no tiene intervalo que cumplir.
 */
export const MAINTENANCE_BANDS = ['shaky', 'playing_along', 'solo_ready', 'mastered'] as const;

export type MaintenanceStatus = (typeof MAINTENANCE_BANDS)[number];

/**
 * Días base por peldaño: el intervalo **absoluto**, en días, que una tune de
 * ese peldaño debería aguantar entre toques.
 *
 * **Cambio de vara (2026-12-03, #66).** Hasta hoy el intervalo se estiraba con
 * el tamaño de la biblioteca (`base × tamaño / 100`, decisión de 2026-11-21)
 * para que un repertorio grande no saliera con dos tercios vencidos. La medida
 * decía que el remedio tapaba otra cosa: con 378 tunes activas y objetivo 8 el
 * ciclo completo son 47 días, así que el intervalo se iba a 47–283 días, «vencida»
 * empezaba a los 94–567 días y en todo el repertorio había **una** vencida. El
 * generador de la lista se quedaba sin regla dura y ordenaba al azar, que es lo
 * que el dueño notó.
 *
 * El intervalo es una propiedad de la memoria, no de la capacidad: si el
 * repertorio no cabe en el tiempo disponible, la app lo dice con
 * `capacityLoad` (toques al día que exigen estos días base) en vez de estirar
 * los plazos hasta que nadie esté vencido. Los valores son del dueño y se editan
 * en «Overdue settings».
 */
export const DEFAULT_OVERDUE_BASE: Record<MaintenanceStatus, number> = {
  shaky: 14,
  playing_along: 21,
  solo_ready: 30,
  mastered: 60,
};

/** Límites de un parámetro base en la pantalla de ajustes. */
export const OVERDUE_BASE_MIN = 1;
export const OVERDUE_BASE_MAX = 365;

/** El intervalo en días de un peldaño. Ya no depende del tamaño del repertorio (#66). */
export function intervalDays(
  base: Record<MaintenanceStatus, number>,
  band: MaintenanceStatus,
): number {
  return Math.max(1, base[band]);
}

/** Copia normalizada de una base: números enteros y dentro de los límites. */
export function normalizeOverdueBase(
  value: unknown,
): Record<MaintenanceStatus, number> {
  const record = (value ?? {}) as Record<string, unknown>;
  const pick = (band: MaintenanceStatus): number => {
    const raw = record[band];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_OVERDUE_BASE[band];
    return Math.min(OVERDUE_BASE_MAX, Math.max(OVERDUE_BASE_MIN, Math.round(raw)));
  };
  return {
    shaky: pick('shaky'),
    playing_along: pick('playing_along'),
    solo_ready: pick('solo_ready'),
    mastered: pick('mastered'),
  };
}
