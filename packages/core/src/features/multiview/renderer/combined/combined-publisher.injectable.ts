/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { beforeClusterFrameStartsSecondInjectionToken } from "../../../../renderer/before-frame-starts/tokens";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../../renderer/cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterInjectable from "../../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import eventStoreInjectable from "../../../../renderer/components/events/store.injectable";
import namespaceStoreInjectable from "../../../../renderer/components/namespaces/store.injectable";
import nodeStoreInjectable from "../../../../renderer/components/nodes/store.injectable";
import cronJobStoreInjectable from "../../../../renderer/components/workloads-cronjobs/store.injectable";
import daemonSetStoreInjectable from "../../../../renderer/components/workloads-daemonsets/store.injectable";
import deploymentStoreInjectable from "../../../../renderer/components/workloads-deployments/store.injectable";
import jobStoreInjectable from "../../../../renderer/components/workloads-jobs/store.injectable";
import podStoreInjectable from "../../../../renderer/components/workloads-pods/store.injectable";
import replicaSetStoreInjectable from "../../../../renderer/components/workloads-replicasets/store.injectable";
import statefulSetStoreInjectable from "../../../../renderer/components/workloads-statefulsets/store.injectable";
import subscribeStoresInjectable from "../../../../renderer/kube-watch-api/subscribe-stores.injectable";
import navigateInjectable from "../../../../renderer/navigation/navigate.injectable";
import currentRouteInjectable from "../../../../renderer/routes/current-route.injectable";
import clusterCheckFindingsInjectable from "../../../cluster-checks/renderer/findings.injectable";
import { rootOriginOf } from "../../common/combined-protocol";
import multiViewDetailsRouteInjectable from "../../common/multiview-details-route.injectable";
import { CombinedPublisher } from "./combined-publisher";

import type { KubeObjectStore } from "../../../../common/k8s-api/kube-object.store";
import type { CombinedKindId } from "../../common/combined-protocol";

/**
 * Lets a Combined multiview in the root frame list this cluster's objects:
 * the frame answers its messages from the stores it has, through this
 * cluster's own connection.
 */
const combinedPublisherInjectable = getInjectable({
  id: "multiview-combined-publisher",
  instantiate: (di) => ({
    run: () => {
      const cluster = di.inject(hostedClusterInjectable);

      if (!cluster || window.parent === window) {
        return;
      }

      const rootOrigin = rootOriginOf(window.location, cluster.id);
      const stores: Partial<Record<CombinedKindId, KubeObjectStore<any, any, any>>> = {
        pods: di.inject(podStoreInjectable),
        deployments: di.inject(deploymentStoreInjectable),
        statefulsets: di.inject(statefulSetStoreInjectable),
        daemonsets: di.inject(daemonSetStoreInjectable),
        replicasets: di.inject(replicaSetStoreInjectable),
        jobs: di.inject(jobStoreInjectable),
        cronjobs: di.inject(cronJobStoreInjectable),
        nodes: di.inject(nodeStoreInjectable),
        namespaces: di.inject(namespaceStoreInjectable),
        events: di.inject(eventStoreInjectable),
      };
      const subscribeStores = di.inject(subscribeStoresInjectable);
      const context = di.inject(clusterFrameContextForNamespacedResourcesInjectable);
      const checks = di.inject(clusterCheckFindingsInjectable);
      const navigate = di.inject(navigateInjectable);
      const currentRoute = di.inject(currentRouteInjectable);
      const detailsRoute = di.inject(multiViewDetailsRouteInjectable);

      const publisher = new CombinedPublisher({
        post: (message) => window.parent.postMessage(message, rootOrigin),
        storeOf: (kind) => stores[kind],
        subscribe: (kind, namespaces, onLoadFailure) => {
          const store = stores[kind];

          return store
            ? subscribeStores([store], { namespaces: namespaces ? [...namespaces] : undefined, onLoadFailure })
            : () => {};
        },
        selectsEveryNamespace: () => context.hasSelectedAll,
        allNamespaces: () => context.allNamespaces,
        namespacesKnown: () => {
          const namespaceStore = stores.namespaces;

          // The namespaces the user listed in the cluster's settings are never loaded.
          return Boolean(
            cluster.accessibleNamespaces.length || namespaceStore?.isLoaded || namespaceStore?.failedLoading,
          );
        },
        findings: {
          run: () => checks.run("background"),
          current: () => checks.findings.get(),
          isLoaded: () => checks.isLoaded.get(),
          titleOf: (checkId) => checks.checkById.get().get(checkId)?.title ?? checkId,
        },
        showDetails: (selfLink) =>
          navigate(selfLink ? `${detailsRoute.path}?object=${encodeURIComponent(selfLink)}` : detailsRoute.path),
        open: (path) => navigate(path),
        leave: () => {
          if (currentRoute.get() === detailsRoute) {
            navigate("/");
          }
        },
      });

      window.addEventListener("message", (event) => {
        if (event.source === window.parent && event.origin === rootOrigin) {
          publisher.receive(event.data);
        }
      });
      window.addEventListener("pagehide", () => publisher.stop());
      publisher.start();
    },
  }),
  injectionToken: beforeClusterFrameStartsSecondInjectionToken,
});

export default combinedPublisherInjectable;
