/** Provider-only contract; no private market journal storage is imported here. */
export interface AssistantProviderStatus {
  configured: boolean;
  status: "not_configured" | "ready" | "auth_required" | "unavailable";
  activeAccountLabel: string | null;
  activeAccountId?: string | null;
  provider?: string | null;
  model?: string | null;
  accounts?: Array<{
    id: string;
    label: string;
    status: "ready" | "auth_required";
  }>;
  connectionReason?: "approval_required" | "sign_in_required" | null;
  canConnect?: boolean;
  registrationMode?: "approved-private" | "personal-local" | "opensource-selfhosted";
  registrations?: Array<{
    id: string;
    label: string;
    hasAccount?: boolean;
    status: "registered" | "connected";
  }>;
}
export interface AssistantGenerationInput {
  kind: "chat" | "daily" | "summary";
  instructions: string;
  input: string;
  signal?: AbortSignal;
  expectedAccountId?: string;
}
export interface AssistantGenerationResult {
  text: string;
  model: string;
  accountId: string;
  provider: string;
  requestId?: string;
}
