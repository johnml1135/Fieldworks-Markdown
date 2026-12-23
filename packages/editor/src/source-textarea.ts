export interface SourceTextareaOptions {
  doc: Document;
  className: string;
  placeholder?: string;
  readOnly: boolean;
  minRows: number;
  onInput: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

export interface SourceTextarea {
  textarea: HTMLTextAreaElement;
  setValue(value: string): void;
  autoSize(): void;
  destroy(): void;
}

/** The box that edits the source of one block, as tall as its text. */
export function createSourceTextarea(options: SourceTextareaOptions): SourceTextarea {
  const textarea = options.doc.createElement('textarea');
  textarea.className = `fwmd-code-input ${options.className}`;
  textarea.spellcheck = false;
  textarea.readOnly = options.readOnly;
  if (options.placeholder) textarea.placeholder = options.placeholder;

  const autoSize = () => {
    textarea.rows = Math.max(options.minRows, textarea.value.split('\n').length);
    textarea.style.height = 'auto';
    // Lines that wrap need more than their rows; the height counts the border, which `scrollHeight` does not.
    if (textarea.scrollHeight > 0) {
      textarea.style.height = `${textarea.scrollHeight + textarea.offsetHeight - textarea.clientHeight}px`;
    }
  };

  textarea.addEventListener('input', () => {
    autoSize();
    options.onInput(textarea.value);
  });
  if (options.onFocus) textarea.addEventListener('focus', options.onFocus);
  if (options.onBlur) textarea.addEventListener('blur', options.onBlur);

  // A new width wraps the lines differently.
  let width = -1;
  let frame: number | null = null;
  const observer =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          const next = entries[0]?.contentRect.width ?? 0;
          if (next <= 0 || next === width) return;
          width = next;
          // Not in the callback itself, where changing the height is reported as a resize loop.
          frame = requestAnimationFrame(autoSize);
        })
      : null;
  observer?.observe(textarea);

  return {
    textarea,
    setValue(value) {
      textarea.value = value;
      autoSize();
    },
    autoSize,
    destroy() {
      if (frame !== null) cancelAnimationFrame(frame);
      observer?.disconnect();
      textarea.remove();
    },
  };
}
