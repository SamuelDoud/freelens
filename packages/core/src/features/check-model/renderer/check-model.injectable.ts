/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import createStorageInjectable from "../../../renderer/utils/create-storage/create-storage.injectable";
import { defaultAiChatPreferences } from "../../ai-chat/common/preferences";
import { aiBackgroundRunChannel } from "../../ai-spending/common/state";
import changeKubeAccessInjectable from "../../change-records/renderer/kube-access.injectable";
import clusterCheckFindingsInjectable from "../../cluster-checks/renderer/findings.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { emptyCheckModelState } from "../common/analysis";
import { CheckModelRunner } from "./check-model-runner";
import { readWarningEvents } from "./warning-events";

import type { CheckModelState } from "../common/analysis";

/** The check model of the cluster this frame shows. */
const checkModelInjectable = getInjectable({
  id: "check-model",
  instantiate: (di) => {
    const cluster = di.inject(hostedClusterInjectable);
    const checks = di.inject(clusterCheckFindingsInjectable);
    const state = di.inject(userPreferencesStateInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const kube = di.inject(changeKubeAccessInjectable);
    const storage = di.inject(createStorageInjectable)<CheckModelState>("ai_check_model", emptyCheckModelState);

    return new CheckModelRunner({
      clusterId: di.inject(hostedClusterIdInjectable) ?? "",
      clusterName: () => cluster?.name.get() ?? "",
      preferences: () => (state.aiChat ?? defaultAiChatPreferences).checkModel,
      findings: () => checks.findings.get(),
      checksLoaded: () => checks.isLoaded.get(),
      titleOf: (check) => checks.checkById.get().get(check)?.title,
      warningEvents: () => readWarningEvents(kube, Date.now()),
      runModel: (request) => requestFromChannel(aiBackgroundRunChannel, request),
      load: () => ({ ...emptyCheckModelState, ...storage.get() }),
      save: (next) => storage.set(next),
      now: () => Date.now(),
    });
  },
});

export default checkModelInjectable;
