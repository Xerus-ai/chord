/**
 * A row's actions, quiet until the row is hovered or something in it has keyboard focus. The row
 * carries `REVEAL_ROW`, the actions' wrapper `REVEALED_IN_ROW`, and whatever the actions take the
 * place of `HIDDEN_WHILE_REVEALED`.
 *
 * Concealed actions are visually hidden, never `display: none`: Tab has to land on them to reveal
 * them, and a screen reader lists them with the row. Hidden this way they take no width either, so
 * a resting row keeps its room. `:focus-visible`, not `:focus`: a mouse click focuses the row too,
 * and would leave the actions out after the pointer has gone.
 */
export const REVEAL_ROW = 'group/reveal relative';

export const REVEALED_IN_ROW =
  'sr-only group-hover/reveal:not-sr-only group-has-[:focus-visible]/reveal:not-sr-only';

export const HIDDEN_WHILE_REVEALED =
  'group-hover/reveal:hidden group-has-[:focus-visible]/reveal:hidden';
