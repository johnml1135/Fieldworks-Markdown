import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  type Placement,
  type ReferenceElement,
  shift,
} from '@floating-ui/dom';

export interface OverlayRect {
  left: number;
  top: number;
  right?: number;
  bottom?: number;
  width?: number;
  height?: number;
}

export interface OverlayPositionOptions {
  placement?: 'below' | 'above';
  align?: 'start' | 'center';
  gap?: number;
  padding?: number;
  autoFlip?: boolean;
}

export type OverlayAnchor =
  | HTMLElement
  | OverlayRect
  | (() => HTMLElement | OverlayRect | null | undefined);

export type OverlayDismissReason =
  | 'outside-click'
  | 'escape'
  | 'scroll'
  | 'blur'
  | 'programmatic';

export interface FloatingOverlayOptions extends OverlayPositionOptions {
  doc: Document;
  el: HTMLElement;
  ignoredOutsideEls?: () => readonly (HTMLElement | null | undefined)[];
  blurTargets?: readonly (EventTarget | null | undefined)[];
  dismissOnOutsideClick?: boolean;
  dismissOnEscape?: boolean;
  dismissOnScroll?: boolean;
  dismissOnBlur?: boolean | (() => boolean);
  removeOnClose?: boolean;
  onClose?: (reason: OverlayDismissReason) => void;
}

export interface FloatingOverlayHandle {
  readonly el: HTMLElement;
  open(anchor: OverlayAnchor, overrideOptions?: OverlayPositionOptions): void;
  reposition(anchor: OverlayAnchor, overrideOptions?: OverlayPositionOptions): void;
  close(reason?: OverlayDismissReason): void;
  isOpen(): boolean;
  destroy(): void;
}

function toReferenceElement(anchor: OverlayAnchor, doc: Document): ReferenceElement | null {
  const resolved = typeof anchor === 'function' ? anchor() : anchor;
  if (!resolved) return null;
  if (typeof (resolved as HTMLElement).getBoundingClientRect === 'function') {
    return resolved as HTMLElement;
  }
  const r = resolved as OverlayRect;
  return {
    contextElement: doc.documentElement,
    getBoundingClientRect() {
      const left = r.right !== undefined ? Math.min(r.left, r.right) : r.left;
      const right =
        r.right !== undefined
          ? Math.max(r.left, r.right)
          : r.left + (r.width ?? 0);
      const width = r.width !== undefined ? Math.max(0, r.width) : right - left;
      const height =
        r.height !== undefined
          ? Math.max(0, r.height)
          : r.bottom !== undefined
            ? Math.max(0, r.bottom - r.top)
            : 0;
      const bottom = r.bottom ?? r.top + height;
      return { x: left, y: r.top, left, top: r.top, right: left + width, bottom, width, height, toJSON: () => ({}) };
    },
  };
}

function toPlacement(opts: OverlayPositionOptions): Placement {
  const side = opts.placement === 'above' ? 'top' : 'bottom';
  return opts.align === 'center' ? side : `${side}-start`;
}

export function createFloatingOverlay(options: FloatingOverlayOptions): FloatingOverlayHandle {
  const {
    doc,
    el,
    ignoredOutsideEls,
    blurTargets,
    dismissOnOutsideClick = true,
    dismissOnEscape = true,
    dismissOnScroll = true,
    dismissOnBlur = true,
    removeOnClose = false,
    onClose,
    ...defaultPosOpts
  } = options;

  const win = doc.defaultView;
  let openState = false;
  let listenersAttached = false;
  let destroyed = false;
  let positionSeq = 0;
  let cleanupAutoUpdate: (() => void) | null = null;

  if (!removeOnClose) el.hidden = true;

  const stopAutoUpdate = () => {
    cleanupAutoUpdate?.();
    cleanupAutoUpdate = null;
  };

  const isIgnoredTarget = (target: Node | null): boolean =>
    Boolean(target && (el.contains(target) || ignoredOutsideEls?.().some((ig) => ig?.contains(target))));

  const onDocMouseDown = (e: Event) => {
    if (openState && dismissOnOutsideClick && e.target instanceof Node && !isIgnoredTarget(e.target)) {
      close('outside-click');
    }
  };
  const onDocKeyDown = (e: Event) => {
    if (openState && dismissOnEscape && (e as KeyboardEvent).key === 'Escape') close('escape');
  };
  const onScroll = (e: Event) => {
    if (openState && dismissOnScroll && !(e.target instanceof Node && el.contains(e.target))) {
      close('scroll');
    }
  };
  const onBlur = (e: Event) => {
    const shouldDismiss = typeof dismissOnBlur === 'function' ? dismissOnBlur() : dismissOnBlur;
    if (!openState || !shouldDismiss) return;
    const next = (e as FocusEvent).relatedTarget as Node | null | undefined;
    if (next && isIgnoredTarget(next)) return;
    close('blur');
  };

  const setListeners = (on: boolean) => {
    if (listenersAttached === on) return;
    listenersAttached = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    doc[method]('mousedown', onDocMouseDown);
    doc[method]('keydown', onDocKeyDown);
    win?.[method]('scroll', onScroll, true);
    win?.[method]('blur', onBlur);
    blurTargets?.forEach((t) => t?.[method]('blur', onBlur));
  };

  const hideEl = () => {
    if (removeOnClose) el.remove();
    else el.hidden = true;
  };

  const reposition = (anchor: OverlayAnchor, overrideOptions?: OverlayPositionOptions) => {
    if (destroyed) return;
    stopAutoUpdate();
    const reference = toReferenceElement(anchor, doc);
    if (!reference) return;

    const opts = { ...defaultPosOpts, ...overrideOptions };
    const gap = opts.gap ?? 4;
    const padding = opts.padding ?? 8;
    const middleware = [
      offset(gap),
      ...(opts.autoFlip === false ? [] : [flip({ padding })]),
      shift({ padding, crossAxis: true }),
    ];

    const run = () => {
      if (destroyed || !openState || !el.isConnected) return;
      const seq = ++positionSeq;
      void computePosition(reference, el, {
        strategy: 'fixed',
        placement: toPlacement(opts),
        middleware,
      }).then(
        ({ x, y }) => {
          if (destroyed || !openState || seq !== positionSeq) return;
          el.style.left = `${x}px`;
          el.style.top = `${y}px`;
        },
        (err) => {
          if (!destroyed && openState && seq === positionSeq) throw err;
        },
      );
    };

    cleanupAutoUpdate = autoUpdate(reference, el, run, {
      ancestorScroll: !dismissOnScroll,
      ancestorResize: true,
      elementResize: typeof ResizeObserver === 'function',
      layoutShift: false,
    });
  };

  const open = (anchor: OverlayAnchor, overrideOptions?: OverlayPositionOptions) => {
    if (destroyed) return;
    if (!el.isConnected) doc.body.appendChild(el);
    el.hidden = false;
    if (!openState) {
      openState = true;
      setListeners(true);
    }
    reposition(anchor, overrideOptions);
  };

  const close = (reason: OverlayDismissReason = 'programmatic') => {
    positionSeq++;
    stopAutoUpdate();
    if (!openState) {
      hideEl();
      return;
    }
    openState = false;
    setListeners(false);
    hideEl();
    onClose?.(reason);
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    positionSeq++;
    stopAutoUpdate();
    openState = false;
    setListeners(false);
    el.remove();
  };

  return { el, open, reposition, close, isOpen: () => openState, destroy };
}
