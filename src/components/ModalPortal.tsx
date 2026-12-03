import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

let activeModalScrollLocks = 0;
let savedBodyOverflow = '';
let savedHtmlOverscroll = '';

function acquireScrollLock(): () => void {
  if (typeof document === 'undefined') return () => {};

  if (activeModalScrollLocks === 0) {
    savedBodyOverflow = document.body.style.overflow;
    savedHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'contain';
  }
  activeModalScrollLocks += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeModalScrollLocks = Math.max(0, activeModalScrollLocks - 1);
    if (activeModalScrollLocks === 0) {
      document.body.style.overflow = savedBodyOverflow;
      document.documentElement.style.overscrollBehavior = savedHtmlOverscroll;
    }
  };
}

export interface ModalPortalProps {
  children: React.ReactNode;
  lockScroll?: boolean;
}

/**
 * Portals modals directly into `document.body` so ancestors with
 * `backdrop-filter`, `transform`, or `filter` never break `position: fixed`
 * viewport centering. Also manages a reference-counted body scroll lock.
 */
export const ModalPortal: React.FC<ModalPortalProps> = ({ children, lockScroll = true }) => {
  const [mounted, setMounted] = useState(() => typeof document !== 'undefined');

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted || !lockScroll) return;
    return acquireScrollLock();
  }, [mounted, lockScroll]);

  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(children, document.body);
};
