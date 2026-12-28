export interface Credential {
  id: string;
  provider: string;
  label: string;
  baseUrl: string | null;
  apiKind: string | null;
  keyLast4: string;
  defaultModel: string | null;
  thinkingLevel: string | null;
  isDefault: boolean;
  lastTestStatus: string | null;
  lastTestError: string | null;
  lastTestedAt: string | null;
  createdAt: string;
}

export interface Invite {
  id: string;
  code: string;
  email: string | null;
  note: string | null;
  expiresAt: string;
  usedBy: string | null;
  usedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  registerUrl: string;
}
