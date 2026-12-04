import { For, Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { displayRhythm, displayTitle, type RepertoireRow } from '../lib/repertoire-model';
import { parseLocalDay } from '../lib/format';
import { todayKeyFor } from '../lib/practice-storage';
import { recordSession, type SessionOutcome } from '../lib/practice';
import './session-log.css';

/**
 * El cajón de la sesión (#69): día, sitio y la lista de lo que sonó.
 *
 * Por qué existe: una tune muy pulida en casa falla la primera o segunda vez que
 * suena con público, y solo tras varias salidas se sostiene con ruido y miradas
 * alrededor. Ese segundo eje —la exposición— no lo entrena el ensayo personal, así
 * que el registro tiene que distinguirlos: aquí se apunta lo que se tocó delante
 * de alguien, con el desenlace de cada tune y lo que pasó.
 *
 * Tres decisiones del marcado:
 *   · **`Held` viene puesto.** Lo normal es que aguante; se marcan las excepciones,
 *     no los aciertos. Un formulario que empieza en blanco obliga a decidir diez
 *     veces para decir lo mismo.
 *   · **La nota es por tune**, no de la sesión: «no sabía arrancar y alguien tuvo
 *     que empezar el fraseo» o «me confundí y toqué en G en vez de en D» son el
 *     dato que explica el fallo, y no valen para las demás.
 *   · **El pasado no se toca**: si esa tune ya tenía marca ese día, la personal se
 *     queda y se dice cuántas entraron de verdad.
 */
export interface LogSessionAsideProps {
  /** El repertorio, para el buscador de la lista. */
  rows: readonly RepertoireRow[];
  /** Sitios ya usados, para el `datalist`. */
  places: readonly string[];
  onClose: () => void;
  /** Se llama cuando al menos una fila entró. */
  onSaved: () => void | Promise<void>;
}

const OUTCOME_LABELS: Record<SessionOutcome, string> = {
  held: 'Held',
  shaky: 'Shaky',
  broke: 'Broke',
};

const OUTCOME_TITLES: Record<SessionOutcome, string> = {
  held: 'It held: it came out whole with people listening',
  shaky: 'It half held: it stumbled but you got through it',
  broke: 'It broke: you lost the thread',
};

interface PickedTune {
  row: RepertoireRow;
  outcome: SessionOutcome;
  comment: string;
}

export default function LogSessionAside(props: LogSessionAsideProps) {
  let panel: HTMLDivElement | undefined;

  const [day, setDay] = createSignal('');
  const [place, setPlace] = createSignal('');
  const [query, setQuery] = createSignal('');
  const [picked, setPicked] = createSignal<PickedTune[]>([]);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const today = todayKeyFor(Date.now());
  const dayUnreadable = () => Number.isNaN(parseLocalDay(day()));
  const dayIsFuture = () => !dayUnreadable() && day() > today;
  const canSave = () =>
    day() !== '' && !dayUnreadable() && !dayIsFuture() && picked().length > 0 && !saving();

  let previousOverflow = '';
  onMount(() => {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel?.focus();
  });

  onCleanup(() => {
    document.body.style.overflow = previousOverflow;
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (!saving()) props.onClose();
    }
  };

  /**
   * El buscador es local y sobre el repertorio ya cargado: la lista de una sesión
   * son diez o veinte tunes de las suyas, no un catálogo de 23 000.
   */
  const results = createMemo(() => {
    const term = query().trim().toLowerCase();
    if (term.length === 0) return [];
    const chosen = new Set(picked().map((entry) => entry.row.id));
    return props.rows
      .filter((row) => !chosen.has(row.id) && displayTitle(row).toLowerCase().includes(term))
      .slice(0, 8);
  });

  const add = (row: RepertoireRow) => {
    setPicked((previous) => [...previous, { row, outcome: 'held', comment: '' }]);
    setQuery('');
    setNotice(null);
  };

  const remove = (id: string) =>
    setPicked((previous) => previous.filter((entry) => entry.row.id !== id));

  const setOutcome = (id: string, outcome: SessionOutcome) =>
    setPicked((previous) =>
      previous.map((entry) => (entry.row.id === id ? { ...entry, outcome } : entry)),
    );

  const setComment = (id: string, comment: string) =>
    setPicked((previous) =>
      previous.map((entry) => (entry.row.id === id ? { ...entry, comment } : entry)),
    );

  const save = async () => {
    if (!canSave()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const written = await recordSession({
        day: day(),
        place: place(),
        tunes: picked().map((entry) => ({
          repertoireId: entry.row.id,
          outcome: entry.outcome,
          comment: entry.comment,
        })),
      });

      if (written < picked().length) {
        // Filas que ya tenían marca ese día: la personal manda y no se pisa.
        setNotice(
          `${written} of ${picked().length} saved — the rest already had a practice that day.`,
        );
        setSaving(false);
        await props.onSaved();
        return;
      }

      await props.onSaved();
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
    }
  };

  return (
    <div class="drawer-layer">
      <div class="drawer-veil" onClick={() => !saving() && props.onClose()} aria-hidden="true" />

      <aside
        class="drawer session-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-heading"
        tabindex="-1"
        ref={panel}
        onKeyDown={onKeyDown}
      >
        <header class="drawer-head">
          <h2 id="session-heading">Log a session</h2>
          <button
            type="button"
            class="drawer-close"
            aria-label="Close"
            onClick={() => !saving() && props.onClose()}
          >
            ✕
          </button>
        </header>

        <div class="drawer-body">
          <p class="session-lead">
            What you played in front of people. It counts as playing, not as polishing — the practice
            list keeps asking for the work at home.
          </p>

          <div class="session-when">
            <label class="session-field">
              <span>Day</span>
              <input
                type="date"
                max={today}
                value={day()}
                onInput={(event) => setDay(event.currentTarget.value)}
              />
            </label>

            <label class="session-field">
              <span>Place</span>
              <input
                type="text"
                list="session-places"
                placeholder="Tuesday session, Ana's house…"
                value={place()}
                onInput={(event) => setPlace(event.currentTarget.value)}
              />
              <datalist id="session-places">
                <For each={props.places}>{(option) => <option value={option} />}</For>
              </datalist>
            </label>
          </div>

          <Show when={day() !== '' && (dayUnreadable() || dayIsFuture())}>
            <p class="session-warn" role="alert">
              {dayIsFuture() ? 'A session cannot be in the future.' : 'That day cannot be read.'}
            </p>
          </Show>

          <label class="session-field session-search">
            <span>Add a tune</span>
            <input
              type="search"
              placeholder="Search your repertoire…"
              value={query()}
              onInput={(event) => setQuery(event.currentTarget.value)}
            />
          </label>

          <Show when={results().length > 0}>
            <ul class="session-results">
              <For each={results()}>
                {(row) => (
                  <li>
                    <button type="button" class="session-result" onClick={() => add(row)}>
                      <b>{displayTitle(row)}</b>
                      <span>{displayRhythm(row)}</span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>

          <Show
            when={picked().length > 0}
            fallback={<p class="session-empty">No tunes yet — search above and add what you played.</p>}
          >
            <ol class="session-list">
              <For each={picked()}>
                {(entry) => (
                  <li class="session-pick">
                    <div class="session-pick__head">
                      <b>{displayTitle(entry.row)}</b>
                      <button
                        type="button"
                        class="session-pick__remove"
                        aria-label={`Remove ${displayTitle(entry.row)}`}
                        onClick={() => remove(entry.row.id)}
                      >
                        ✕
                      </button>
                    </div>

                    <div class="session-outcomes" role="group" aria-label={`How did ${displayTitle(entry.row)} go?`}>
                      <For each={['held', 'shaky', 'broke'] as const}>
                        {(value) => (
                          <button
                            type="button"
                            class="session-outcome"
                            classList={{ 'is-on': entry.outcome === value }}
                            title={OUTCOME_TITLES[value]}
                            aria-pressed={entry.outcome === value}
                            onClick={() => setOutcome(entry.row.id, value)}
                          >
                            {OUTCOME_LABELS[value]}
                          </button>
                        )}
                      </For>
                    </div>

                    <input
                      type="text"
                      class="session-note"
                      placeholder="What happened? (optional)"
                      value={entry.comment}
                      onInput={(event) => setComment(entry.row.id, event.currentTarget.value)}
                    />
                  </li>
                )}
              </For>
            </ol>
          </Show>

          <Show when={notice()}>
            <p class="session-notice" role="status">
              {notice()}
            </p>
          </Show>

          <Show when={error()}>
            <p class="session-error" role="alert">
              {error()}
            </p>
          </Show>
        </div>

        <footer class="drawer-foot session-foot">
          <span class="session-count">
            {picked().length} {picked().length === 1 ? 'tune' : 'tunes'}
          </span>
          <button type="button" class="session-cancel" disabled={saving()} onClick={() => props.onClose()}>
            Cancel
          </button>
          <button type="button" class="session-save" disabled={!canSave()} onClick={() => void save()}>
            {saving() ? 'Saving…' : 'Save session'}
          </button>
        </footer>
      </aside>
    </div>
  );
}
