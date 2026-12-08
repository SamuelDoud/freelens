/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { useEffect, useRef } from "react";

export interface InlineRenameInputProps {
  value: string;
  className?: string;
  /** Enter or leaving the field; an empty value is passed on, for the caller to turn into a default. */
  onSave: (value: string) => void;
  /** Escape. */
  onCancel: () => void;
  "data-testid"?: string;
}

/** A text field that edits a name in place: Enter saves, Escape cancels, leaving the field saves. */
export const InlineRenameInput = ({ value, className, onSave, onCancel, ...rest }: InlineRenameInputProps) => {
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const finish = (save: boolean) => {
    if (finished.current) return;

    finished.current = true;

    if (save) {
      onSave(input.current?.value ?? value);
    } else {
      onCancel();
    }
  };

  return (
    <input
      ref={input}
      type="text"
      className={className}
      defaultValue={value}
      maxLength={60}
      aria-label="Name"
      data-testid={rest["data-testid"]}
      // The tab and the header are clickable: the field is not a click on them.
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();

        if (event.key === "Enter") {
          finish(true);
        } else if (event.key === "Escape") {
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
    />
  );
};
