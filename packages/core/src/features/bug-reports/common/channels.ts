/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

import type { ComposedReport, ComposeOptions, CrashOffer, SendResult } from "./report";

/** The main process builds the body the composer previews, and keeps it to send as it is */
export const composeReportChannel = getRequestChannel<ComposeOptions, ComposedReport>("bug-reports:compose");

/** Sends the body composed under this id: nothing else can be sent */
export const sendReportChannel = getRequestChannel<{ id: string }, SendResult>("bug-reports:send");

/** Opens the composer in the window, with a crash attached or not */
export const openComposerChannel = getMessageChannel<{ crashId?: string }>("bug-reports:open-composer");

/** The crashes not yet offered, which the window then offers; asking marks them offered */
export const takeCrashOffersChannel = getRequestChannel<void, CrashOffer[]>("bug-reports:take-crash-offers");

/** A crash was recorded: the window asks for the offers */
export const crashRecordedChannel = getMessageChannel<void>("bug-reports:crash-recorded");

/** The user declined to send a report about a crash */
export const dismissCrashChannel = getMessageChannel<{ crashId: string }>("bug-reports:dismiss-crash");

/** The crash the composer has attached, for its label */
export const getCrashOfferChannel = getRequestChannel<{ crashId: string }, CrashOffer | undefined>(
  "bug-reports:get-crash",
);
