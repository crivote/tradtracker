/**
 * Lo que comparten las tres pantallas de papel del repertorio: la home de la
 * biblioteca (`/`), el banco de trabajo (`/learning`) y el listado de un
 * peldaño (`/level/:band`).
 *
 * Las tres necesitan lo mismo —las filas, el instante de la vista, la recarga
 * silenciosa y los tres gestos que escriben— y ninguna necesita saber cómo se
 * carga. Sin este módulo, mover el banco de trabajo a su pantalla habría
 * triplicado cuarenta líneas de pintado optimista y recarga, y las tres copias
 * se habrían separado al primer arreglo.
 *
 * Lo que **no** vive aquí: qué se pinta y en qué orden. Eso es del modelo puro
 * (`repertoire-model.ts`) y de cada pantalla.
 */
import { createSignal, onCleanup, onMount, type Accessor } from 'solid-js';
import {
  displayTitle,
  fetchRepertoire,
  saveFavorite,
  saveStatus,
  type RepertoireRow,
  type TuneStatus,
} from './repertoire';
import { openPractice } from './practice-mark';
import { fetchPracticeNotes, type PracticeNote } from './practice';
import { REPERTOIRE_CHANGED } from './add-tune';

export interface RepertoireStore {
  rows: Accessor<RepertoireRow[]>;
  loading: Accessor<boolean>;
  error: Accessor<string | null>;
  /** Instante de la vista: los días de todas las filas hablan del mismo «hoy». */
  now: Accessor<number>;
  /** Id de la fila que está escribiendo (alta, peldaño, favorita). */
  busyId: Accessor<string | number | null>;
  /**
   * Las notas de ensayo de una tune, la más reciente primero (#69). Vacío si no
   * tiene ninguna. Se cargan con el repertorio y **no pueden tumbar la
   * pantalla**: si la consulta falla, las cartas se pintan sin bocadillo.
   */
  notesFor: (id: string) => readonly PracticeNote[];
  /** Carga con estado de carga: la pantalla enseña «Loading…», no una rejilla vacía. */
  load: () => Promise<void>;
  /** Recarga sin estado de carga: tras escribir, para que no parpadee la rejilla. */
  reload: () => Promise<void>;
  /**
   * «Practise»: abre el popup de registro para esa fila. **No escribe** —quien
   * escribe es el popup, con la valoración y la nota— y recarga la pantalla al
   * guardar. Se conserva el nombre porque el gesto es el mismo de siempre.
   */
  practise: (row: RepertoireRow) => void;
  toggleFavorite: (row: RepertoireRow) => Promise<void>;
  changeStatus: (row: RepertoireRow, status: TuneStatus) => Promise<void>;
  setError: (message: string | null) => void;
}

/**
 * Los tres gestos se pintan **antes** de que responda la red y se deshacen si
 * falla. Una favorita o un peldaño fantasma envenenan el generador de la lista
 * de hoy (×1,4 y escalera), así que la reversión no es cosmética.
 */
export function createRepertoireStore(): RepertoireStore {
  const [rows, setRows] = createSignal<RepertoireRow[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [now, setNow] = createSignal(Date.now());
  const [busyId, setBusyId] = createSignal<string | number | null>(null);
  const [notes, setNotes] = createSignal<ReadonlyMap<string, PracticeNote[]>>(new Map());

  const message = (cause: unknown): string =>
    cause instanceof Error ? cause.message : String(cause);

  /**
   * Las notas, en su propio viaje y en blando: son un adorno de la carta y un
   * fallo aquí no puede dejar el repertorio sin pintar. Se piden enteras —hoy
   * son decenas— y se agrupan por tune para que cada carta lea la suya sin una
   * consulta por carta.
   */
  const loadNotes = async () => {
    try {
      const list = await fetchPracticeNotes();
      const grouped = new Map<string, PracticeNote[]>();
      for (const note of list) {
        const bucket = grouped.get(note.repertoireId);
        if (bucket) bucket.push(note);
        else grouped.set(note.repertoireId, [note]);
      }
      setNotes(grouped);
    } catch {
      /* sin notas se pinta igual: no es un dato del que dependa la pantalla */
    }
  };

  const notesFor = (id: string): readonly PracticeNote[] => notes().get(id) ?? [];

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [loaded] = await Promise.all([fetchRepertoire(), loadNotes()]);
      setRows(loaded);
      setNow(Date.now());
    } catch (cause) {
      setError(message(cause));
    } finally {
      setLoading(false);
    }
  };

  const reload = async () => {
    try {
      const [loaded] = await Promise.all([fetchRepertoire(), loadNotes()]);
      setRows(loaded);
      setNow(Date.now());
    } catch (cause) {
      setError(message(cause));
    }
  };

  /**
   * El alta vive en el menú principal (#65) y no conoce la pantalla que hay
   * debajo: publica el cambio y cada pantalla montada recarga. Sin esto, añadir
   * una tune desde `/history` o `/search` dejaría el repertorio viejo en la
   * pestaña del navegador hasta la siguiente recarga.
   */
  onMount(() => {
    const onChange = () => void reload();
    window.addEventListener(REPERTOIRE_CHANGED, onChange);
    onCleanup(() => window.removeEventListener(REPERTOIRE_CHANGED, onChange));
  });

  /**
   * «Practise» abre el popup de ensayo, el mismo en toda la aplicación.
   * Antes escribía en silencio y la valoración solo se podía poner en la ficha:
   * apuntar desde la carta o el taller era un clic a ciegas. El gesto no cambia
   * de nombre porque no cambia de intención; lo que cambia es que ahora pregunta
   * cómo fue antes de guardar. La recarga la dispara el popup al cerrar.
   */
  const practise = (row: RepertoireRow) => {
    openPractice(
      { repertoireId: row.id, title: displayTitle(row) },
      reload,
    );
  };

  const toggleFavorite = async (row: RepertoireRow) => {
    const before = row.favorite;
    const next = !before;
    const paint = (value: boolean) =>
      setRows((previous) =>
        previous.map((candidate) =>
          candidate.id === row.id ? { ...candidate, favorite: value } : candidate
        )
      );
    paint(next);
    setError(null);
    try {
      await saveFavorite(row.id, next);
    } catch (cause) {
      paint(before);
      setError(message(cause));
    }
  };

  const changeStatus = async (row: RepertoireRow, status: TuneStatus) => {
    const before = row.status;
    if (before === status) return;
    const paint = (value: TuneStatus) =>
      setRows((previous) =>
        previous.map((candidate) =>
          candidate.id === row.id ? { ...candidate, status: value } : candidate
        )
      );
    paint(status);
    setError(null);
    try {
      await saveStatus(row.id, status);
    } catch (cause) {
      paint(before);
      setError(message(cause));
    }
  };

  return {
    rows,
    loading,
    error,
    now,
    busyId,
    notesFor,
    load,
    reload,
    practise,
    toggleFavorite,
    changeStatus,
    setError,
  };
}
