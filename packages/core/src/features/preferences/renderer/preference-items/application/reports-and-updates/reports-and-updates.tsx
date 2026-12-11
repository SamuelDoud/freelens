/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { SubTitle } from "../../../../../../renderer/components/layout/sub-title";
import { Switch } from "../../../../../../renderer/components/switch";
import userPreferencesStateInjectable from "../../../../../user-preferences/common/state.injectable";

import type { DiContainerForInjection } from "@ogre-tools/injectable";

import type { UserPreferencesState } from "../../../../../user-preferences/common/state.injectable";

interface Dependencies {
  state: UserPreferencesState;
}

const NonInjectedCrashReports = observer(({ state }: Dependencies) => (
  <section id="crash-reports">
    <SubTitle title="Crash reports" />
    <Switch
      checked={state.offerCrashReports}
      onChange={() => {
        state.offerCrashReports = !state.offerCrashReports;
      }}
    >
      Offer to send a report after a crash
    </Switch>
    <small className="hint">
      After a crash Freelens offers to send a report, which you see in full before anything is sent. Nothing is ever
      sent without your click. Help → Report a bug works either way.
    </small>
  </section>
));

const NonInjectedUpdates = observer(({ state }: Dependencies) => (
  <section id="updates">
    <SubTitle title="Updates" />
    <Switch
      checked={state.checkForNewVersions}
      onChange={() => {
        state.checkForNewVersions = !state.checkForNewVersions;
      }}
    >
      Check for new versions
    </Switch>
    <small className="hint">
      At most once a day, ten minutes after Freelens starts, asks GitHub for this build's releases and tells you of a
      newer one. The request carries nothing about you or your clusters.
    </small>
  </section>
));

const getProps = (di: DiContainerForInjection) => ({
  state: di.inject(userPreferencesStateInjectable),
});

export const CrashReports = withInjectables<Dependencies>(NonInjectedCrashReports, { getProps });

export const Updates = withInjectables<Dependencies>(NonInjectedUpdates, { getProps });
