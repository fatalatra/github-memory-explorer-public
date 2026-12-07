export type KeyboardCommand =
  | 'open-global-search'
  | 'open-mode-search'
  | 'mode-galaxy'
  | 'mode-blueprint'
  | 'navigate-back'
  | 'navigate-forward'
  | 'move-previous'
  | 'move-next'
  | 'activate'
  | 'open-github'
  | 'focus-selection'
  | 'escape'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'open-keyboard-reference';

export interface KeyboardCommandInput {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
}

export function resolveKeyboardCommand(input: KeyboardCommandInput): KeyboardCommand | undefined {
  const key = input.key.toLowerCase();
  const ctrl = input.ctrlKey === true;
  const alt = input.altKey === true;
  const meta = input.metaKey === true;

  if (meta || (ctrl && alt)) return undefined;
  if (ctrl) {
    if (key === 'k') return 'open-global-search';
    if (key === 'f') return 'open-mode-search';
    if (key === '1') return 'mode-galaxy';
    if (key === '2') return 'mode-blueprint';
    if (input.key === 'Enter') return 'open-github';
    return undefined;
  }
  if (alt) {
    if (input.key === 'ArrowLeft') return 'navigate-back';
    if (input.key === 'ArrowRight') return 'navigate-forward';
    return undefined;
  }
  if (input.key === 'ArrowUp' || input.key === 'ArrowLeft' || key === 'k') return 'move-previous';
  if (input.key === 'ArrowDown' || input.key === 'ArrowRight' || key === 'j') return 'move-next';
  if (input.key === 'Enter') return 'activate';
  if (key === 'f') return 'focus-selection';
  if (input.key === 'Escape') return 'escape';
  if (input.key === '+' || input.key === '=') return 'zoom-in';
  if (input.key === '-') return 'zoom-out';
  if (input.key === '0') return 'zoom-reset';
  if (input.key === '?') return 'open-keyboard-reference';
  return undefined;
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || target.isContentEditable;
}
