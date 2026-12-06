/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { answerFlowsRequest } from "../common/flows-request";

import type { FlowsRequest } from "../common/flows-request";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<FlowsRequest>) => void) | null;
  postMessage: (message: unknown) => void;
};

scope.onmessage = (event) => scope.postMessage(answerFlowsRequest(event.data));
