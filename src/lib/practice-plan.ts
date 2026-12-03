import { parseLocalDay } from './format';
import { MAINTENANCE_BANDS, type MaintenanceStatus } from './overdue';
import type { RepertoireRow } from './repertoire-model';

export interface PracticeCandidate {
  id: string;
  /** Solo peldaños de mantenimiento: el taller (`learning`), el backlog y las aparcadas no rotan aquí (#66). */
  status: MaintenanceStatus;
  addedAt: string;                 // ISO: un instante
  lastPracticedDay: string | null; // `YYYY-MM-DD` local, o null si nunca se ensayó
  rhythm: string | null;           // p. ej. 'Reel', 'Jig'
  favorite: boolean;
}

/**
 * Instante de referencia del candidato: su último ensayo —a medianoche **local**
 * del día, con `parseLocalDay`— y, si no hay, su alta.
 *
 * La fecha del ensayo es un día local, no una marca de tiempo: `Date.parse` la
 * leería como UTC medianoche y en Madrid movería el día una hora, que a las
 * 23:30 es el día de al lado. El alta sí es un instante y se lee tal cual.
 */
function lastTouchMs(candidate: PracticeCandidate): number {
  if (candidate.lastPracticedDay) return parseLocalDay(candidate.lastPracticedDay);
  return Date.parse(candidate.addedAt);
}

/** Días transcurridos desde el último toque (o el alta), con el día local. */
function daysSinceTouch(candidate: PracticeCandidate, nowMs: number): number {
  return Math.max(0, (nowMs - lastTouchMs(candidate)) / 86_400_000);
}

/**
 * A partir de qué urgencia una tune entra por la regla dura.
 *
 * **1, no 2** (#66): vencida es *pasarse del intervalo*, que es exactamente lo
 * que mide el panel de la home con los mismos días base. Antes el generador
 * esperaba al doble del intervalo mientras la home ya la contaba como vencida,
 * y las dos cifras se leían como una contradicción. Un umbral más alto solo
 * tiene sentido cuando el intervalo se estira con el tamaño, que ya no ocurre.
 */
export const OVERDUE_AT = 1;

/**
 * Peldaños que sirven para un hueco de descanso. `shaky` **no** entra (#46): una
 * tune con fragmentos que no salen no es descanso, es trabajo. `mastered` sí:
 * es el descanso por excelencia (#50).
 */
export const KNOWN_STATUSES: readonly MaintenanceStatus[] = [
  'playing_along',
  'solo_ready',
  'mastered',
];

/**
 * Cómo se compone y se ordena la lista.
 *
 * - `urgency`: el orden manda. Las plazas de trabajo van de más a menos urgente,
 *   con un jitter determinista de ±10 % que evita que dos listas seguidas sean
 *   idénticas sin romper el orden. Es el modo por defecto (#66).
 * - `shuffled`: el relleno es un muestreo ponderado por urgencia
 *   (Efraimidis–Spirakis), como antes de #66. Se conserva como opción por si el
 *   orden estricto se vuelve predecible; el bloque de vencidas sigue ordenado.
 */
export type PracticeOrder = 'urgency' | 'shuffled';

/** Cuánto se mueve la clave de orden en el modo `urgency` (±10 %). */
const JITTER = 0.1;

/**
 * Urgencia de una tune: días sin tocarla ÷ su intervalo.
 *
 * El intervalo es **absoluto por peldaño** (`base`), no `factor × (activas ÷
 * objetivo)`: el cociente metía la capacidad dentro de la memoria, y con 370
 * tunes el intervalo se iba a 47–283 días, así que nada llegaba nunca a vencido
 * y la lista se volvía un sorteo (#66).
 */
export function urgencyOf(
  candidate: PracticeCandidate,
  base: Record<MaintenanceStatus, number>,
  nowMs: number,
  recentIds?: ReadonlySet<string>,
): number {
  const interval = Math.max(1, base[candidate.status]);
  let urgency = daysSinceTouch(candidate, nowMs) / interval;

  if (recentIds?.has(candidate.id)) {
    urgency *= 0.5;
  }
  if (candidate.favorite) {
    urgency *= 1.4;
  }

  return urgency;
}

export interface BuildOptions {
  seed: number;
  nowMs: number;
  dailyTarget: number;
  /** Días base por peldaño: el intervalo que hay que cumplir. */
  base: Record<MaintenanceStatus, number>;
  recentIds?: ReadonlySet<string>;
  maxConsecutiveRhythm?: number;  // default 3
  knownThreshold?: number;        // default 8
  order?: PracticeOrder;          // default 'urgency'
}

export type PracticeReason = 'overdue' | 'rest' | 'fill';

export interface PracticeEntry {
  candidate: PracticeCandidate;
  urgency: number;
  reason: PracticeReason;
}

export interface PracticeList {
  entries: PracticeEntry[];
  overflow: number;               // vencidas que no cupieron; 0 si desborda
}

/**
 * Carga que exigen los intervalos configurados, frente a la capacidad declarada.
 *
 * Es la pieza que sustituye al cociente escondido (#66): el intervalo ya no se
 * estira para que la lista quepa, así que la app puede decir en voz alta cuántos
 * toques al día harían falta. Si `requiredPerDay` supera el objetivo, el
 * repertorio no cabe en el tiempo que hay — y eso es una decisión del dueño
 * (subir los días base, ampliar el objetivo o recortar repertorio), no un
 * detalle de la fórmula.
 */
export interface CapacityLoad {
  size: number;
  requiredPerDay: number;
  dailyTarget: number;
  overCapacity: boolean;
}

export function capacityLoad(
  candidates: readonly PracticeCandidate[],
  base: Record<MaintenanceStatus, number>,
  dailyTarget: number,
): CapacityLoad {
  const perBand: Partial<Record<MaintenanceStatus, number>> = {};
  for (const candidate of candidates) {
    perBand[candidate.status] = (perBand[candidate.status] ?? 0) + 1;
  }

  let required = 0;
  for (const band of MAINTENANCE_BANDS) {
    const count = perBand[band] ?? 0;
    if (count === 0) continue;
    required += count / Math.max(1, base[band]);
  }

  return {
    size: candidates.length,
    requiredPerDay: required,
    dailyTarget,
    overCapacity: required > dailyTarget,
  };
}

/** Comparación por code unit: NO localeCompare (depende de la ICU y rompe el determinismo
 *  entre Node y navegador; la lista del día debe ser idéntica en ambos). */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function hashSeed(userId: string, dateKey: string): number {
  const str = userId + dateKey;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0; // Convert to 32bit integer
  }
  return hash >>> 0; // Convert to uint32
}

export function mulberry32(seed: number): () => number {
  // seed 0 es punto fijo del mezclador (devolvería 0 siempre): se sustituye por una constante.
  let s = (seed >>> 0) || 0x9e3779b9;
  return function() {
    s = Math.imul(s ^ (s >>> 16), 0x21f0aaad);
    s = Math.imul(s ^ (s >>> 15), 0x735a2d97);
    s = (s ^ (s >>> 15)) >>> 0;
    return s / 4294967296;
  };
}

/**
 * ¿Se puede añadir este ritmo sin encadenar `maxConsecutive` iguales?
 *
 * Se evalúa contra lo ya elegido; si todos los que quedan comparten el ritmo, se
 * permite (mejor una racha que una lista corta).
 */
function rhythmFits(
  entries: readonly PracticeEntry[],
  candidate: PracticeCandidate,
  remaining: readonly PracticeCandidate[],
  maxConsecutive: number,
): boolean {
  const rhythm = candidate.rhythm?.toLowerCase();
  if (!rhythm || entries.length < maxConsecutive) return true;

  const last = entries.slice(-maxConsecutive).map((entry) => entry.candidate.rhythm?.toLowerCase());
  if (last.length < maxConsecutive) return true;
  if (!last.every((value) => value === rhythm)) return true;

  return !remaining.some((other) => other.id !== candidate.id && other.rhythm?.toLowerCase() !== rhythm);
}

export function buildPracticeList(
  candidates: readonly PracticeCandidate[],
  opts: BuildOptions,
): PracticeList {
  const {
    seed,
    nowMs,
    dailyTarget,
    base,
    recentIds,
    maxConsecutiveRhythm = 3,
    knownThreshold = 8,
    order = 'urgency',
  } = opts;

  // 1. Determinismo: Sort by ID
  const sortedCandidates = [...candidates].sort((a, b) => byCodeUnit(a.id, b.id));
  const rng = mulberry32(seed);

  // Urgencias y clave de orden. El jitter se sortea **una vez por candidato y en
  // orden de id**, para que el resultado no dependa del orden de entrada.
  const candidatesWithUrgency = sortedCandidates.map(c => {
    const urgency = urgencyOf(c, base, nowMs, recentIds);
    return {
      candidate: c,
      urgency,
      key: urgency * (1 - JITTER + 2 * JITTER * rng()),
    };
  });

  // 2. Vencidas: pasado el intervalo, por urgencia descendente.
  const overdue = candidatesWithUrgency
    .filter(item => item.urgency > OVERDUE_AT)
    .sort((a, b) => {
      if (b.urgency !== a.urgency) return b.urgency - a.urgency;
      if (a.candidate.favorite !== b.candidate.favorite) return a.candidate.favorite ? -1 : 1;
      return byCodeUnit(a.candidate.id, b.candidate.id);
    });

  // 3. Si las vencidas no caben, la lista es el cupo de las más urgentes y el
  //    resto espera. No se cuela nada de relleno: con buena parte del repertorio
  //    fuera de plazo, un hueco de descanso sería una tomadura de pelo.
  if (overdue.length >= dailyTarget) {
    const entries: PracticeEntry[] = [];
    const chosenIds = new Set<string>();
    const remainingOverdue = overdue.map(item => item.candidate);

    const addOverdue = (allowSameRhythm: boolean) => {
      for (const item of overdue) {
        if (entries.length >= dailyTarget) return;
        if (chosenIds.has(item.candidate.id)) continue;
        if (!allowSameRhythm && !rhythmFits(entries, item.candidate, remainingOverdue, maxConsecutiveRhythm)) continue;
        entries.push({ candidate: item.candidate, urgency: item.urgency, reason: 'overdue' });
        chosenIds.add(item.candidate.id);
      }
    };

    addOverdue(false);
    // La diversificación no puede dejar huecos: si no llegó al cupo, se rellena
    // aceptando la racha que sea.
    if (entries.length < dailyTarget) addOverdue(true);

    return { entries, overflow: overdue.length - entries.length };
  }

  // 4. Construcción normal: vencidas primero, luego relleno con descansos.
  const entries: PracticeEntry[] = [];
  const chosenIds = new Set<string>();

  for (const item of overdue) {
    entries.push({
      candidate: item.candidate,
      urgency: item.urgency,
      reason: 'overdue',
    });
    chosenIds.add(item.candidate.id);
  }

  const remainingCandidates = () => sortedCandidates.filter(c => !chosenIds.has(c.id));

  // Fill up to dailyTarget
  while (entries.length < dailyTarget) {
    const pos = entries.length + 1;

    // Check if this is a 'rest' position
    let isRestPos = false;
    if (pos === 4) {
      isRestPos = true;
    } else if (pos % 4 === 0) {
      const knownCount = sortedCandidates.filter(c => KNOWN_STATUSES.includes(c.status)).length;
      if (knownCount >= knownThreshold) {
        isRestPos = true;
      }
    }

    if (isRestPos) {
      // El descanso se ordena **por días sin tocar**, no por favorita: una
      // favorita de hoy no puede adelantar a una de veinte días. El corazón solo
      // desempata (#66).
      const knownCandidates = sortedCandidates
        .filter(c => KNOWN_STATUSES.includes(c.status) && !chosenIds.has(c.id))
        .sort((a, b) => {
          const aDays = daysSinceTouch(a, nowMs);
          const bDays = daysSinceTouch(b, nowMs);
          if (bDays !== aDays) return bDays - aDays;
          if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
          return byCodeUnit(a.id, b.id);
        });

      if (knownCandidates.length > 0) {
        const remaining = remainingCandidates();
        const found = knownCandidates.find(c => rhythmFits(entries, c, remaining, maxConsecutiveRhythm));
        if (found) {
          const urgency = urgencyOf(found, base, nowMs, recentIds);
          entries.push({ candidate: found, urgency, reason: 'rest' });
          chosenIds.add(found.id);
          continue;
        }
      }
    }

    const pool = candidatesWithUrgency.filter(item => !chosenIds.has(item.candidate.id));
    if (pool.length === 0) break;

    const remaining = remainingCandidates();
    const fits = pool.filter(item => rhythmFits(entries, item.candidate, remaining, maxConsecutiveRhythm));
    // La diversificación no puede vaciar la lista: si nadie encaja, manda el
    // orden del modo elegido.
    const candidatesPool = fits.length > 0 ? fits : pool;

    let found: { candidate: PracticeCandidate; urgency: number } | undefined;

    if (order === 'shuffled') {
      // Muestreo ponderado por urgencia (Efraimidis–Spirakis): variabilidad a
      // cambio de orden. Es el comportamiento anterior a #66, conservado como
      // opción.
      const scored = candidatesPool
        .map(item => ({ ...item, score: Math.pow(rng(), 1 / Math.max(1e-6, item.urgency)) }))
        .sort((a, b) => b.score - a.score);
      found = scored[0];
    } else {
      const ordered = [...candidatesPool].sort((a, b) => b.key - a.key || b.urgency - a.urgency);
      found = ordered[0];
    }

    if (!found) break;

    entries.push({
      candidate: found.candidate,
      urgency: found.urgency,
      reason: 'fill',
    });
    chosenIds.add(found.candidate.id);
  }

  return { entries, overflow: 0 };
}

/* ────────────────────────────────────────────────────────────────
 * Vista de la lista del día (#36): mapeos y umbrales.
 * Puro y con el instante inyectado: la ruta solo consume.
 * ──────────────────────────────────────────────────────────────── */

/**
 * Las filas del repertorio que entran en rotación, como candidatas del
 * generador.
 *
 * Tres reglas que no son obvias:
 *   · Las **aparcadas quedan fuera**: el cajón no es rotación. Si entraran, la
 *     lista del día propondría justo lo que el usuario ha apartado.
 *   · **`learning` queda fuera** (#66): es el taller, otro proceso, con su tope
 *     en `/learning`. Una tune a medio aprender no compite por los huecos de
 *     mantener vivo el repertorio — y su antigüedad, que puede ser de semanas,
 *     la colocaba la primera todos los días.
 *   · El ritmo es el **mostrado** (`custom_rhythm || tune.rhythm`), no el del
 *     catálogo: el generador diversifica por lo que el usuario ve en la fila, y
 *     un ritmo corregido a mano debe cortar la racha igual.
 *
 * Sin ritmo se devuelve `null` (no el guion de `displayRhythm`): `null` es «no
 * agrupa» para la diversificación, mientras que un guion sería un ritmo más y
 * acabaría formando rachas de tunes sin ritmo.
 */
export function toCandidates(rows: readonly RepertoireRow[]): PracticeCandidate[] {
  const candidates: PracticeCandidate[] = [];
  for (const row of rows) {
    if (row.shelved) continue;
    if (!(MAINTENANCE_BANDS as readonly string[]).includes(row.status)) continue;
    candidates.push({
      id: row.id,
      status: row.status as MaintenanceStatus,
      addedAt: row.added_at,
      lastPracticedDay: row.last_practiced_day,
      rhythm: row.custom_rhythm?.trim() || row.tune.rhythm || null,
      favorite: row.favorite,
    });
  }
  return candidates;
}

/**
 * Materializa una lista de ids contra las filas cargadas, **en el orden de los
 * ids**: es lo que hace que la lista congelada mande sobre el generador.
 *
 * Un id que ya no existe (la tune se borró entre ayer y hoy) se descarta sin
 * hueco; un id repetido se queda una sola vez, porque dos filas iguales en una
 * cola de trabajo solo confunden la posición.
 */
export function rowsByIds(
  rows: readonly RepertoireRow[],
  ids: readonly string[],
): RepertoireRow[] {
  const byId = new Map<string, RepertoireRow>();
  for (const row of rows) byId.set(row.id, row);

  const picked: RepertoireRow[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    const row = byId.get(id);
    if (!row) continue;
    seen.add(id);
    picked.push(row);
  }
  return picked;
}

/**
 * Proporción de favoritas a partir de la cual el bonus ×1,4 deja de
 * discriminar: si un tercio del repertorio activo es favorito, «favorita» ya no
 * separa nada y el aviso del pie lo dice. Es un umbral de lectura, no de
 * cálculo: el factor del generador no cambia.
 */
export const FAVORITE_SATURATION_THRESHOLD = 0.3;

export interface FavoriteSaturation {
  favoriteCount: number;
  /** Filas en rotación: las mismas que ve el generador, sin aparcadas. */
  activeCount: number;
  /** 0 con el repertorio vacío (no `NaN`). */
  ratio: number;
  /** Estrictamente por encima del umbral: el 30 % justo todavía discrimina. */
  overThreshold: boolean;
}

export function favoriteSaturation(rows: readonly RepertoireRow[]): FavoriteSaturation {
  let favoriteCount = 0;
  let activeCount = 0;
  for (const row of rows) {
    if (row.shelved) continue;
    activeCount += 1;
    if (row.favorite) favoriteCount += 1;
  }
  const ratio = activeCount === 0 ? 0 : favoriteCount / activeCount;
  return {
    favoriteCount,
    activeCount,
    ratio,
    overThreshold: ratio > FAVORITE_SATURATION_THRESHOLD,
  };
}
