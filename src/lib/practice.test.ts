/**
 * Capa de datos de la práctica con el cliente de Supabase simulado.
 *
 * Desde #56 la unidad es la **tune y el día**: una fila de `pr_practice` con
 * `unique (user_id, repertoire_id, day)`. Aquí se prueban las reglas que se
 * juegan algo:
 *   · El **día** lo compone el cliente con `todayKeyFor`: un ensayo de las 23:30
 *     locales es del día en que se tocó, no del siguiente. Nunca `toISOString`.
 *   · El **upsert** del mismo día: marcar y luego valorar deja **una** fila y
 *     actualiza la valoración.
 *   · El **desmarcado** es una sola operación: borra la fila del día **y**
 *     recalcula la fecha. Si el recálculo falla después del borrado, el error
 *     tiene que decir que la marca se quitó y que la fecha puede estar movida.
 *
 * También se comprueba que el cliente no escribe `user_id` pero **sí** el instante real del ensayo
 * (`practiced_at`: la base no puede adivinarlo en una marca retroactiva), y que `quality` sigue siendo
 * opcional y el comentario se normaliza.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  /** Resultado del `upsert` de `pr_practice` (por defecto, una fila con id). */
  upsertResult: { data: { id: 'practice-1' }, error: null } as any,
  /** Cuerpos de cada `upsert`, en orden. */
  upsertBodies: [] as any[],
  /** Opciones de cada `upsert` (`onConflict`), en orden. */
  upsertOptions: [] as any[],
  /** Respuesta de `fetchDayMarks`. */
  marksResult: { data: null, error: null } as any,
  /** Respuesta de `fetchPracticeNotes`. */
  notesResult: { data: null, error: null } as any,
  notesFilters: [] as any[],
  notesOrder: null as any,
  marksSelect: '' as string,
  marksFilters: [] as any[],
  deleteResult: { error: null } as any,
  rpcResult: { error: null } as any,
  deletes: [] as Array<Record<string, string>>,
  rpcCalls: [] as Array<{ fn: string; args: any }>,
}));

vi.mock('./supabase', () => {
  /** Filtro de PostgREST: se anota y se sigue encadenando. */
  const filter = (log: (call: any) => void, call: any) => {
    log(call);
  };

  /**
   * Cadena de consulta: cada método devuelve la misma cadena y además es
   * `thenable`, así que `await cadena` funciona sin un `maybeSingle` explícito.
   */
  function chain(result: any, log?: (call: any) => void) {
    const self: any = {
      eq: (col: string, val: unknown) => {
        filter((call) => log?.(call), { method: 'eq', col, val });
        return self;
      },
      select: () => self,
      not: (column: string, operator: string, value: unknown) => {
        log?.({ method: 'not', column, operator, value });
        return self;
      },
      order: (column: string, options: unknown) => {
        log?.({ method: 'order', column, options });
        return self;
      },
      maybeSingle: async () => result,
      single: async () => result,
      then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject),
    };
    return self;
  }

  return {
    supabase: {
      from: (table: string) => {
        if (table !== 'pr_practice') {
          throw new Error(`unexpected table in this test: ${table}`);
        }
        return {
          upsert: (body: any, options?: any) => {
            h.upsertBodies.push(body);
            h.upsertOptions.push(options);
            return chain(h.upsertResult);
          },
          select: (columns: string) => {
            h.marksSelect = columns;
            // Las notas usan la misma cadena: se distingue por el `select`.
            if (columns.includes('comment')) {
              return chain(h.notesResult, (call) => h.notesFilters.push(call));
            }
            return chain(h.marksResult, (call) => h.marksFilters.push(call));
          },
          delete: () => {
            const record: Record<string, string> = {};
            const self: any = {
              eq: (col: string, val: string) => {
                record[col] = val;
                return self;
              },
              then: (resolve: any, reject: any) => {
                h.deletes.push({ ...record });
                return Promise.resolve(h.deleteResult).then(resolve, reject);
              },
            };
            return self;
          },
        };
      },
      rpc: async (fn: string, args: any) => {
        h.rpcCalls.push({ fn, args });
        return h.rpcResult;
      },
    },
  };
});

import {
  fetchDayMarks,
  fetchPracticeNotes,
  fetchSessionPlaces,
  recordSession,
  logPractice,
  markPracticeDay,
  practiceRowsForDay,
  recomputeLastPractice,
  registerPracticeDay,
  unmarkPractice,
} from './practice';
import { todayKeyFor } from './practice-storage';

beforeEach(() => {
  h.upsertResult = { data: { id: 'practice-1' }, error: null };
  h.upsertBodies = [];
  h.upsertOptions = [];
  h.marksResult = { data: null, error: null };
  h.marksSelect = '';
  h.marksFilters = [];
  h.notesResult = { data: null, error: null };
  h.notesFilters = [];
  h.notesOrder = null;
  h.deleteResult = { error: null };
  h.rpcResult = { error: null };
  h.deletes = [];
  h.rpcCalls = [];
});

describe('logPractice: la marca es la tune y el día', () => {
  it('hace upsert con el día local, el único que hace del día la unidad', async () => {
    await logPractice('row-a', { quality: 3, comment: '  hola  ' });

    expect(h.upsertBodies[0]).toEqual({
      repertoire_id: 'row-a',
      day: todayKeyFor(Date.now()),
      practiced_at: expect.any(String),
      quality: 3,
      comment: 'hola',
    });
    expect(h.upsertOptions[0]).toEqual({ onConflict: 'user_id,repertoire_id,day' });
    // El dueño lo pone la base; el instante no, porque en una marca retroactiva
    // el `now()` de la base sería el momento del alta y no el del ensayo.
    expect(h.upsertBodies[0].user_id).toBeUndefined();
    expect(h.upsertBodies[0].practiced_at).toBeDefined();
  });

  it('un ensayo de las 23:30 locales del día 10 es del día 10, no del 11', async () => {
    // La trampa: `new Date('2026-11-10')` y `toISOString().slice(0, 10)` leen
    // UTC, y en Madrid el día UTC ya cambió a las 23:00 locales.
    const lateNight = new Date(2026, 10, 10, 23, 30);
    await logPractice('row-a', { quality: null, comment: null }, { practicedAt: lateNight });

    expect(h.upsertBodies[0].day).toBe('2026-11-10');
    // Y el instante viaja entero: el día es para agrupar, el instante es el dato.
    expect(h.upsertBodies[0].practiced_at).toBe(lateNight.toISOString());
  });

  it('el mismo ensayo justo después de medianoche ya es del día siguiente', async () => {
    const afterMidnight = new Date(2026, 10, 11, 0, 30);
    await logPractice('row-a', { quality: null, comment: null }, { practicedAt: afterMidnight });

    expect(h.upsertBodies[0].day).toBe('2026-11-11');
  });

  it('valora con el instante recibido: `practicedAt` manda sobre el reloj', async () => {
    const at = new Date(2026, 10, 10, 9, 0);
    await logPractice('row-a', { quality: 4, comment: null }, { practicedAt: at });

    expect(h.upsertBodies[0].day).toBe(todayKeyFor(at.getTime()));
    expect(h.upsertBodies[0].quality).toBe(4);
  });

  it('manda el comentario en blanco como null y la calidad ausente como null', async () => {
    await logPractice('row-a', { quality: null, comment: '   ' });
    expect(h.upsertBodies[0].comment).toBeNull();
    expect(h.upsertBodies[0].quality).toBeNull();
  });

  it('devuelve el id de la fila que la base deja escrita', async () => {
    await expect(logPractice('row-a', { quality: 4, comment: null })).resolves.toBe('practice-1');
  });

  it('un error del upsert se lanza con el mensaje de la base', async () => {
    h.upsertResult = { data: null, error: { message: 'denied' } };

    await expect(logPractice('row-a', { quality: null, comment: null })).rejects.toThrow(
      'Could not save the practice: denied',
    );
  });

  it('si la base no devuelve id, se dice en vez de devolver vacío', async () => {
    h.upsertResult = { data: null, error: null };

    await expect(logPractice('row-a', { quality: null, comment: null })).rejects.toThrow(
      'The practice was saved but no id came back.',
    );
  });
});

describe('markPracticeDay: la tanda de la lista del día', () => {
  it('marca varias tunes de hoy en un solo viaje, sin valoración', async () => {
    const written = await markPracticeDay(['row-a', 'row-b']);

    expect(written).toBe(2);
    expect(h.upsertBodies).toHaveLength(1);
    expect(h.upsertBodies[0]).toEqual([
      { repertoire_id: 'row-a', day: todayKeyFor(Date.now()), practiced_at: expect.any(String) },
      { repertoire_id: 'row-b', day: todayKeyFor(Date.now()), practiced_at: expect.any(String) },
    ]);
    expect(h.upsertOptions[0]).toEqual({ onConflict: 'user_id,repertoire_id,day' });
    // Marcar no puntúa y no pisa lo que ya estuviera valorado: el cuerpo no
    // lleva `quality` ni `comment`, así que el `DO UPDATE` no los toca.
    expect(h.upsertBodies[0][0].quality).toBeUndefined();
    expect(h.upsertBodies[0][0].comment).toBeUndefined();
  });

  it('no repite un id en el cuerpo: el `ON CONFLICT` no puede tocar dos veces la misma fila', async () => {
    await markPracticeDay(['row-a', 'row-a', 'row-b']);

    expect(h.upsertBodies[0].map((row: any) => row.repertoire_id)).toEqual(['row-a', 'row-b']);
  });

  it('sin marcas no escribe nada', async () => {
    await expect(markPracticeDay([])).resolves.toBe(0);
    expect(h.upsertBodies).toEqual([]);
  });

  it('un error del upsert se lanza', async () => {
    h.upsertResult = { data: null, error: { message: 'nope' } };

    await expect(markPracticeDay(['row-a'])).rejects.toThrow(
      'Could not save the practice: nope',
    );
  });
});

describe('fetchDayMarks: lo marcado de un día', () => {
  it('lee las marcas del día, por día y sin adivinar fechas', async () => {
    h.marksResult = {
      data: [{ repertoire_id: 'row-a' }, { repertoire_id: 'row-b' }],
      error: null,
    };

    await expect(fetchDayMarks('2026-11-10')).resolves.toEqual(['row-a', 'row-b']);
    expect(h.marksSelect).toBe('repertoire_id');
    expect(h.marksFilters).toEqual([{ method: 'eq', col: 'day', val: '2026-11-10' }]);
  });

  it('un día sin marcas marca vacío y no revienta', async () => {
    h.marksResult = { data: [], error: null };
    await expect(fetchDayMarks('2026-11-10')).resolves.toEqual([]);

    h.marksResult = { data: null, error: null };
    await expect(fetchDayMarks('2026-11-10')).resolves.toEqual([]);
  });

  it('descarta filas sin id en vez de devolver huecos', async () => {
    h.marksResult = {
      data: [{ repertoire_id: 'row-a' }, { repertoire_id: null }, {}],
      error: null,
    };
    await expect(fetchDayMarks('2026-11-10')).resolves.toEqual(['row-a']);
  });

  it('el error de la consulta se lanza con contexto', async () => {
    h.marksResult = { data: null, error: { message: 'boom' } };
    await expect(fetchDayMarks('2026-11-10')).rejects.toThrow(
      'Could not load the practice marks: boom',
    );
  });
});

describe('recomputeLastPractice', () => {
  it('llama a la RPC nueva, la que lee marcas y no sesiones', async () => {
    await recomputeLastPractice('row-a');

    expect(h.rpcCalls).toEqual([
      { fn: 'pr_recompute_last_practice', args: { p_repertoire_id: 'row-a' } },
    ]);
  });

  it('el error de la RPC se lanza con contexto', async () => {
    h.rpcResult = { error: { message: 'function not found' } };
    await expect(recomputeLastPractice('row-a')).rejects.toThrow(
      'Could not recompute the practice date: function not found',
    );
  });
});

describe('practiceRowsForDay: la tanda pasada, con fecha (#58)', () => {
  it('compone una fila por tune con el mediodía LOCAL del día, no la medianoche UTC', () => {
    const rows = practiceRowsForDay('2026-11-12', ['a', 'b']);

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.repertoire_id)).toEqual(['a', 'b']);
    expect(rows.every((row) => row.day === '2026-11-12')).toBe(true);
    // Mediodía local: la hora es aproximada y así el instante cae dentro del
    // día en cualquier huso. `new Date('2026-11-12')` sería UTC medianoche.
    expect(rows[0].practiced_at).toBe(new Date(2026, 10, 12, 12, 0, 0, 0).toISOString());
    expect(rows[0].practiced_at).not.toBe(new Date('2026-11-12').toISOString());
  });

  it('deduplica los ids y conserva el orden de primera aparición', () => {
    const rows = practiceRowsForDay('2026-11-12', ['a', 'a', 'b']);

    expect(rows.map((row) => row.repertoire_id)).toEqual(['a', 'b']);
  });

  it('sin tunes no hay filas', () => {
    expect(practiceRowsForDay('2026-11-12', [])).toEqual([]);
  });

  it('un día ilegible se rechaza en vez de inventarse uno', () => {
    expect(() => practiceRowsForDay('12/11/2026', ['a'])).toThrow(
      'The practice day must be YYYY-MM-DD.',
    );
    expect(() => practiceRowsForDay('', ['a'])).toThrow('The practice day must be YYYY-MM-DD.');
  });
});

describe('registerPracticeDay: escribir la tanda en un solo viaje (#58)', () => {
  it('hace un único upsert con el conflicto del día y sin valoración', async () => {
    const written = await registerPracticeDay('2026-11-12', ['a', 'b']);

    expect(written).toBe(2);
    expect(h.upsertBodies).toHaveLength(1);
    expect(h.upsertBodies[0]).toEqual([
      {
        repertoire_id: 'a',
        day: '2026-11-12',
        practiced_at: new Date(2026, 10, 12, 12, 0, 0, 0).toISOString(),
      },
      {
        repertoire_id: 'b',
        day: '2026-11-12',
        practiced_at: new Date(2026, 10, 12, 12, 0, 0, 0).toISOString(),
      },
    ]);
    expect(h.upsertOptions[0]).toEqual({ onConflict: 'user_id,repertoire_id,day' });
    // El `DO UPDATE` no puede pisar una valoración puesta antes: el cuerpo no
    // lleva `quality` ni `comment`.
    expect(h.upsertBodies[0][0].quality).toBeUndefined();
    expect(h.upsertBodies[0][0].comment).toBeUndefined();
  });

  it('un error del upsert se lanza con el mismo texto que la marca del día', async () => {
    h.upsertResult = { data: null, error: { message: 'nope' } };

    await expect(registerPracticeDay('2026-11-12', ['a'])).rejects.toThrow(
      'Could not save the practice: nope',
    );
  });

  it('sin filas devuelve 0 y no toca la red', async () => {
    await expect(registerPracticeDay('2026-11-12', [])).resolves.toBe(0);
    expect(h.upsertBodies).toEqual([]);
  });
});

describe('unmarkPractice: quitar la marca de un día', () => {
  it('borra la fila de esa tune y ese día, y recalcula la fecha', async () => {
    await unmarkPractice('row-a', '2026-11-10');

    expect(h.deletes).toEqual([{ repertoire_id: 'row-a', day: '2026-11-10' }]);
    expect(h.rpcCalls).toEqual([
      { fn: 'pr_recompute_last_practice', args: { p_repertoire_id: 'row-a' } },
    ]);
  });

  it('borrar la marca más reciente puede mover la fecha atrás: el recálculo va después', async () => {
    await unmarkPractice('row-a', '2026-11-10');

    // Sin el recálculo el trigger —que solo avanza— dejaría la fecha en el día
    // borrado y la tune fuera del radar dos meses.
    expect(h.deletes).toHaveLength(1);
    expect(h.rpcCalls[0].fn).toBe('pr_recompute_last_practice');
  });

  it('si el borrado falla, no recalcula y lanza', async () => {
    h.deleteResult = { error: { message: 'denied' } };

    await expect(unmarkPractice('row-a', '2026-11-10')).rejects.toThrow(
      'Could not remove the mark: denied',
    );
    expect(h.rpcCalls).toEqual([]);
  });

  it('si el recálculo falla tras el borrado, el error lo dice y pide recargar', async () => {
    h.rpcResult = { error: { message: 'function not found' } };

    const failure = unmarkPractice('row-a', '2026-11-10');
    await expect(failure).rejects.toThrow(/The mark was removed/);
    await expect(failure).rejects.toThrow(/reload the page/);
    // El borrado sí ocurrió: la marca ya no está y la fecha puede estar movida.
    expect(h.deletes).toEqual([{ repertoire_id: 'row-a', day: '2026-11-10' }]);
  });
});

describe('fetchPracticeNotes: las notas para leerlas en las tunes (#69)', () => {
  it('pide solo las que tienen comentario y las devuelve de la más reciente a la más antigua', async () => {
    h.notesResult = {
      data: [
        { repertoire_id: 'row-a', day: '2026-12-01', comment: 'el B no sale' },
        { repertoire_id: 'row-a', day: '2026-11-20', comment: 'mejor en solitario' },
      ],
      error: null,
    };

    const notes = await fetchPracticeNotes();

    expect(notes).toEqual([
      { repertoireId: 'row-a', day: '2026-12-01', comment: 'el B no sale' },
      { repertoireId: 'row-a', day: '2026-11-20', comment: 'mejor en solitario' },
    ]);
    expect(h.notesFilters).toEqual(
      expect.arrayContaining([
        { method: 'not', column: 'comment', operator: 'is', value: null },
        { method: 'order', column: 'day', options: { ascending: false } },
      ]),
    );
  });

  it('con `repertoireId` filtra por la tune (la ficha)', async () => {
    h.notesResult = { data: [], error: null };
    await fetchPracticeNotes('row-a');
    expect(h.notesFilters).toContainEqual({ method: 'eq', col: 'repertoire_id', val: 'row-a' });
  });

  it('descarta filas sin los tres campos en vez de devolver huecos', async () => {
    h.notesResult = {
      data: [
        { repertoire_id: 'row-a', day: '2026-12-01', comment: 'ok' },
        { repertoire_id: null, day: '2026-12-01', comment: 'sin tune' },
        { repertoire_id: 'row-b', day: null, comment: 'sin día' },
        { repertoire_id: 'row-c', day: '2026-12-01', comment: null },
      ],
      error: null,
    };
    await expect(fetchPracticeNotes()).resolves.toEqual([
      { repertoireId: 'row-a', day: '2026-12-01', comment: 'ok' },
    ]);
  });
});

describe('recordSession: la sesión con día, sitio y desenlace (#69)', () => {
  it('escribe contexto de sesión, sitio, desenlace y nota, con el mediodía local', async () => {
    h.upsertResult = { data: [{ id: 'p-1' }, { id: 'p-2' }], error: null };

    const written = await recordSession({
      day: '2026-11-28',
      place: "  Ana's house  ",
      tunes: [
        { repertoireId: 'row-a', outcome: 'held', comment: '  ' },
        { repertoireId: 'row-b', outcome: 'broke', comment: 'toqué en G en vez de en D' },
      ],
    });

    expect(written).toBe(2);
    const body = h.upsertBodies[0] as any[];
    expect(body).toHaveLength(2);
    expect(body[0]).toMatchObject({
      repertoire_id: 'row-a',
      day: '2026-11-28',
      context: 'session',
      place: "Ana's house",
      outcome: 'held',
      comment: null,
    });
    expect(body[1].outcome).toBe('broke');
    expect(body[1].comment).toBe('toqué en G en vez de en D');
    // Mediodía local del día elegido, no medianoche UTC.
    expect(new Date(body[0].practiced_at).getHours()).toBe(12);
    // No se pisa una marca personal del mismo día: `ignoreDuplicates`.
    expect(h.upsertOptions[0]).toMatchObject({ ignoreDuplicates: true });
  });

  it('cuenta solo las filas que entraron, no las que se intentaron', async () => {
    h.upsertResult = { data: [{ id: 'p-1' }], error: null };
    const written = await recordSession({
      day: '2026-11-28',
      place: null,
      tunes: [
        { repertoireId: 'row-a', outcome: 'held', comment: null },
        { repertoireId: 'row-b', outcome: 'held', comment: null },
      ],
    });
    expect(written).toBe(1);
    expect((h.upsertBodies[0] as any[])[0].place).toBeNull();
  });

  it('sin tunes no escribe nada y no llama a la base', async () => {
    await expect(recordSession({ day: '2026-11-28', place: 'x', tunes: [] })).resolves.toBe(0);
    expect(h.upsertBodies).toHaveLength(0);
  });

  it('un día ilegible se rechaza en voz alta', async () => {
    await expect(
      recordSession({
        day: 'ayer',
        place: null,
        tunes: [{ repertoireId: 'row-a', outcome: 'held', comment: null }],
      }),
    ).rejects.toThrow(/YYYY-MM-DD/);
  });
});

describe('fetchSessionPlaces: los sitios ya usados (#69)', () => {
  it('deduplica sin distinguir mayúsculas, conserva el orden y no devuelve vacíos', async () => {
    h.marksResult = {
      data: [
        { place: "Ana's house" },
        { place: '  ' },
        { place: "ana's HOUSE" },
        { place: 'Tuesday session' },
        { place: null },
      ],
      error: null,
    };

    await expect(fetchSessionPlaces()).resolves.toEqual(["Ana's house", 'Tuesday session']);
  });

  it('sin sitios devuelve una lista vacía', async () => {
    h.marksResult = { data: null, error: null };
    await expect(fetchSessionPlaces()).resolves.toEqual([]);
  });
});
