/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RenderResult } from "@testing-library/react";
import type { Mock, Mocked } from "vitest";
import "@testing-library/jest-dom/vitest";

import { KubeObject } from "@freelensapp/kube-object";
import { getInjectable } from "@ogre-tools/injectable";
import userEvent from "@testing-library/user-event";
import { computed, runInAction } from "mobx";
import directoryForTempInjectable from "../../../common/app-paths/directory-for-temp/directory-for-temp.injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../common/cluster/cluster";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import clustersStateInjectable from "../../../features/cluster/storage/common/state.injectable";
import activeEntityIdInjectable from "../../api/catalog/entity/active-entity-id.injectable";
import activeEntityInternalClusterInjectable from "../../api/catalog/entity/get-active-cluster-entity.injectable";
import hostedClusterIdInjectable from "../../cluster-frame-context/hosted-cluster-id.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import { ConfirmDialog } from "../confirm-dialog";
import createEditResourceTabInjectable from "../dock/edit-resource/edit-resource-tab.injectable";
import hideDetailsInjectable from "../kube-detail-params/hide-details.injectable";
import { renderFor } from "../test-utils/renderFor";
import { KubeObjectMenu } from "./index";
import kubeObjectDeleteServiceInjectable from "./kube-object-delete-service.injectable";
import { kubeObjectMenuItemInjectionToken } from "./kube-object-menu-item-injection-token";
import onKubeObjectContextMenuOpenInjectable from "./on-context-menu-open.injectable";

import type { DiContainer } from "@ogre-tools/injectable";
import type { UserEvent } from "@testing-library/user-event";

import type { ApiManager } from "../../../common/k8s-api/api-manager";
import type { DiRender } from "../test-utils/renderFor";
import type { KubeObjectDeleteService } from "./kube-object-delete-service.injectable";

// TODO: make `animated={false}` not required to make tests deterministic
describe("kube-object-menu", () => {
  let di: DiContainer;
  let render: DiRender;
  let user: UserEvent;

  beforeEach(() => {
    di = getDiForUnitTesting();

    di.override(hostedClusterIdInjectable, () => "some-cluster-id");
    di.override(directoryForUserDataInjectable, () => "/some-directory-for-user-data");
    di.override(directoryForTempInjectable, () => "/some-directory-for-temp");

    di.inject(clustersStateInjectable).set(
      "some-cluster-id",
      new Cluster({
        id: "some-cluster-id",
        contextName: "some-context-name",
        kubeConfigPath: "/some-path-to-a-kubeconfig",
      }),
    );
    di.override(activeEntityIdInjectable, () => computed(() => "some-cluster-id"));

    runInAction(() => {
      di.register(someMenuItemInjectable, someOtherMenuItemInjectable, someAnotherMenuItemInjectable);
    });

    render = renderFor(di);

    di.override(
      apiManagerInjectable,
      () =>
        ({
          getStore: (api: any) => ({
            getByPath: (path: string) => null, // Return null to use the original object
            remove: vi.fn(),
          }),
        }) as ApiManager,
    );

    di.override(hideDetailsInjectable, () => () => {});

    di.override(createEditResourceTabInjectable, () => () => "irrelevant");

    user = userEvent.setup();
  });

  it("given no cluster, does not crash", () => {
    di.override(activeEntityInternalClusterInjectable, () => computed(() => undefined));

    expect(() => {
      render(<KubeObjectMenu object={null as never} toolbar={true} />);
    }).not.toThrow();
  });

  it("given no kube object, renders", () => {
    const { baseElement } = render(<KubeObjectMenu object={null as never} toolbar={true} />);

    expect(baseElement).toMatchSnapshot();
  });

  describe("given kube object", () => {
    let result: RenderResult;
    let kubeObjectDeleteServiceMock: Mocked<KubeObjectDeleteService>;

    beforeEach(async () => {
      const objectStub = KubeObject.create({
        apiVersion: "some-api-version",
        kind: "some-kind",
        metadata: {
          uid: "some-uid",
          name: "some-name",
          resourceVersion: "some-resource-version",
          namespace: "some-namespace",
          selfLink: "/foo",
        },
      });

      kubeObjectDeleteServiceMock = {
        delete: vi.fn().mockResolvedValue({ outcome: { result: "succeeded" } }),
      };

      di.override(kubeObjectDeleteServiceInjectable, () => kubeObjectDeleteServiceMock);

      result = render(
        <div>
          <ConfirmDialog animated={false} />

          <KubeObjectMenu object={objectStub} toolbar={true} />
        </div>,
      );
    });

    it("renders", () => {
      expect(result.baseElement).toMatchSnapshot();
    });

    it("does not open a confirmation dialog yet", () => {
      expect(screen.queryByTestId("confirmation-dialog")).toBeNull();
    });

    describe("when rerendered with different kube object", () => {
      beforeEach(() => {
        const newObjectStub = KubeObject.create({
          apiVersion: "some-other-api-version",
          kind: "some-other-kind",
          metadata: {
            uid: "some-other-uid",
            name: "some-other-name",
            resourceVersion: "some-other-resource-version",
            namespace: "some-other-namespace",
            selfLink: "/some-other-api-version/some-other-kind/some-other-namespace/some-other-name",
          },
        });

        result.rerender(
          <div>
            <ConfirmDialog animated={false} />

            <KubeObjectMenu object={newObjectStub} toolbar={true} />
          </div>,
        );
      });

      it("renders", () => {
        expect(result.baseElement).toMatchSnapshot();
      });

      describe("when removing new kube object", () => {
        beforeEach(async () => {
          await user.click(
            await screen.findByTestId(
              "menu-action-delete-for-/some-other-api-version/some-other-kind/some-other-namespace/some-other-name",
            ),
          );
        });

        it("asks the delete service to delete the new object", () => {
          expect(kubeObjectDeleteServiceMock.delete).toHaveBeenCalledWith(
            expect.objectContaining({ metadata: expect.objectContaining({ name: "some-other-name" }) }),
            "delete",
            expect.objectContaining({ labelOk: "Delete" }),
          );
        });
      });
    });

    describe("when removing kube object", () => {
      beforeEach(async () => {
        await user.click(await screen.findByTestId("menu-action-delete-for-/foo"));
      });

      // The change pipeline opens the confirmation, with the deletion's dry run, once it ran.
      it("asks the delete service to delete it, with its confirmation", () => {
        expect(kubeObjectDeleteServiceMock.delete).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({
              name: "some-name",
              namespace: "some-namespace",
              selfLink: "/foo",
            }),
          }),
          "delete",
          expect.objectContaining({ labelOk: "Delete" }),
        );
      });
    });
  });

  describe("given kube object with namespace", () => {
    let baseElement: Element;

    beforeEach(async () => {
      const objectStub = KubeObject.create({
        apiVersion: "some-api-version",
        kind: "some-kind",
        metadata: {
          uid: "some-uid",
          name: "some-name",
          resourceVersion: "some-resource-version",
          namespace: "some-namespace",
          selfLink: "/foo",
        },
      });

      ({ baseElement } = render(
        <div>
          <ConfirmDialog animated={false} />

          <KubeObjectMenu object={objectStub} toolbar={true} removeAction={() => {}} />
        </div>,
      ));
    });

    it("when removing kube object, renders confirmation dialog with namespace", async () => {
      const menuItem = await screen.findByTestId("menu-action-delete-for-/foo");

      await user.click(menuItem);

      expect(baseElement).toMatchSnapshot();
    });
  });

  describe("given the menu of a row, which is not a toolbar", () => {
    const createObject = (resourceVersion: string) =>
      KubeObject.create({
        apiVersion: "some-api-version",
        kind: "some-kind",
        metadata: { uid: "some-uid", name: "some-name", resourceVersion, selfLink: "/foo" },
      });
    const itemOnClick = vi.fn();
    let latestObject: KubeObject;
    let getByPath: Mock<(path: string) => KubeObject>;
    let result: RenderResult;

    const rerenderWith = (object: KubeObject) => {
      latestObject = object;
      result.rerender(<KubeObjectMenu object={object} />);
    };
    const open = () => user.click(screen.getByTestId("icon-for-menu-actions-for-kube-object-menu-for-some-uid"));

    beforeEach(() => {
      itemOnClick.mockClear();
      latestObject = createObject("1");
      getByPath = vi.fn(() => latestObject);
      di.override(apiManagerInjectable, () => ({ getStore: () => ({ getByPath }) }) as never);
      di.override(onKubeObjectContextMenuOpenInjectable, () => (object, { menuItems }) => {
        menuItems.push({ title: `Item of ${object.getResourceVersion()}`, icon: "edit", onClick: itemOnClick });
      });
      result = render(<KubeObjectMenu object={latestObject} />);
    });

    it("does not look the object up while it is closed, also when the object changes", () => {
      rerenderWith(createObject("2"));

      expect(getByPath).not.toHaveBeenCalled();
    });

    it("shows the items of the current object when it opens, and when the object changes while it is open", async () => {
      rerenderWith(createObject("2"));
      await open();
      expect(await screen.findByTestId("menu-action-item-of 2-for-/foo")).toBeInTheDocument();

      rerenderWith(createObject("3"));
      expect(await screen.findByTestId("menu-action-item-of 3-for-/foo")).toBeInTheDocument();
    });

    it("passes the latest object of the store to the clicked item", async () => {
      await open();

      latestObject = createObject("2");
      await user.click(await screen.findByTestId("menu-action-item-of 1-for-/foo"));

      expect(itemOnClick).toHaveBeenCalledWith(latestObject);
    });
  });

  describe("given kube object without namespace", () => {
    let baseElement: Element;

    beforeEach(async () => {
      const objectStub = KubeObject.create({
        apiVersion: "some-api-version",
        kind: "some-kind",
        metadata: {
          uid: "some-uid",
          name: "some-name",
          resourceVersion: "some-resource-version",
          namespace: undefined,
          selfLink: "/foo",
        },
      });

      ({ baseElement } = render(
        <div>
          <ConfirmDialog animated={false} />

          <KubeObjectMenu object={objectStub} toolbar={true} removeAction={() => {}} />
        </div>,
      ));
    });

    it("when removing kube object, renders confirmation dialog without namespace", async () => {
      const menuItem = await screen.findByTestId("menu-action-delete-for-/foo");

      await user.click(menuItem);

      expect(baseElement).toMatchSnapshot();
    });
  });
});

const MenuItemComponent = () => <li>Some menu item</li>;

const someMenuItemInjectable = getInjectable({
  id: "some-menu-item",

  instantiate: () => ({
    apiVersions: ["some-api-version"],
    kind: "some-kind",
    Component: MenuItemComponent,
    enabled: computed(() => true),
    orderNumber: 1,
  }),

  injectionToken: kubeObjectMenuItemInjectionToken,
});

const someOtherMenuItemInjectable = getInjectable({
  id: "some-other-menu-item",

  instantiate: () => ({
    apiVersions: ["some-unrelated-api-version"],
    kind: "some-kind",
    Component: MenuItemComponent,
    enabled: computed(() => true),
    orderNumber: 1,
  }),

  injectionToken: kubeObjectMenuItemInjectionToken,
});

const someAnotherMenuItemInjectable = getInjectable({
  id: "some-another-menu-item",

  instantiate: () => ({
    apiVersions: ["some-api-version"],
    kind: "some-unrelated-kind",
    Component: MenuItemComponent,
    enabled: computed(() => true),
    orderNumber: 1,
  }),

  injectionToken: kubeObjectMenuItemInjectionToken,
});
