export type WindowsEventArguments = {
  minimized: boolean;
  maximized: boolean;
  fullscreen: boolean;
};

export type DownloadCheck = {
  status: "match" | "mismatch" | "unavailable" | "unsupported" | "cancelled";
  name?: string;
  sha256?: string;
};
