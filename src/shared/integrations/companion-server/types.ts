export type AuthToken = {
  appId: string;
  appVersion: string;
  appName: string;
  id: string;
  token: string;
  metadata: {
    version: number;
  };
};

export type CompanionSummary = Pick<AuthToken, "id" | "appId" | "appName" | "appVersion">;

/** Prefix of the argument that carries the encoded app name to the authorization window. It must not start with "-" or "/". */
export const COMPANION_APP_NAME_ARGUMENT = "ytmd-companion-app-name=";
