import { createSignal } from 'solid-js';

/**
 * El registro de sesiones (#69): lo que se tocó con gente delante.
 *
 * Mismo patrón que el alta (#65): el estado es un módulo y el cajón se monta una
 * sola vez en el armazón, porque el disparador vive en el menú principal y el
 * menú no puede abrir el estado de una ruta.
 */
const [open, setOpen] = createSignal(false);

export const sessionLogOpen = open;

export function openSessionLog(): void {
  setOpen(true);
}

export function closeSessionLog(): void {
  setOpen(false);
}
