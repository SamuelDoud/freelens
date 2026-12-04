/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** A Kubernetes object as the API returns it: the sources read only the fields they know. */
export type RawObject = Record<string, any>;
