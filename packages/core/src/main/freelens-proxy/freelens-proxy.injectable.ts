/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { createProxyServer } from "http-proxy-3";
import emitAppEventInjectable from "../../common/app-event-bus/emit-event.injectable";
import freelensProxyCertificateInjectable from "../../common/certificate/freelens-proxy-certificate.injectable";
import contentSecurityPolicyInjectable from "../../common/vars/content-security-policy.injectable";
import freelensServerRouteInjectable from "../../features/freelens-server/main/freelens-server-route.injectable";
import rowsServiceManagerInjectable from "../../features/rows-service/main/rows-service-manager.injectable";
import freelensK8sProxyManagerInjectable from "../cluster/freelens-k8s-proxy-manager.injectable";
import routerInjectable from "../router/router.injectable";
import { FreelensProxy } from "./freelens-proxy";
import freelensProxyPortInjectable from "./freelens-proxy-port.injectable";
import freelensProxyPreferredPortInjectable from "./freelens-proxy-preferred-port.injectable";
import freelensProxyTokenInjectable from "./freelens-proxy-token.injectable";
import getClusterForRequestInjectable from "./get-cluster-for-request.injectable";
import kubeApiUpgradeRequestInjectable from "./proxy-functions/kube-api-upgrade-request.injectable";
import shellApiRequestInjectable from "./proxy-functions/shell-api-request.injectable";
import windowHostCertificatesInjectable from "./window-host-certificates.injectable";

const freelensProxyInjectable = getInjectable({
  id: "freelens-proxy",

  instantiate: (di) =>
    new FreelensProxy({
      router: di.inject(routerInjectable),
      proxy: createProxyServer(),
      kubeApiUpgradeRequest: di.inject(kubeApiUpgradeRequestInjectable),
      shellApiRequest: di.inject(shellApiRequestInjectable),
      getClusterForRequest: di.inject(getClusterForRequestInjectable),
      freelensProxyPort: di.inject(freelensProxyPortInjectable),
      preferredPort: di.inject(freelensProxyPreferredPortInjectable),
      contentSecurityPolicy: di.inject(contentSecurityPolicyInjectable),
      emitAppEvent: di.inject(emitAppEventInjectable),
      logger: di.inject(loggerInjectionToken),
      certificate: di.inject(freelensProxyCertificateInjectable).get(),
      windowHostCertificates: di.inject(windowHostCertificatesInjectable),
      token: di.inject(freelensProxyTokenInjectable),
      getFreelensK8sProxyManager: (cluster) => di.inject(freelensK8sProxyManagerInjectable, cluster),
      getRowsService: (cluster) => di.inject(rowsServiceManagerInjectable, cluster),
      getFreelensServerRoute: (cluster) => di.inject(freelensServerRouteInjectable, cluster),
    }),
});

export default freelensProxyInjectable;
