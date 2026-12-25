/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "./dialog.scss";

import { Icon } from "@freelensapp/icon";
import { statefulSetApiInjectable } from "@freelensapp/kube-api-specifics";
import { showCheckedErrorNotificationInjectable, showInfoNotificationInjectable } from "@freelensapp/notifications";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { computed, observable, reaction } from "mobx";
import { observer } from "mobx-react";
import { Component } from "react";
import changePipelineInjectable from "../../../../features/change-records/renderer/change-pipeline.injectable";
import { InlineChange, InlineChangePreview } from "../../../../features/change-records/renderer/inline-change";
import { scaleChange } from "../../../../features/change-records/renderer/requests";
import { Dialog } from "../../dialog";
import { Slider } from "../../slider";
import { Wizard, WizardStep } from "../../wizard";
import statefulSetDialogStateInjectable from "./dialog-state.injectable";

import type { StatefulSetApi } from "@freelensapp/kube-api";
import type { StatefulSet } from "@freelensapp/kube-object";
import type { ShowCheckedErrorNotification, ShowNotification } from "@freelensapp/notifications";

import type { IObservableValue } from "mobx";

import type { ChangePipeline } from "../../../../features/change-records/renderer/change-pipeline";
import type { DialogProps } from "../../dialog";

export interface StatefulSetScaleDialogProps extends Partial<DialogProps> {}

interface Dependencies {
  statefulSetApi: StatefulSetApi;
  state: IObservableValue<StatefulSet | undefined>;
  showCheckedErrorNotification: ShowCheckedErrorNotification;
  showInfoNotification: ShowNotification;
  changePipeline: () => ChangePipeline;
}

@observer
class NonInjectedStatefulSetScaleDialog extends Component<StatefulSetScaleDialogProps & Dependencies> {
  @observable accessor ready = false;
  @observable accessor currentReplicas = 0;
  @observable accessor desiredReplicas = 0;

  constructor(props: StatefulSetScaleDialogProps & Dependencies) {
    super(props);
  }

  close = () => {
    this.props.state.set(undefined);
  };

  onOpen = async (statefulSet: StatefulSet) => {
    this.currentReplicas = await this.props.statefulSetApi.getReplicas({
      namespace: statefulSet.getNs(),
      name: statefulSet.getName(),
    });
    this.desiredReplicas = this.currentReplicas;
    this.ready = true;
  };

  onClose = () => {
    this.change.cancel();
    this.ready = false;
  };

  onChange = (evt: Event, value: number) => {
    this.desiredReplicas = value;
  };

  @computed get scaleMax() {
    const { currentReplicas } = this;
    const defaultMax = 50;

    return currentReplicas <= defaultMax ? defaultMax * 2 : currentReplicas * 2;
  }

  // The dialog is the change's confirmation: it shows the dry run of the replicas the user chooses.
  private readonly change = new InlineChange(
    () => this.props.changePipeline(),
    (summary) => this.props.showInfoNotification(`This was made before it could be cancelled: ${summary}`),
  );
  private disposeChange?: () => void;

  componentDidMount() {
    const { state } = this.props;

    this.disposeChange = reaction(
      () => [state.get(), this.ready, this.currentReplicas, this.desiredReplicas] as const,
      ([statefulSet, ready, current, desired]) =>
        this.change.set(
          statefulSet && ready && current !== desired ? scaleChange(statefulSet, desired, current) : undefined,
        ),
    );
  }

  componentWillUnmount() {
    this.disposeChange?.();
  }

  scale = async () => {
    const { currentReplicas, desiredReplicas, close } = this;

    if (currentReplicas === desiredReplicas) {
      close();

      return;
    }

    try {
      const result = await this.change.commit();

      // No result: the StatefulSet changed meanwhile, or there is a lock to hear about; the dialog shows it and the button asks again.
      if (result?.outcome.result === "succeeded") {
        close();
      } else if (result) {
        this.props.showCheckedErrorNotification(
          result.outcome.message,
          "Unknown error occurred while scaling StatefulSet",
        );
      }
    } catch (err) {
      this.props.showCheckedErrorNotification(err, "Unknown error occurred while scaling StatefulSet");
    }
  };

  private readonly scaleMin = 0;

  desiredReplicasUp = () => {
    this.desiredReplicas = Math.min(this.scaleMax, this.desiredReplicas + 1);
  };

  desiredReplicasDown = () => {
    this.desiredReplicas = Math.max(this.scaleMin, this.desiredReplicas - 1);
  };

  renderContents(statefulSet: StatefulSet) {
    const { currentReplicas, desiredReplicas, onChange, scaleMax } = this;
    const warning = currentReplicas < 10 && desiredReplicas > 90;

    return (
      <Wizard
        header={
          <h5>
            {"Scale Stateful Set "}
            <span>{statefulSet.getName()}</span>
          </h5>
        }
        done={this.close}
      >
        <WizardStep
          contentClass="flex gap-2 flex-col"
          next={() => {
            void this.scale();

            return false;
          }}
          nextLabel={this.change.needsSay ? "Scale anyway" : "Scale"}
          disabledNext={!this.ready || this.change.preparing || this.change.committing || this.change.denied}
          waiting={this.change.committing}
        >
          <div className="current-scale" data-testid="current-scale">
            {`Current replica scale: ${currentReplicas}`}
          </div>
          <div className="flex gap-2 items-center">
            <div className="desired-scale" data-testid="desired-scale">
              {`Desired number of replicas: ${desiredReplicas}`}
            </div>
            <div className="slider-container flex items-center" data-testid="slider">
              <Slider value={desiredReplicas} max={scaleMax} onChange={onChange} />
            </div>
            <div className="plus-minus-container flex gap-2">
              <Icon
                material="remove_circle_outline"
                onClick={this.desiredReplicasDown}
                data-testid="desired-replicas-down"
              />
              <Icon material="add_circle_outline" onClick={this.desiredReplicasUp} data-testid="desired-replicas-up" />
            </div>
          </div>
          {warning && (
            <div className="warning" data-testid="warning">
              <Icon material="warning" />
              High number of replicas may cause cluster performance issues
            </div>
          )}
          <InlineChangePreview change={this.change} />
        </WizardStep>
      </Wizard>
    );
  }

  render() {
    const { className, state, ...dialogProps } = this.props;
    const statefulSet = state.get();

    return (
      <Dialog
        {...dialogProps}
        isOpen={Boolean(statefulSet)}
        className={cssNames("StatefulSetScaleDialog", className)}
        onOpen={statefulSet && (() => this.onOpen(statefulSet))}
        onClose={this.onClose}
        close={this.close}
      >
        {statefulSet && this.renderContents(statefulSet)}
      </Dialog>
    );
  }
}

export const StatefulSetScaleDialog = withInjectables<Dependencies, StatefulSetScaleDialogProps>(
  NonInjectedStatefulSetScaleDialog,
  {
    getProps: (di, props) => ({
      ...props,
      statefulSetApi: di.inject(statefulSetApiInjectable),
      state: di.inject(statefulSetDialogStateInjectable),
      showCheckedErrorNotification: di.inject(showCheckedErrorNotificationInjectable),
      showInfoNotification: di.inject(showInfoNotificationInjectable),
      changePipeline: () => di.inject(changePipelineInjectable),
    }),
  },
);
