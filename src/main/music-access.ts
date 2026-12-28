import type { StoreSchema } from "../shared/store/schema";

function urlIsGoogleAccountsDomain(url: URL): boolean {
  // https://www.google.com/supported_domains
  // prettier-ignore
  const supportedDomains = [".google.com",".google.ad",".google.ae",".google.com.af",".google.com.ag",".google.al",".google.am",".google.co.ao",".google.com.ar",".google.as",".google.at",".google.com.au",".google.az",".google.ba",".google.com.bd",".google.be",".google.bf",".google.bg",".google.com.bh",".google.bi",".google.bj",".google.com.bn",".google.com.bo",".google.com.br",".google.bs",".google.bt",".google.co.bw",".google.by",".google.com.bz",".google.ca",".google.cd",".google.cf",".google.cg",".google.ch",".google.ci",".google.co.ck",".google.cl",".google.cm",".google.cn",".google.com.co",".google.co.cr",".google.com.cu",".google.cv",".google.com.cy",".google.cz",".google.de",".google.dj",".google.dk",".google.dm",".google.com.do",".google.dz",".google.com.ec",".google.ee",".google.com.eg",".google.es",".google.com.et",".google.fi",".google.com.fj",".google.fm",".google.fr",".google.ga",".google.ge",".google.gg",".google.com.gh",".google.com.gi",".google.gl",".google.gm",".google.gr",".google.com.gt",".google.gy",".google.com.hk",".google.hn",".google.hr",".google.ht",".google.hu",".google.co.id",".google.ie",".google.co.il",".google.im",".google.co.in",".google.iq",".google.is",".google.it",".google.je",".google.com.jm",".google.jo",".google.co.jp",".google.co.ke",".google.com.kh",".google.ki",".google.kg",".google.co.kr",".google.com.kw",".google.kz",".google.la",".google.com.lb",".google.li",".google.lk",".google.co.ls",".google.lt",".google.lu",".google.lv",".google.com.ly",".google.co.ma",".google.md",".google.me",".google.mg",".google.mk",".google.ml",".google.com.mm",".google.mn",".google.com.mt",".google.mu",".google.mv",".google.mw",".google.com.mx",".google.com.my",".google.co.mz",".google.com.na",".google.com.ng",".google.com.ni",".google.ne",".google.nl",".google.no",".google.com.np",".google.nr",".google.nu",".google.co.nz",".google.com.om",".google.com.pa",".google.com.pe",".google.com.pg",".google.com.ph",".google.com.pk",".google.pl",".google.pn",".google.com.pr",".google.ps",".google.pt",".google.com.py",".google.com.qa",".google.ro",".google.ru",".google.rw",".google.com.sa",".google.com.sb",".google.sc",".google.se",".google.com.sg",".google.sh",".google.si",".google.sk",".google.com.sl",".google.sn",".google.so",".google.sm",".google.sr",".google.st",".google.com.sv",".google.td",".google.tg",".google.co.th",".google.com.tj",".google.tl",".google.tm",".google.tn",".google.to",".google.com.tr",".google.tt",".google.com.tw",".google.co.tz",".google.com.ua",".google.co.ug",".google.co.uk",".google.com.uy",".google.co.uz",".google.com.vc",".google.co.ve",".google.co.vi",".google.com.vn",".google.vu",".google.ws",".google.rs",".google.co.za",".google.co.zm",".google.co.zw",".google.cat"];
  if (!url.hostname.startsWith("accounts.")) return false;
  return supportedDomains.includes(url.hostname.slice("accounts".length));
}

function httpsURL(input: string): URL | null {
  if (typeof input !== "string" || !URL.canParse(input)) return null;
  const url = new URL(input);
  return url.protocol === "https:" && !url.port && !url.username && !url.password ? url : null;
}

export function isMusicPage(input: string): boolean {
  return httpsURL(input)?.hostname === "music.youtube.com";
}

export function musicNavigation(input: string): URL | null {
  const url = httpsURL(input);
  if (!url) return null;
  if (["music.youtube.com", "consent.youtube.com", "accounts.youtube.com"].includes(url.hostname) || urlIsGoogleAccountsDomain(url)) return url;
  if (["www.youtube.com", "youtube.com"].includes(url.hostname) && ["/signin", "/premium", "/musicpremium", "/signin_prompt"].includes(url.pathname))
    return url;
  return null;
}

// Don't pass arbitrary page-supplied schemes, subdomains or redirectors to the OS.
const browserHosts = new Set([
  "youtube.com",
  "www.youtube.com",
  "music.youtube.com",
  "accounts.google.com",
  "myaccount.google.com",
  "policies.google.com",
  "support.google.com"
]);
export function externalMusicLink(input: string): string | null {
  const url = httpsURL(input);
  if (!url || !browserHosts.has(url.hostname) || /^\/redirect(?:\/|$)/i.test(url.pathname)) return null;
  return url.href;
}

// Navigation errors may include full sign-in URLs, search terms, or local file paths.
// Keep the surrounding diagnostic (including its stack frames) without the address.
export function redactDiagnosticURLs(text: string): string {
  return text.replace(/\b(https?|ytmd|file):\/\/\S+/gi, "$1://[REDACTED]");
}

// Keep local paths, window positions, credentials and shortcut bindings out of the remote renderer.
export function musicSettings({ state, appearance, playback, shortcuts }: Readonly<StoreSchema>) {
  const { lastUrl, lastVideoId, lastPlaylistId, lastVideoProgress } = state;
  const { smallDisplayMode, alwaysShowVolumeSlider, centeredPlayerControls, themePreset, compactMode } = appearance;
  return {
    state: { lastUrl, lastVideoId, lastPlaylistId, lastVideoProgress },
    appearance: { smallDisplayMode, alwaysShowVolumeSlider, centeredPlayerControls, themePreset, compactMode },
    playback: { autoSkipAds: playback.autoSkipAds ?? true, continueWhereYouLeftOff: playback.continueWhereYouLeftOff, equalizer: playback.equalizer },
    shortcuts: { volumeDelta: shortcuts.volumeDelta }
  };
}
