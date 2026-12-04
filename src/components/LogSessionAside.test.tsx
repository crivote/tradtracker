// @vitest-environment jsdom
/**
 * El cajón de la sesión (#69): lo que se prueba aquí es el gesto, no la base.
 *
 * Tres reglas del marcado que se muerden:
 *   · `Held` viene **puesto** al añadir una tune: lo normal es que aguante, y se
 *     marcan las excepciones.
 *   · No se guarda sin día legible ni sin tunes.
 *   · La nota va **por tune**, no de la sesión.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';

vi.mock('../lib/practice', () => ({
  recordSession: vi.fn(async () => 1),
}));

import LogSessionAside from './LogSessionAside';
import { recordSession } from '../lib/practice';
import type { RepertoireRow } from '../lib/repertoire-model';

const mockedRecord = vi.mocked(recordSession);

function row(id: string, name: string): RepertoireRow {
  return {
    id,
    status: 'playing_along',
    shelved: false,
    favorite: false,
    rating: null,
    custom_title: null,
    custom_rhythm: null,
    custom_key: null,
    notes: null,
    added_at: '2026-09-01T10:00:00Z',
    last_practiced_day: null,
    tune: { id: `t-${id}`, origin: 'thesession', origin_ref: '1', name, rhythm: 'Reel', meter: '4/4', key: 'D', abc: null },
    image: null,
    practice_count: null,
    avg_quality: null,
    days_since_last_practice: null,
  } as RepertoireRow;
}

const ROWS = [row('a', 'The Kesh'), row('b', 'Cooley’s')];

function mount(onClosed = vi.fn(), onSaved = vi.fn()) {
  render(() => (
    <div class="repertoire-home">
      <LogSessionAside rows={ROWS} places={["Ana's house"]} onClose={onClosed} onSaved={onSaved} />
    </div>
  ));
  return { onClosed, onSaved };
}

afterEach(cleanup);

describe('LogSessionAside (#69)', () => {
  it('sin día ni tunes no se puede guardar', () => {
    mount();
    const save = screen.getByRole('button', { name: 'Save session' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it('añade una tune y la deja en Held por defecto', () => {
    mount();

    fireEvent.input(screen.getByPlaceholderText('Search your repertoire…'), { target: { value: 'kesh' } });
    fireEvent.click(screen.getByRole('button', { name: /The Kesh/ }));

    const held = screen.getByRole('button', { name: 'Held' });
    expect(held.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Broke' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('1 tune')).toBeTruthy();
  });

  it('guarda con el desenlace y la nota de cada tune', async () => {
    const { onSaved, onClosed } = mount();

    fireEvent.input(screen.getByLabelText('Day'), { target: { value: '2026-11-28' } });
    fireEvent.input(screen.getByPlaceholderText(/Tuesday session/), { target: { value: "Ana's house" } });
    fireEvent.input(screen.getByPlaceholderText('Search your repertoire…'), { target: { value: 'cool' } });
    fireEvent.click(screen.getByRole('button', { name: /Cooley/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Broke' }));
    fireEvent.input(screen.getByPlaceholderText('What happened? (optional)'), {
      target: { value: 'toqué en G en vez de en D' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save session' }));

    await waitFor(() =>
      expect(mockedRecord).toHaveBeenCalledWith({
        day: '2026-11-28',
        place: "Ana's house",
        tunes: [{ repertoireId: 'b', outcome: 'broke', comment: 'toqué en G en vez de en D' }],
      }),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    await waitFor(() => expect(onClosed).toHaveBeenCalled());
  });

  it('un día en el futuro bloquea el guardado y lo dice', () => {
    mount();
    fireEvent.input(screen.getByPlaceholderText('Search your repertoire…'), { target: { value: 'kesh' } });
    fireEvent.click(screen.getByRole('button', { name: /The Kesh/ }));
    fireEvent.input(screen.getByLabelText('Day'), { target: { value: '2099-01-01' } });

    expect(screen.getByRole('alert').textContent).toContain('future');
    expect((screen.getByRole('button', { name: 'Save session' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
