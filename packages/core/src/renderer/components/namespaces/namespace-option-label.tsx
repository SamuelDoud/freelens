/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";

export interface NamespaceOptionLabelProps {
  name: string;
  icon?: string;
  selected?: boolean;
  selectedTestId?: string;
}

/** How a namespace reads in the menu of every namespace select: its icon, its name and a check when selected. */
export const NamespaceOptionLabel = ({
  name,
  icon = "layers",
  selected = false,
  selectedTestId,
}: NamespaceOptionLabelProps) => (
  <div className="flex gap-2 items-center">
    <Icon small material={icon} />
    <span>{name}</span>
    {selected && <Icon small material="check" className="ml-auto" data-testid={selectedTestId} />}
  </div>
);
