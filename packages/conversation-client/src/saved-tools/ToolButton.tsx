import { useRef, type ReactElement, type ReactNode } from "react";

/**
 * A button of the saved-tool panels.
 *
 * One that cannot be pressed now stays in the tab order and keeps the focus that pressed it, so a person working by
 * keyboard is not sent back to the top of the page whenever the node takes a moment.
 */
export function ToolButton({ children, onPress, blocked = false, primary = false, submit = false, name, label, controls, expanded }: {
  children: ReactNode;
  /** Absent for a submit button, whose form does the work. */
  onPress?: () => void;
  blocked?: boolean;
  primary?: boolean;
  submit?: boolean;
  /** What the button is, for a test or a tool that looks for it whatever language it is drawn in. */
  name?: string;
  label?: string;
  controls?: string;
  expanded?: boolean;
}): ReactElement {
  return (
    <button
      type={submit ? "submit" : "button"}
      className="cc-action"
      data-saved-tool-button={name}
      data-emphasis={primary ? "primary" : undefined}
      aria-label={label}
      aria-controls={controls}
      aria-expanded={expanded}
      aria-disabled={blocked || undefined}
      onClick={(event) => {
        if (blocked) event.preventDefault();
        else onPress?.();
      }}
    >
      {children}
    </button>
  );
}

/** Choosing a file with a real button: reached with Tab, pressed with Enter or Space, and drawn like the others. */
export function FileButton({ children, accept, blocked = false, name, onPick }: {
  children: ReactNode;
  accept: string;
  blocked?: boolean;
  name?: string;
  onPick: (file: File) => void;
}): ReactElement {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <ToolButton blocked={blocked} onPress={() => input.current?.click()} {...(name === undefined ? {} : { name })}>{children}</ToolButton>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        aria-hidden="true"
        tabIndex={-1}
        data-saved-tool-file={name}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file !== undefined) onPick(file);
          // The same file picked again after it was changed is a new pick.
          event.target.value = "";
        }}
      />
    </>
  );
}
