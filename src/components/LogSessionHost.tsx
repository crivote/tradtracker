import { Show, createEffect, createSignal } from 'solid-js';
import LogSessionAside from './LogSessionAside';
import { closeSessionLog, sessionLogOpen } from '../lib/session-log';
import { announceRepertoireChange } from '../lib/add-tune';
import { fetchRepertoire, type RepertoireRow } from '../lib/repertoire';
import { fetchSessionPlaces } from '../lib/practice';

/**
 * El cajón de la sesión, montado una sola vez en el armazón (#69).
 *
 * Mismo patrón que el alta: el disparador vive en el menú y el cajón en `Layout`.
 * El repertorio se pide **al abrir, no al montar** —la mayoría de las sesiones no
 * lo abren— y los sitios ya usados, para el autocompletado.
 *
 * Si los sitios fallan, el cajón se abre igual sin sugerencias: escribir a mano
 * siempre se puede, y bloquear el registro por un `datalist` sería absurdo. Si
 * falla el repertorio, no hay buscador que ofrecer y se dice con el error.
 */
export default function LogSessionHost() {
  const [rows, setRows] = createSignal<RepertoireRow[]>([]);
  const [places, setPlaces] = createSignal<string[]>([]);
  const [error, setError] = createSignal<string | null>(null);
  const [ready, setReady] = createSignal(false);

  createEffect(() => {
    if (!sessionLogOpen()) return;

    let cancelled = false;
    setReady(false);
    setError(null);

    void Promise.all([fetchRepertoire(), fetchSessionPlaces().catch(() => [] as string[])])
      .then(([loaded, placeList]) => {
        if (cancelled) return;
        setRows(loaded);
        setPlaces(placeList);
      })
      .catch((cause) => {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
  });

  return (
    <Show when={sessionLogOpen()}>
      <div class="repertoire-home repertoire-home--host">
        <Show
          when={!error()}
          fallback={
            <div class="drawer-layer">
              <div class="drawer-veil" onClick={() => closeSessionLog()} aria-hidden="true" />
              <aside class="drawer session-drawer" role="dialog" aria-modal="true" aria-label="Log a session">
                <header class="drawer-head">
                  <h2>Log a session</h2>
                  <button type="button" class="drawer-close" aria-label="Close" onClick={() => closeSessionLog()}>
                    ✕
                  </button>
                </header>
                <div class="drawer-body">
                  <p class="session-error" role="alert">
                    {error()}
                  </p>
                </div>
              </aside>
            </div>
          }
        >
          <Show when={ready()}>
            <LogSessionAside
              rows={rows()}
              places={places()}
              onClose={closeSessionLog}
              onSaved={announceRepertoireChange}
            />
          </Show>
        </Show>
      </div>
    </Show>
  );
}
