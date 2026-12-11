/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// App's common configuration for any process (main, renderer, build pipeline, etc.)
export const defaultThemePreference = "freelens";
export const defaultThemeVariantPreference = "system";
export const defaultFontSize = 12;
export const defaultTerminalFontFamily = "RobotoMono";
export const defaultEditorFontFamily = "RobotoMono";

// Apis
export const apiPrefix = "/api"; // local router apis
export const apiKubePrefix = "/api-kube"; // k8s cluster apis

// Links. This build is a fork: what is about this build points at the fork, what is about
// Freelens in general points upstream.
export const forkRepository = "SamuelDoud/freelens";
export const forkRepositoryUrl = `https://github.com/${forkRepository}` as string;
export const releasesUrl = `${forkRepositoryUrl}/releases` as string;
export const bugReportsUrl = "https://freelens.doud.sh/bug-reports" as string;
// The fork's repository takes no issues: problems with this build are reported to the receiver.
export const issuesTrackerUrl = bugReportsUrl;
export const docsUrl = `${forkRepositoryUrl}#readme` as string;
export const upstreamRepositoryUrl = "https://github.com/freelensapp/freelens" as string;
export const supportUrl = upstreamRepositoryUrl;
export const forumsUrl = `${upstreamRepositoryUrl}/discussions` as string;
