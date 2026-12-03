import { describe, it, expect } from 'vitest';
import type { RepertoireRow } from './repertoire-model';
import type { PracticeCandidate } from './practice-plan';
import { todayKeyFor } from './practice-storage';
import { DEFAULT_OVERDUE_BASE, MAINTENANCE_BANDS, intervalDays } from './overdue';
import {
  OVERDUE_AT,
  urgencyOf,
  buildPracticeList,
  capacityLoad,
  hashSeed,
  mulberry32,
  KNOWN_STATUSES,
  toCandidates,
  rowsByIds,
  favoriteSaturation,
  FAVORITE_SATURATION_THRESHOLD,
} from './practice-plan';

/**
 * Días base de las pruebas: números redondos, sin el `× tamaño / 100` que se
 * retiró en #66. Cada prueba que necesite otra vara pasa la suya.
 */
const BASE = { shaky: 10, playing_along: 20, solo_ready: 40, mastered: 80 };

describe('Practice Plan Model', () => {
  const nowMs = new Date('2026-10-31T10:00:00Z').getTime();
  /** Medianoche **local** del 31: los días salen enteros y las comparaciones cuadran. */
  const midnight = new Date(2026, 9, 31).getTime();
  /**
   * Medianoche local de un día de **invierno**. Hace falta para las cuentas que
   * exigen días exactos: del 21 al 31 de octubre cambia la hora y la diferencia
   * es 10 días y 1 hora, que basta para cruzar un umbral.
   */
  const winterMidnight = new Date(2026, 11, 15).getTime();
  const tenDaysAgo = new Date(nowMs - 10 * 86_400_000).toISOString();
  /**
   * Día local (`YYYY-MM-DD`) de hace `days` días: el candidato lleva el día del
   * último ensayo, no el instante. Se compone con `todayKeyFor` —nunca con
   * `toISOString().slice(0, 10)`, que a las 23:00 locales ya es el día siguiente.
   */
  const dayBefore = (days: number, from: number = nowMs) => todayKeyFor(from - days * 86_400_000);
  const tomorrow = dayBefore(-1);

  const mk = (id: string, over: Partial<PracticeCandidate> = {}): PracticeCandidate => ({
    id,
    status: 'shaky',
    addedAt: tenDaysAgo,
    lastPracticedDay: dayBefore(1),
    rhythm: 'Reel',
    favorite: false,
    ...over,
  });

  describe('intervalos por peldaño (#66)', () => {
    it('la vara son los cuatro peldaños de mantenimiento; el taller no tiene intervalo', () => {
      expect(Object.keys(DEFAULT_OVERDUE_BASE).sort()).toEqual([...MAINTENANCE_BANDS].sort());
      expect(Object.keys(DEFAULT_OVERDUE_BASE)).not.toContain('learning');
      expect(Object.keys(DEFAULT_OVERDUE_BASE)).not.toContain('to_learn');
    });

    it('el intervalo es el día base tal cual: ya no se escala por el tamaño', () => {
      // Con 4 y con 4000 tunes, un `shaky` aguanta los mismos 14 días (#66).
      expect(intervalDays(DEFAULT_OVERDUE_BASE, 'shaky')).toBe(DEFAULT_OVERDUE_BASE.shaky);
      expect(intervalDays(DEFAULT_OVERDUE_BASE, 'shaky')).toBe(14);
      expect(intervalDays({ ...DEFAULT_OVERDUE_BASE, mastered: 0 }, 'mastered')).toBe(1);
    });

    it('a igual antigüedad, mastered es menos urgente que cualquier peldaño de abajo', () => {
      const base = {
        id: 'x',
        addedAt: new Date(nowMs - 40 * 86_400_000).toISOString(),
        lastPracticedDay: dayBefore(30),
        rhythm: 'Reel',
        favorite: false,
      };
      const mastered = urgencyOf({ ...base, status: 'mastered' }, BASE, nowMs);
      for (const status of ['shaky', 'playing_along', 'solo_ready'] as const) {
        expect(mastered).toBeLessThan(urgencyOf({ ...base, status }, BASE, nowMs));
      }
    });
  });

  describe('urgencyOf', () => {
    it('cuenta desde el alta cuando la tune no se ha ensayado nunca', () => {
      const candidate = mk('1', { lastPracticedDay: null, addedAt: tenDaysAgo });
      const urgency = urgencyOf(candidate, BASE, nowMs);
      expect(urgency).toBeCloseTo(10 / BASE.shaky, 5);
      expect(urgency).not.toBe(Infinity);
      expect(urgency).not.toBeNaN();
    });

    it('aplica ×1,4 a las favoritas', () => {
      const c1 = mk('1', { lastPracticedDay: null });
      const c2 = { ...c1, id: '2', favorite: true };
      expect(urgencyOf(c2, BASE, nowMs)).toBeCloseTo(urgencyOf(c1, BASE, nowMs) * 1.4, 5);
    });

    it('aplica ×0,5 a lo que salió en la lista anterior', () => {
      const candidate = mk('1', { lastPracticedDay: null });
      const normal = urgencyOf(candidate, BASE, nowMs);
      const recent = urgencyOf(candidate, BASE, nowMs, new Set(['1']));
      expect(recent).toBeCloseTo(normal * 0.5, 5);
    });

    it('los días nunca son negativos si el día del ensayo está en el futuro', () => {
      expect(urgencyOf(mk('1', { lastPracticedDay: tomorrow }), BASE, nowMs)).toBe(0);
    });

    it('una tune de veinte días adelanta a una de cinco del mismo peldaño', () => {
      const old = mk('old', { lastPracticedDay: dayBefore(20) });
      const fresh = mk('fresh', { lastPracticedDay: dayBefore(5) });
      expect(urgencyOf(old, BASE, nowMs)).toBeGreaterThan(urgencyOf(fresh, BASE, nowMs));
    });

    it('cuenta los días desde la medianoche local: las 23:30 del día 10 son el día 10', () => {
      // Frontera del huso. En Madrid, `Date.parse('2026-11-10')` es medianoche
      // UTC = 01:00 local, así que leerlo como instante mueve la antigüedad una
      // hora y, cerca de medianoche, un día entero.
      const lateNight = new Date(2026, 10, 10, 23, 30).getTime();
      const candidate = mk('1', { lastPracticedDay: '2026-11-10' });
      const oneDay = { ...BASE, shaky: 1 }; // urgencia = días

      // 23:30 del 10: aún es el día en que se tocó (23,5 horas, no más).
      expect(urgencyOf(candidate, oneDay, lateNight)).toBeCloseTo(23.5 / 24, 5);
      // 00:30 del 11: el día 10 ya ha cumplido entero, no «casi».
      expect(urgencyOf(candidate, oneDay, lateNight + 3_600_000)).toBeGreaterThan(1);
    });
  });

  describe('buildPracticeList', () => {
    it('con la lista vacía no devuelve nada', () => {
      const result = buildPracticeList([], { seed: 123, nowMs, dailyTarget: 5, base: BASE });
      expect(result.entries).toEqual([]);
      expect(result.overflow).toBe(0);
    });

    it('desborda cuando las vencidas superan el cupo, y lo cuenta', () => {
      const candidates = Array.from({ length: 10 }, (_, i) =>
        mk(`id${i}`, { lastPracticedDay: dayBefore(30 + i) }),
      );
      const result = buildPracticeList(candidates, { seed: 123, nowMs, dailyTarget: 8, base: BASE });
      expect(result.entries).toHaveLength(8);
      expect(result.overflow).toBe(2);
      expect(result.entries.every((entry) => entry.reason === 'overdue')).toBe(true);
    });

    it('el umbral de vencida es pasarse del intervalo, no llegar justo', () => {
      // Medianoche local de invierno: 10 días son exactamente 10, y el intervalo
      // de `shaky` es 10. Justo en el límite no está vencida; un día más, sí.
      const onLimit = mk('a-on-limit', { lastPracticedDay: dayBefore(10, winterMidnight) });
      const pastIt = mk('b-past', { lastPracticedDay: dayBefore(11, winterMidnight) });
      const filler = Array.from({ length: 6 }, (_, i) =>
        mk(`z${i}`, { lastPracticedDay: dayBefore(1, winterMidnight) }),
      );

      const res = buildPracticeList(
        [...filler, onLimit, pastIt],
        { seed: 7, nowMs: winterMidnight, dailyTarget: 6, base: BASE },
      );
      expect(res.entries.find((e) => e.candidate.id === 'b-past')?.reason).toBe('overdue');
      expect(res.entries.find((e) => e.candidate.id === 'a-on-limit')?.reason).not.toBe('overdue');
      expect(OVERDUE_AT).toBe(1);
    });

    it('las plazas de trabajo van por urgencia: los veinte días salen antes que los de cinco', () => {
      // Nada vencido (base 100), así que todo entra por relleno: es justo el
      // caso en el que antes el orden era ruido (#66).
      const big = { ...BASE, shaky: 100 };
      const old = Array.from({ length: 4 }, (_, i) => mk(`old${i}`, { lastPracticedDay: dayBefore(20) }));
      const fresh = Array.from({ length: 4 }, (_, i) => mk(`new${i}`, { lastPracticedDay: dayBefore(5) }));

      const res = buildPracticeList([...fresh, ...old], { seed: 99, nowMs, dailyTarget: 4, base: big });
      expect(res.entries.map((e) => e.candidate.id).sort()).toEqual(['old0', 'old1', 'old2', 'old3']);
    });

    it('un playing_along de veinte días adelanta a un shaky de cinco: manda el intervalo', () => {
      const playing = mk('playing', { status: 'playing_along', lastPracticedDay: dayBefore(20, winterMidnight) });
      const shaky = mk('shaky', { lastPracticedDay: dayBefore(5, winterMidnight) });
      const res = buildPracticeList([shaky, playing], {
        seed: 1,
        nowMs: winterMidnight,
        dailyTarget: 1,
        base: { shaky: 14, playing_along: 20, solo_ready: 40, mastered: 80 },
      });
      // 20/20 = 1,0 (justo en el límite, no vencida) frente a 5/14 = 0,36.
      expect(res.entries[0].candidate.id).toBe('playing');
      expect(res.entries[0].reason).toBe('fill');
    });

    it('el hueco de descanso se ordena por días; la favorita solo desempata (#66)', () => {
      // Una favorita de un día no puede quitarle el descanso a una de dos
      // semanas: es exactamente el caso que se veía en producción.
      const favorite = mk('fav-today', { status: 'playing_along', lastPracticedDay: dayBefore(1), favorite: true });
      const stale = mk('stale', { status: 'playing_along', lastPracticedDay: dayBefore(15) });
      const others = Array.from({ length: 8 }, (_, i) =>
        mk(`s${i}`, { status: 'playing_along', lastPracticedDay: dayBefore(2) }),
      );
      const res = buildPracticeList(
        [favorite, stale, ...others],
        { seed: 5, nowMs, dailyTarget: 4, base: { ...BASE, playing_along: 100 }, knownThreshold: 8 },
      );
      expect(res.entries[3]?.reason).toBe('rest');
      expect(res.entries[3]?.candidate.id).not.toBe('fav-today');
    });

    it('los huecos de descanso son las posiciones 4 y 8, y solo cuando hay sabidas de sobra', () => {
      const known = Array.from({ length: 10 }, (_, i) =>
        mk(`k${String(i).padStart(2, '0')}`, { status: 'solo_ready', lastPracticedDay: dayBefore(1) }),
      );
      const work = Array.from({ length: 5 }, (_, i) => mk(`w${i}`, { lastPracticedDay: dayBefore(1) }));
      const res = buildPracticeList([...known, ...work], {
        seed: 123, nowMs, dailyTarget: 12, base: BASE, knownThreshold: 8,
      });
      expect(res.entries[3]?.reason).toBe('rest');
      expect([4, 5, 6].every((i) => res.entries[i]?.reason !== 'rest')).toBe(true);
      expect(res.entries[7]?.reason).toBe('rest');
    });

    it('sin sabidas suficientes solo hay descanso en la cuarta plaza', () => {
      const known = Array.from({ length: 3 }, (_, i) =>
        mk(`k${i}`, { status: 'solo_ready', lastPracticedDay: dayBefore(1) }),
      );
      const work = Array.from({ length: 12 }, (_, i) => mk(`w${i}`, { lastPracticedDay: dayBefore(1) }));
      const res = buildPracticeList([...known, ...work], {
        seed: 123, nowMs, dailyTarget: 12, base: BASE, knownThreshold: 8,
      });
      expect(res.entries[3]?.reason).toBe('rest');
      expect(res.entries[7]?.reason).not.toBe('rest');
    });

    it('la diversificación corta las rachas de ritmo', () => {
      const jigs = Array.from({ length: 6 }, (_, i) => mk(`j${i}`, { lastPracticedDay: dayBefore(2), rhythm: 'Jig' }));
      const reels = Array.from({ length: 6 }, (_, i) => mk(`r${i}`, { lastPracticedDay: dayBefore(1), rhythm: 'Reel' }));
      const res = buildPracticeList([...jigs, ...reels], {
        seed: 99, nowMs, dailyTarget: 8, base: BASE, maxConsecutiveRhythm: 3,
      });

      let run = 1;
      for (let i = 1; i < res.entries.length; i++) {
        const prev = res.entries[i - 1].candidate.rhythm?.toLowerCase();
        const curr = res.entries[i].candidate.rhythm?.toLowerCase();
        run = curr && curr === prev ? run + 1 : 1;
        expect(run).toBeLessThan(4);
      }
      expect(new Set(res.entries.map((e) => e.candidate.rhythm)).size).toBeGreaterThan(1);
    });

    it('es determinista con la misma semilla, en los dos modos', () => {
      const candidates = Array.from({ length: 20 }, (_, i) =>
        mk(`id${i}`, { rhythm: i % 2 === 0 ? 'Jig' : 'Reel', favorite: i % 3 === 0 }),
      );
      for (const order of ['urgency', 'shuffled'] as const) {
        const opts = { seed: 42, nowMs, dailyTarget: 10, base: BASE, order };
        expect(buildPracticeList(candidates, opts)).toEqual(buildPracticeList(candidates, opts));
      }
    });

    it('el orden de entrada no influye en el resultado, en los dos modos', () => {
      const candidates = Array.from({ length: 20 }, (_, i) =>
        mk(`id${String(i).padStart(2, '0')}`, {
          addedAt: new Date(nowMs - 10 * 86_400_000).toISOString(),
          rhythm: i % 2 === 0 ? 'Jig' : 'Reel',
          favorite: i % 3 === 0,
        }),
      );
      for (const order of ['urgency', 'shuffled'] as const) {
        const opts = { seed: 4242, nowMs, dailyTarget: 10, base: BASE, order };
        expect(buildPracticeList(candidates, opts)).toEqual(buildPracticeList([...candidates].reverse(), opts));
      }
    });

    it('el modo shuffled sigue llenando el cupo y no repite tunes', () => {
      const candidates = Array.from({ length: 30 }, (_, i) =>
        mk(`id${String(i).padStart(2, '0')}`, { lastPracticedDay: dayBefore(i % 9) }),
      );
      const res = buildPracticeList(candidates, {
        seed: 8, nowMs, dailyTarget: 8, base: BASE, order: 'shuffled',
      });
      expect(res.entries).toHaveLength(8);
      expect(new Set(res.entries.map((e) => e.candidate.id)).size).toBe(8);
    });
  });

  describe('capacityLoad (#66)', () => {
    it('suma los toques al día que exigen los intervalos de cada peldaño', () => {
      const candidates = [
        ...Array.from({ length: 3 }, (_, i) => mk(`s${i}`)),
        ...Array.from({ length: 2 }, (_, i) => mk(`p${i}`, { status: 'playing_along' })),
      ];
      // 3 / 10 + 2 / 20 = 0,4 toques al día.
      const load = capacityLoad(candidates, BASE, 1);
      expect(load.size).toBe(5);
      expect(load.requiredPerDay).toBeCloseTo(0.4, 6);
      expect(load.overCapacity).toBe(false);
    });

    it('avisa cuando el repertorio no cabe en el objetivo', () => {
      const candidates = Array.from({ length: 40 }, (_, i) => mk(`s${String(i).padStart(2, '0')}`));
      // 40 / 10 = 4 al día frente a un objetivo de 2.
      const load = capacityLoad(candidates, BASE, 2);
      expect(load.requiredPerDay).toBeCloseTo(4, 6);
      expect(load.overCapacity).toBe(true);
    });

    it('sin tunes no hay carga ni NaN', () => {
      expect(capacityLoad([], BASE, 8)).toEqual({
        size: 0, requiredPerDay: 0, dailyTarget: 8, overCapacity: false,
      });
    });
  });

  describe('Determinism helpers', () => {
    it('hashSeed is deterministic', () => {
      expect(hashSeed('user1', '2026-10-31')).toBe(hashSeed('user1', '2026-10-31'));
    });

    it('mulberry32 is deterministic', () => {
      const rng1 = mulberry32(123);
      const rng2 = mulberry32(123);
      for (let i = 0; i < 100; i++) {
        expect(rng1()).toBe(rng2());
      }
    });

    it('mulberry32 no degenera con semilla 0', () => {
      const rng = mulberry32(0);
      expect(new Set([rng(), rng(), rng(), rng()]).size).toBe(4);
    });
  });

  describe('el descanso admite sabidas y nunca el taller', () => {
    it('KNOWN_STATUSES son tres peldaños de mantenimiento', () => {
      expect(KNOWN_STATUSES).toContain('mastered');
      expect(KNOWN_STATUSES).not.toContain('shaky');
      expect(KNOWN_STATUSES).not.toContain('learning');
    });
  });
});

/* ── vista de la lista del día (#36) ────────────────────────────── */

/** Una fila de repertorio completa, con todo lo que la vista puede leer. */
function repertoireRow(overrides: Partial<RepertoireRow> & { id: string; rhythm?: string | null }): RepertoireRow {
  const { rhythm, ...rest } = overrides;
  return {
    status: 'shaky',
    shelved: false,
    favorite: false,
    rating: null,
    custom_title: null,
    custom_rhythm: null,
    custom_key: null,
    notes: null,
    added_at: '2026-09-01T10:00:00Z',
    last_practiced_day: null,
    tune: {
      id: `tune-${overrides.id}`,
      origin: 'thesession',
      origin_ref: '1',
      name: `Tune ${overrides.id}`,
      rhythm: rhythm === undefined ? 'Reel' : rhythm,
      meter: '4/4',
      key: 'D',
      abc: null,
    },
    image: null,
    practice_count: null,
    avg_quality: null,
    days_since_last_practice: null,
    ...rest,
  } as RepertoireRow;
}

describe('toCandidates (#36)', () => {
  it('deja fuera las aparcadas: el cajón no está en rotación', () => {
    const rows = [
      repertoireRow({ id: 'a' }),
      repertoireRow({ id: 'b', shelved: true }),
      repertoireRow({ id: 'c' }),
    ];

    expect(toCandidates(rows).map((candidate) => candidate.id)).toEqual(['a', 'c']);
  });

  it('deja fuera el backlog y el taller: ni lo no empezado ni lo que se aprende rotan aquí (#50, #66)', () => {
    const rows = [
      repertoireRow({ id: 'shaky' }),
      repertoireRow({ id: 'learning', status: 'learning' }),
      repertoireRow({ id: 'deseo', status: 'to_learn' }),
      repertoireRow({ id: 'mastered', status: 'mastered' }),
    ];

    expect(toCandidates(rows).map((candidate) => candidate.id)).toEqual(['shaky', 'mastered']);
  });

  it('una tune en el taller con meses de antigüedad tampoco entra (#66)', () => {
    const rows = [
      repertoireRow({ id: 'taller', status: 'learning', last_practiced_day: '2026-01-05' }),
      repertoireRow({ id: 'shaky' }),
    ];

    expect(toCandidates(rows).map((candidate) => candidate.id)).toEqual(['shaky']);
  });

  it('usa el ritmo personal, no el del catálogo', () => {
    const rows = [repertoireRow({ id: 'a', rhythm: 'Reel', custom_rhythm: 'Hornpipe' })];
    expect(toCandidates(rows)[0].rhythm).toBe('Hornpipe');
  });

  it('cae al ritmo del catálogo cuando el personal está en blanco', () => {
    const rows = [repertoireRow({ id: 'a', rhythm: 'Jig', custom_rhythm: '   ' })];
    expect(toCandidates(rows)[0].rhythm).toBe('Jig');
  });

  it('sin ritmo de ningún tipo devuelve null (no agrupa), no el guion de la vista', () => {
    const rows = [repertoireRow({ id: 'a', rhythm: null })];
    const blank = repertoireRow({ id: 'b', rhythm: null, custom_rhythm: null });
    expect(toCandidates(rows)[0].rhythm).toBeNull();
    expect(toCandidates([blank])[0].rhythm).toBeNull();
  });

  it('copia lo que decide la urgencia: peldaño, alta, última práctica y favorita', () => {
    const rows = [
      repertoireRow({
        id: 'a',
        status: 'solo_ready',
        favorite: true,
        last_practiced_day: '2026-10-20',
      }),
    ];

    expect(toCandidates(rows)[0]).toEqual({
      id: 'a',
      status: 'solo_ready',
      addedAt: '2026-09-01T10:00:00Z',
      lastPracticedDay: '2026-10-20',
      rhythm: 'Reel',
      favorite: true,
    });
  });
});

describe('rowsByIds (#36)', () => {
  const rows = [
    repertoireRow({ id: 'a' }),
    repertoireRow({ id: 'b' }),
    repertoireRow({ id: 'c' }),
  ];

  it('conserva el orden de los ids, no el de las filas', () => {
    expect(rowsByIds(rows, ['c', 'a', 'b']).map((row) => row.id)).toEqual(['c', 'a', 'b']);
  });

  it('descarta los ids que ya no existen y no deja hueco', () => {
    expect(rowsByIds(rows, ['b', 'gone', 'a']).map((row) => row.id)).toEqual(['b', 'a']);
  });

  it('una lista vacía devuelve una lista vacía', () => {
    expect(rowsByIds(rows, [])).toEqual([]);
  });

  it('no inventa filas ni repite una id repetida', () => {
    const picked = rowsByIds(rows, ['a', 'a', 'b']);
    expect(picked.map((row) => row.id)).toEqual(['a', 'b']);
  });
});

describe('favoriteSaturation (#36)', () => {
  it('con el repertorio vacío no hay proporción ni aviso (0, no NaN)', () => {
    expect(favoriteSaturation([])).toEqual({
      favoriteCount: 0,
      activeCount: 0,
      ratio: 0,
      overThreshold: false,
    });
  });

  it('con el 30 % justo todavía discrimina: no avisa', () => {
    const rows = [
      repertoireRow({ id: 'a', favorite: true }),
      repertoireRow({ id: 'b', favorite: true }),
      repertoireRow({ id: 'c', favorite: true }),
      repertoireRow({ id: 'd' }),
      repertoireRow({ id: 'e' }),
      repertoireRow({ id: 'f' }),
      repertoireRow({ id: 'g' }),
      repertoireRow({ id: 'h' }),
      repertoireRow({ id: 'i' }),
      repertoireRow({ id: 'j' }),
    ];

    const saturation = favoriteSaturation(rows);
    expect(saturation.favoriteCount).toBe(3);
    expect(saturation.activeCount).toBe(10);
    expect(saturation.ratio).toBe(FAVORITE_SATURATION_THRESHOLD);
    expect(saturation.overThreshold).toBe(false);
  });

  it('por encima del umbral avisa', () => {
    const rows = [
      repertoireRow({ id: 'a', favorite: true }),
      repertoireRow({ id: 'b', favorite: true }),
      repertoireRow({ id: 'c', favorite: true }),
      repertoireRow({ id: 'd' }),
      repertoireRow({ id: 'e' }),
    ];

    const saturation = favoriteSaturation(rows);
    expect(saturation.ratio).toBeCloseTo(0.6, 5);
    expect(saturation.overThreshold).toBe(true);
  });

  it('las aparcadas no cuentan: no están en rotación', () => {
    const rows = [
      repertoireRow({ id: 'a', favorite: true }),
      repertoireRow({ id: 'b' }),
      repertoireRow({ id: 'c', favorite: true, shelved: true }),
      repertoireRow({ id: 'd', shelved: true }),
    ];

    const saturation = favoriteSaturation(rows);
    expect(saturation.favoriteCount).toBe(1);
    expect(saturation.activeCount).toBe(2);
    expect(saturation.ratio).toBe(0.5);
    expect(saturation.overThreshold).toBe(true);
  });
});
