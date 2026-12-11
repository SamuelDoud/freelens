/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { requestFromChannelInjectionToken, sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { showInfoNotificationInjectable } from "@freelensapp/notifications";
import { getInjectable } from "@ogre-tools/injectable";
import { dismissCrashChannel, takeCrashOffersChannel } from "../common/channels";
import openBugReportComposerInjectable from "./open-bug-report-composer.injectable";

/**
 * Asks the main process for the crashes not offered yet and offers each: a notice that does not
 * block, with "Send a report…", which opens the composer with the crash attached, and "Not now".
 */
const offerCrashReportsInjectable = getInjectable({
  id: "bug-reports-offer-crash-reports",
  instantiate: (di) => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const sendMessage = di.inject(sendMessageToChannelInjectionToken);
    const showInfoNotification = di.inject(showInfoNotificationInjectable);
    const openComposer = di.inject(openBugReportComposerInjectable);

    return async () => {
      for (const offer of await requestFromChannel(takeCrashOffersChannel)) {
        const close = showInfoNotification(
          <div className="flex flex-col gap-2" data-testid="crash-report-offer">
            <b>{offer.title}</b>
            <p>You can send a report about it. You will see everything it holds before it is sent.</p>
            <div className="flex gap-2">
              <Button
                primary
                label="Send a report…"
                onClick={() => {
                  close();
                  openComposer(offer.id);
                }}
              />
              <Button
                outlined
                label="Not now"
                onClick={() => {
                  close();
                  sendMessage(dismissCrashChannel, { crashId: offer.id });
                }}
              />
            </div>
          </div>,
          { id: `crash-report-offer-${offer.id}`, timeout: 0 },
        );
      }
    };
  },
});

export default offerCrashReportsInjectable;
