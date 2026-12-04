/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Spinner } from "@freelensapp/spinner";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { InlineDetailsPanel } from "../../../inline-details/renderer/inline-details-panel";
import styles from "./multiview-details.module.scss";
import multiViewDetailsObjectInjectable from "./multiview-details-object.injectable";

import type { IAsyncComputed } from "../../../../common/utils/async-computed";
import type { CurrentKubeObject } from "../../../../renderer/components/kube-object-details/current-kube-object-in-details.injectable";

interface Dependencies {
  current: IAsyncComputed<CurrentKubeObject>;
}

/**
 * The details of one object of this cluster, as a Combined multiview shows
 * them beside its list: the same details and actions as the side panel's,
 * which act on this cluster, through its connection.
 */
const NonInjectedMultiViewDetails = observer(({ current }: Dependencies) => {
  const value = current.value.get();

  return (
    <div className={styles.details} data-testid="multiview-details">
      {current.pending.get() && !value && <Spinner center />}
      {value?.error && <div className={styles.error}>{`The object could not be loaded: ${value.error}`}</div>}
      {value?.object && <InlineDetailsPanel key={value.object.getId()} object={value.object} />}
    </div>
  );
});

export const MultiViewDetails = withInjectables<Dependencies>(NonInjectedMultiViewDetails, {
  getProps: (di) => ({
    current: di.inject(multiViewDetailsObjectInjectable),
  }),
});
