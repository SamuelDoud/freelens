/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "./confirm-dialog.scss";

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { showErrorNotificationInjectable } from "@freelensapp/notifications";
import { cssNames, noop, prevDefault } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { action, observableRef, runInAction } from "mobx";
import { observer } from "mobx-react";
import React from "react";
import { Dialog } from "../dialog";
import confirmDialogStateInjectable from "./state.injectable";

import type { ButtonProps } from "@freelensapp/button";
import type { ShowNotification } from "@freelensapp/notifications";
import type { StrictReactNode } from "@freelensapp/utilities";

import type { IObservableValue } from "mobx";

import type { DialogProps } from "../dialog";

export interface ConfirmDialogProps extends Partial<DialogProps> {}

export interface ConfirmDialogParams extends ConfirmDialogBooleanParams {
  ok?: () => any | Promise<any>;
  cancel?: () => any | Promise<any>;
}

export interface ConfirmDialogBooleanParams {
  labelOk?: StrictReactNode;
  labelCancel?: StrictReactNode;
  message: StrictReactNode;
  icon?: StrictReactNode;
  okButtonProps?: Partial<ButtonProps>;
  cancelButtonProps?: Partial<ButtonProps>;
}

interface Dependencies {
  state: IObservableValue<ConfirmDialogParams | undefined>;
  showErrorNotification: ShowNotification;
}

const defaultParams = {
  ok: noop,
  cancel: noop,
  labelOk: "Ok",
  labelCancel: "Cancel",
  icon: <Icon big material="warning" />,
};

@observer
class NonInjectedConfirmDialog extends React.Component<ConfirmDialogProps & Dependencies> {
  /**
   * The confirmations whose action is under way, the innermost last: the removal of many objects
   * asks about a lock on one of them in this same dialog, and goes on after the answer.
   */
  @observableRef accessor underWay: readonly ConfirmDialogParams[] = [];

  constructor(props: ConfirmDialogProps & Dependencies) {
    super(props);
  }

  // Plain getter (not @computed): reads this.props, which mobx-react 9 forbids
  // inside a derivation. Read from render, reactivity is preserved by the
  // observer render reaction.
  get params() {
    return Object.assign({}, defaultParams, this.props.state.get() ?? ({} as ConfirmDialogParams));
  }

  // A plain getter as well: it reads this.props.
  get isSaving() {
    const shown = this.props.state.get();

    return shown !== undefined && this.underWay.includes(shown);
  }

  /** Closes a confirmation, and shows the one under way that it covered, so that it can be cancelled. */
  private readonly dismiss = action((dismissed: ConfirmDialogParams | undefined) => {
    const { state } = this.props;

    this.underWay = this.underWay.filter((params) => params !== dismissed);

    if (state.get() === dismissed) {
      state.set(this.underWay.at(-1));
    }
  });

  ok = async () => {
    const shown = this.props.state.get();

    // Its action runs once, however often the button is pressed.
    if (!shown || this.isSaving) {
      return;
    }

    try {
      const { ok } = this.params;

      runInAction(() => {
        this.underWay = [...this.underWay, shown];
      });
      await ok();
    } catch (error) {
      this.props.showErrorNotification(
        <>
          <p>Confirmation action failed:</p>
          <p>
            {error instanceof Error
              ? error.message
              : typeof error === "string"
                ? error
                : "Unknown error occurred while ok-ing"}
          </p>
        </>,
      );
    } finally {
      this.dismiss(shown);
    }
  };

  close = async () => {
    const shown = this.props.state.get();

    try {
      await Promise.resolve(this.params.cancel());
    } catch (error) {
      this.props.showErrorNotification(
        <>
          <p>Cancelling action failed:</p>
          <p>
            {error instanceof Error
              ? error.message
              : typeof error === "string"
                ? error
                : "Unknown error occurred while cancelling"}
          </p>
        </>,
      );
    } finally {
      this.dismiss(shown);
    }
  };

  render() {
    const { state, className, ...dialogProps } = this.props;
    const isOpen = Boolean(state.get());
    const { icon, labelOk, labelCancel, message, okButtonProps = {}, cancelButtonProps = {} } = this.params;

    return (
      <Dialog
        {...dialogProps}
        className={cssNames("ConfirmDialog", className)}
        isOpen={isOpen}
        close={this.close}
        {...(isOpen ? { "data-testid": "confirmation-dialog" } : {})}
      >
        <div className="confirm-content">
          {icon} {message}
        </div>
        <div className="confirm-buttons">
          <Button
            plain
            className="cancel"
            label={labelCancel}
            onClick={prevDefault(this.close)}
            {...cancelButtonProps}
          />
          <Button
            autoFocus
            primary
            className="ok"
            label={labelOk}
            onClick={prevDefault(this.ok)}
            waiting={this.isSaving}
            data-testid="confirm"
            {...okButtonProps}
          />
        </div>
      </Dialog>
    );
  }
}

export const ConfirmDialog = withInjectables<Dependencies, ConfirmDialogProps>(NonInjectedConfirmDialog, {
  getProps: (di, props) => ({
    ...props,
    state: di.inject(confirmDialogStateInjectable),
    showErrorNotification: di.inject(showErrorNotificationInjectable),
  }),
});
