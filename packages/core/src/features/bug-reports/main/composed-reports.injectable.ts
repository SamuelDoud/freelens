/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";

/** A body the user previewed, kept to be sent as it is */
export interface ComposedBody {
  readonly text: string;
  readonly crashId?: string;
}

const keep = 5;

/** The last bodies composed, by id: Send sends one of these and nothing else. */
const composedReportsInjectable = getInjectable({
  id: "bug-reports-composed",
  instantiate: () => {
    const bodies = new Map<string, ComposedBody>();

    return {
      add: (id: string, body: ComposedBody) => {
        bodies.set(id, body);

        for (const old of bodies.keys()) {
          if (bodies.size <= keep) {
            break;
          }
          bodies.delete(old);
        }
      },
      get: (id: string) => bodies.get(id),
    };
  },
});

export default composedReportsInjectable;
