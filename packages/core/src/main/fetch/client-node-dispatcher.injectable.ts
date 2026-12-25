/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { Agent } from "undici";
import freelensProxyCertificateInjectable from "../../common/certificate/freelens-proxy-certificate.injectable";
import freelensProxyTokenInjectable from "../freelens-proxy/freelens-proxy-token.injectable";
import { withBearerToken } from "./freelens-proxy-agent";

import type { Dispatcher } from "undici";

/**
 * The dispatcher of the requests of `@kubernetes/client-node` to freelens-proxy.
 *
 * It has an agent, and so a connection, of its own. The requests that go through `freelensProxyDispatcherInjectable`
 * name a cluster in their `Host` header or have none, and undici takes the TLS server name from that header. When the
 * name changes it opens a new connection, but only once all requests on the old one have ended, and it fails the ones
 * that are queued by then. A watch of client-node, which stays open for minutes, would hold up all of them. The
 * requests of client-node have no `Host` header, so the name never changes here.
 */
const clientNodeDispatcherInjectable = getInjectable({
  id: "client-node-dispatcher",
  instantiate: (di) => {
    const freelensProxyCertificate = di.inject(freelensProxyCertificateInjectable);
    const token = di.inject(freelensProxyTokenInjectable);
    let dispatcher: Dispatcher | undefined;

    return () =>
      (dispatcher ??= new Agent({ connect: { ca: freelensProxyCertificate.get().cert } }).compose(
        withBearerToken(token.value),
      ));
  },
});

export default clientNodeDispatcherInjectable;
