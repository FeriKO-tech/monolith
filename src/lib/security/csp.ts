// ECHOLITH - Single-Source Content-Security-Policy-Report-Only Policy Builder
// Pure module without runtime side effects; shared by next.config.ts and verified against firebase.json.

export const CSP_REPORT_ONLY_HEADER_NAME = 'Content-Security-Policy-Report-Only' as const;

export const CSP_REPORT_URI = 'https://monolith-node.duckdns.org/api/csp-report' as const;

export interface CspDirectiveMap {
  readonly 'default-src': readonly string[];
  readonly 'object-src': readonly string[];
  readonly 'base-uri': readonly string[];
  readonly 'form-action': readonly string[];
  readonly 'frame-ancestors': readonly string[];
  readonly 'script-src': readonly string[];
  readonly 'style-src': readonly string[];
  readonly 'font-src': readonly string[];
  readonly 'img-src': readonly string[];
  readonly 'media-src': readonly string[];
  readonly 'connect-src': readonly string[];
  readonly 'worker-src': readonly string[];
  readonly 'frame-src': readonly string[];
  readonly 'report-uri': readonly string[];
}

export const CSP_REPORT_ONLY_DIRECTIVES: CspDirectiveMap = {
  'default-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'self'"],
  'script-src': [
    "'self'",
    "'unsafe-inline'",
    "'wasm-unsafe-eval'",
    'https://apis.google.com',
    'https://www.gstatic.com',
    'https://www.youtube.com',
    'https://s.ytimg.com',
  ],
  'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  'font-src': ["'self'", 'data:', 'https://fonts.gstatic.com'],
  'img-src': [
    "'self'",
    'data:',
    'blob:',
    'https://monolith-node.duckdns.org',
    'https://i.ytimg.com',
    'https://img.youtube.com',
    'https://lh3.googleusercontent.com',
    'https://yt3.ggpht.com',
    'https://yt3.googleusercontent.com',
    'https://*.sndcdn.com',
    'https://*.audius.co',
    'https://*.audius.org',
    'https://*.mzstatic.com',
    'https://*.dzcdn.net',
    'https://i.scdn.co',
  ],
  'media-src': [
    "'self'",
    'blob:',
    'data:',
    'https://monolith-node.duckdns.org',
    'https://*.googlevideo.com',
    'https://*.sndcdn.com',
    'https://*.audius.co',
  ],
  'connect-src': [
    "'self'",
    'blob:',
    'data:',
    'http://localhost:*',
    'http://127.0.0.1:*',
    'https://monolith-node.duckdns.org',
    'https://*.googleapis.com',
    'https://*.firebaseio.com',
    'wss://*.firebaseio.com',
    'https://*.firebaseapp.com',
    'https://api.audius.co',
    'https://*.audius.co',
    'https://lrclib.net',
    'https://api.github.com',
    'https://raw.githubusercontent.com',
    'https://huggingface.co',
    'https://*.huggingface.co',
    'https://cdn-lfs.hf.co',
    'https://cdn-lfs-us-1.hf.co',
    'https://cdn.jsdelivr.net',
  ],
  'worker-src': ["'self'", 'blob:'],
  'frame-src': [
    "'self'",
    'https://www.youtube.com',
    'https://www.youtube-nocookie.com',
    'https://accounts.google.com',
    'https://echolith.firebaseapp.com',
    'https://monolith-audio.firebaseapp.com',
  ],
  'report-uri': [CSP_REPORT_URI],
};

export function buildCspReportOnlyHeader(
  directives: CspDirectiveMap = CSP_REPORT_ONLY_DIRECTIVES
): string {
  return (Object.entries(directives) as Array<[keyof CspDirectiveMap, readonly string[]]>)
    .map(([key, values]) => `${key} ${values.join(' ')}`)
    .join('; ');
}

export function getCspReportOnlyHeaderEntry(): {
  key: typeof CSP_REPORT_ONLY_HEADER_NAME;
  value: string;
} {
  return {
    key: CSP_REPORT_ONLY_HEADER_NAME,
    value: buildCspReportOnlyHeader(),
  };
}
