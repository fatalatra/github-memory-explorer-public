import { useEffect, useRef } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';

import type { ExplorerState } from '../../shared/contracts';

export interface AppShellProps {
  titlebar: ReactNode;
  commandBar: ReactNode;
  leftNav: ReactNode;
  center: ReactNode;
  inspector: ReactNode;
  graphControls?: ReactNode;
  timeline?: ReactNode;
  statusBar: ReactNode;
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  density: ExplorerState['density'];
  reducedMotion: boolean;
}

type ShellProperties = CSSProperties & {
  '--left-width': string;
  '--right-width': string;
};

const FOCUSABLE_SELECTOR = [
  'button:not(:disabled)',
  '[href]',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

let pendingModalOpener: HTMLElement | null = null;
let modalFocusSequence = 0;

function focusableElements(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => (
    element.getAttribute('aria-hidden') !== 'true'
    && element.getAttribute('hidden') === null
  ));
}

export function useModalFocus<T extends HTMLElement>(
  open: boolean,
  onClose: () => void,
): RefObject<T | null> {
  const dialogRef = useRef<T | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    modalFocusSequence += 1;
    const activeElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    openerRef.current = activeElement !== null && activeElement !== document.body
      ? activeElement
      : pendingModalOpener;
    pendingModalOpener = null;
    const focusFrame = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const preferred = dialog.querySelector<HTMLElement>('[data-dialog-initial-focus="true"]');
      (preferred ?? focusableElements(dialog)[0])?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const focusable = focusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
      const shouldWrapBackward = event.shiftKey && currentIndex <= 0;
      const shouldWrapForward = !event.shiftKey && (
        currentIndex < 0 || currentIndex === focusable.length - 1
      );
      if (!shouldWrapBackward && !shouldWrapForward) return;
      event.preventDefault();
      focusable[shouldWrapBackward ? focusable.length - 1 : 0].focus();
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', onKeyDown, true);
      const opener = openerRef.current;
      pendingModalOpener = opener;
      modalFocusSequence += 1;
      const returnSequence = modalFocusSequence;
      requestAnimationFrame(() => {
        if (returnSequence !== modalFocusSequence) return;
        if (opener?.isConnected) opener.focus();
        pendingModalOpener = null;
      });
    };
  }, [open]);

  return dialogRef;
}

export function AppShell({
  titlebar,
  commandBar,
  leftNav,
  center,
  inspector,
  graphControls,
  timeline,
  statusBar,
  leftWidth,
  rightWidth,
  leftCollapsed,
  rightCollapsed,
  density,
  reducedMotion,
}: AppShellProps) {
  const style: ShellProperties = {
    '--left-width': `${leftCollapsed ? 56 : leftWidth}px`,
    '--right-width': `${rightCollapsed ? 56 : rightWidth}px`,
  };

  return (
    <div
      className="app-shell"
      style={style}
      data-density={density}
      data-reduced-motion={reducedMotion || undefined}
    >
      {titlebar}
      {commandBar}
      {leftNav}
      <main className="center-workspace" aria-label="Atlas workspace">
        <div className="center-grid" aria-hidden="true" />
        <div className="center-canvas">{center}</div>
        {graphControls === undefined ? null : <div className="graph-controls-slot">{graphControls}</div>}
      </main>
      {inspector}
      {timeline === undefined ? null : <section className="timeline-slot" aria-label="Timeline controls">{timeline}</section>}
      {statusBar}
    </div>
  );
}
