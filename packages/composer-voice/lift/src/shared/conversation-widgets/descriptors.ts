import type { WidgetDescriptor } from "../widget-shell";

export const consentApprovalWidgetDescriptor = {
  id: "consent-approval",
  title: "Consent approval",
  defaultRect: { x: 0, y: 0, width: 960, height: 132 },
  constraints: { minWidth: 320, minHeight: 104 },
  surfaces: ["*"],
} satisfies WidgetDescriptor;

export const workspaceRequestWidgetDescriptor = {
  id: "workspace-request",
  title: "Workspace request",
  defaultRect: { x: 0, y: 0, width: 960, height: 132 }, // token-exempt — neutral widget specimen boundary
  constraints: { minWidth: 320, minHeight: 104 }, // token-exempt — neutral widget specimen boundary
  surfaces: ["*"],
} satisfies WidgetDescriptor;

export const operatorAskWidgetDescriptor = {
  id: "operator-ask",
  title: "Operator ask",
  defaultRect: { x: 0, y: 132, width: 960, height: 168 },
  constraints: { minWidth: 320, minHeight: 132 },
  surfaces: ["*"],
} satisfies WidgetDescriptor;

export const conversationHeaderWidgetDescriptor = {
  id: "conversation-header",
  title: "Conversation header",
  defaultRect: { x: 0, y: 0, width: 960, height: 48 }, // token-exempt — neutral widget specimen boundary
  constraints: { minWidth: 320, minHeight: 48 }, // token-exempt — compact header containment
  surfaces: ["*"],
} satisfies WidgetDescriptor;
