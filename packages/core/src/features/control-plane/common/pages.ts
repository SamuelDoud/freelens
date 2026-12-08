/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { catalog } from "./catalog";

import type { CatalogId, ControlPlaneComponent } from "./catalog";

export type ControlPlanePageId =
  | "overview"
  | "apiserver"
  | "flowcontrol"
  | "storage"
  | "scheduler"
  | "controller-manager"
  | "webhooks";

export interface ControlPlanePage {
  readonly id: ControlPlanePageId;
  readonly title: string;
  readonly path: string;
  /** The catalog's components the page shows. */
  readonly components: readonly ControlPlaneComponent[];
}

/** The Control plane page and its subpages, in the sidebar's order. */
export const controlPlanePages: readonly ControlPlanePage[] = [
  { id: "overview", title: "Overview", path: "/control-plane", components: ["health", "resources"] },
  { id: "apiserver", title: "API server", path: "/control-plane/api-server", components: ["apiserver"] },
  { id: "flowcontrol", title: "Flow control", path: "/control-plane/flow-control", components: ["flowcontrol"] },
  { id: "storage", title: "Storage", path: "/control-plane/storage", components: ["storage"] },
  { id: "scheduler", title: "Scheduler", path: "/control-plane/scheduler", components: ["scheduler"] },
  {
    id: "controller-manager",
    title: "Controller manager",
    path: "/control-plane/controller-manager",
    components: ["controller-manager"],
  },
  { id: "webhooks", title: "Webhooks", path: "/control-plane/webhooks", components: ["webhooks"] },
];

export const controlPlanePageOf = (id: ControlPlanePageId): ControlPlanePage =>
  controlPlanePages.find((page) => page.id === id)!;

/** The page that shows a component. */
export const pageOfComponent = (component: ControlPlaneComponent): ControlPlanePage =>
  controlPlanePages.find((page) => page.components.includes(component))!;

/**
 * Whether the provider publishes anything the page shows. The overview always has the readiness
 * checks, and the webhooks page the webhook configurations; with the provider not known yet, every
 * page is shown.
 */
export const isPagePublished = (page: ControlPlanePage, notPublished: readonly CatalogId[] | undefined): boolean => {
  if (!notPublished || page.id === "overview" || page.id === "webhooks") {
    return true;
  }

  const hidden = new Set(notPublished);

  return catalog.some(({ id, component }) => page.components.includes(component) && !hidden.has(id));
};

/** The name `open_view` knows the page by: "control-plane", "control-plane-scheduler". */
export const controlPlaneViewName = (page: ControlPlanePage): string =>
  page.id === "overview" ? "control-plane" : `control-plane-${page.path.split("/").pop()}`;
