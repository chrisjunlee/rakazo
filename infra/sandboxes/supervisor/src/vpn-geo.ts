import { existsSync } from "node:fs";
import type Docker from "dockerode";
import { runContainerCommand } from "./exec.js";
import { lookupMmdbCity } from "./mmdb-reader.js";

export interface VpnGeoProfile {
  countryCode: string;
  timezone: string;
  language: string;
  acceptLanguage: string;
  city?: string;
}

export interface VpnGeoInput {
  countryCode?: string | null;
  serverLabel?: string | null;
  profileName?: string | null;
  exitIp?: string | null;
  mmdbPath?: string | null;
}

export const GEO_PROFILE_CONTAINER_PATH = "/tmp/rakazo/geo-profile.json";

const DEFAULT_MMDB_PATHS = [
  "/data/GeoLite2-City.mmdb",
  "/usr/share/GeoIP/GeoLite2-City.mmdb",
] as const;

const COUNTRY_GEO_TABLE: Readonly<Record<string, Omit<VpnGeoProfile, "countryCode">>> = {
  AE: { timezone: "Asia/Dubai", language: "en-AE", acceptLanguage: "en-AE,en;q=0.9,ar;q=0.8" },
  AR: {
    timezone: "America/Argentina/Buenos_Aires",
    language: "es-AR",
    acceptLanguage: "es-AR,es;q=0.9,en-US;q=0.8",
  },
  AT: {
    timezone: "Europe/Vienna",
    language: "de-AT",
    acceptLanguage: "de-AT,de;q=0.9,en-US;q=0.8",
  },
  AU: { timezone: "Australia/Sydney", language: "en-AU", acceptLanguage: "en-AU,en;q=0.9" },
  BE: {
    timezone: "Europe/Brussels",
    language: "nl-BE",
    acceptLanguage: "nl-BE,nl;q=0.9,fr-BE;q=0.8,en-US;q=0.7",
  },
  BG: { timezone: "Europe/Sofia", language: "bg-BG", acceptLanguage: "bg-BG,bg;q=0.9,en-US;q=0.8" },
  BR: {
    timezone: "America/Sao_Paulo",
    language: "pt-BR",
    acceptLanguage: "pt-BR,pt;q=0.9,en-US;q=0.8",
  },
  CA: {
    timezone: "America/Toronto",
    language: "en-CA",
    acceptLanguage: "en-CA,en;q=0.9,fr-CA;q=0.8",
  },
  CH: {
    timezone: "Europe/Zurich",
    language: "de-CH",
    acceptLanguage: "de-CH,de;q=0.9,fr-CH;q=0.8,en-US;q=0.7",
  },
  CL: {
    timezone: "America/Santiago",
    language: "es-CL",
    acceptLanguage: "es-CL,es;q=0.9,en-US;q=0.8",
  },
  CO: {
    timezone: "America/Bogota",
    language: "es-CO",
    acceptLanguage: "es-CO,es;q=0.9,en-US;q=0.8",
  },
  CZ: {
    timezone: "Europe/Prague",
    language: "cs-CZ",
    acceptLanguage: "cs-CZ,cs;q=0.9,en-US;q=0.8",
  },
  DE: {
    timezone: "Europe/Berlin",
    language: "de-DE",
    acceptLanguage: "de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7",
  },
  DK: {
    timezone: "Europe/Copenhagen",
    language: "da-DK",
    acceptLanguage: "da-DK,da;q=0.9,en-US;q=0.8",
  },
  EE: {
    timezone: "Europe/Tallinn",
    language: "et-EE",
    acceptLanguage: "et-EE,et;q=0.9,en-US;q=0.8",
  },
  ES: {
    timezone: "Europe/Madrid",
    language: "es-ES",
    acceptLanguage: "es-ES,es;q=0.9,en-US;q=0.8",
  },
  FI: {
    timezone: "Europe/Helsinki",
    language: "fi-FI",
    acceptLanguage: "fi-FI,fi;q=0.9,en-US;q=0.8",
  },
  FR: { timezone: "Europe/Paris", language: "fr-FR", acceptLanguage: "fr-FR,fr;q=0.9,en-US;q=0.8" },
  GB: { timezone: "Europe/London", language: "en-GB", acceptLanguage: "en-GB,en;q=0.9" },
  GR: {
    timezone: "Europe/Athens",
    language: "el-GR",
    acceptLanguage: "el-GR,el;q=0.9,en-US;q=0.8",
  },
  HK: {
    timezone: "Asia/Hong_Kong",
    language: "zh-HK",
    acceptLanguage: "zh-HK,zh;q=0.9,en-HK;q=0.8,en;q=0.7",
  },
  HU: {
    timezone: "Europe/Budapest",
    language: "hu-HU",
    acceptLanguage: "hu-HU,hu;q=0.9,en-US;q=0.8",
  },
  ID: { timezone: "Asia/Jakarta", language: "id-ID", acceptLanguage: "id-ID,id;q=0.9,en-US;q=0.8" },
  IE: { timezone: "Europe/Dublin", language: "en-IE", acceptLanguage: "en-IE,en;q=0.9" },
  IL: {
    timezone: "Asia/Jerusalem",
    language: "he-IL",
    acceptLanguage: "he-IL,he;q=0.9,en-US;q=0.8",
  },
  IN: { timezone: "Asia/Kolkata", language: "en-IN", acceptLanguage: "en-IN,en;q=0.9,hi;q=0.8" },
  IS: {
    timezone: "Atlantic/Reykjavik",
    language: "is-IS",
    acceptLanguage: "is-IS,is;q=0.9,en-US;q=0.8",
  },
  IT: { timezone: "Europe/Rome", language: "it-IT", acceptLanguage: "it-IT,it;q=0.9,en-US;q=0.8" },
  JP: { timezone: "Asia/Tokyo", language: "ja-JP", acceptLanguage: "ja-JP,ja;q=0.9,en-US;q=0.8" },
  KR: { timezone: "Asia/Seoul", language: "ko-KR", acceptLanguage: "ko-KR,ko;q=0.9,en-US;q=0.8" },
  LT: {
    timezone: "Europe/Vilnius",
    language: "lt-LT",
    acceptLanguage: "lt-LT,lt;q=0.9,en-US;q=0.8",
  },
  LU: {
    timezone: "Europe/Luxembourg",
    language: "fr-LU",
    acceptLanguage: "fr-LU,fr;q=0.9,de-LU;q=0.8,en-US;q=0.7",
  },
  LV: { timezone: "Europe/Riga", language: "lv-LV", acceptLanguage: "lv-LV,lv;q=0.9,en-US;q=0.8" },
  MX: {
    timezone: "America/Mexico_City",
    language: "es-MX",
    acceptLanguage: "es-MX,es;q=0.9,en-US;q=0.8",
  },
  MY: {
    timezone: "Asia/Kuala_Lumpur",
    language: "ms-MY",
    acceptLanguage: "ms-MY,ms;q=0.9,en-MY;q=0.8,en;q=0.7",
  },
  NL: {
    timezone: "Europe/Amsterdam",
    language: "nl-NL",
    acceptLanguage: "nl-NL,nl;q=0.9,en-US;q=0.8",
  },
  NO: { timezone: "Europe/Oslo", language: "nb-NO", acceptLanguage: "nb-NO,nb;q=0.9,en-US;q=0.8" },
  NZ: { timezone: "Pacific/Auckland", language: "en-NZ", acceptLanguage: "en-NZ,en;q=0.9" },
  PH: { timezone: "Asia/Manila", language: "en-PH", acceptLanguage: "en-PH,en;q=0.9" },
  PL: {
    timezone: "Europe/Warsaw",
    language: "pl-PL",
    acceptLanguage: "pl-PL,pl;q=0.9,en-US;q=0.8",
  },
  PT: {
    timezone: "Europe/Lisbon",
    language: "pt-PT",
    acceptLanguage: "pt-PT,pt;q=0.9,en-US;q=0.8",
  },
  RO: {
    timezone: "Europe/Bucharest",
    language: "ro-RO",
    acceptLanguage: "ro-RO,ro;q=0.9,en-US;q=0.8",
  },
  SE: {
    timezone: "Europe/Stockholm",
    language: "sv-SE",
    acceptLanguage: "sv-SE,sv;q=0.9,en-US;q=0.8",
  },
  SG: {
    timezone: "Asia/Singapore",
    language: "en-SG",
    acceptLanguage: "en-SG,en;q=0.9,zh-SG;q=0.8",
  },
  TH: { timezone: "Asia/Bangkok", language: "th-TH", acceptLanguage: "th-TH,th;q=0.9,en-US;q=0.8" },
  TR: {
    timezone: "Europe/Istanbul",
    language: "tr-TR",
    acceptLanguage: "tr-TR,tr;q=0.9,en-US;q=0.8",
  },
  TW: { timezone: "Asia/Taipei", language: "zh-TW", acceptLanguage: "zh-TW,zh;q=0.9,en-US;q=0.8" },
  UA: { timezone: "Europe/Kyiv", language: "uk-UA", acceptLanguage: "uk-UA,uk;q=0.9,en-US;q=0.8" },
  UK: { timezone: "Europe/London", language: "en-GB", acceptLanguage: "en-GB,en;q=0.9" },
  US: { timezone: "America/New_York", language: "en-US", acceptLanguage: "en-US,en;q=0.9" },
  VN: {
    timezone: "Asia/Ho_Chi_Minh",
    language: "vi-VN",
    acceptLanguage: "vi-VN,vi;q=0.9,en-US;q=0.8",
  },
  ZA: { timezone: "Africa/Johannesburg", language: "en-ZA", acceptLanguage: "en-ZA,en;q=0.9" },
};

/**
 * City/region-level timezone & locale overrides parsed from VPN server labels
 * (e.g. `US-CA#759`, `US-LA-01`, `CA-BC#12`, `AU-MEL`, `DE-FRA`, `JP-TYO`).
 */
const REGION_GEO_TABLE: Readonly<
  Record<
    string,
    {
      countryCode: string;
      timezone: string;
      city?: string;
      language?: string;
      acceptLanguage?: string;
    }
  >
> = {
  // United States - Pacific
  "US-CA": { countryCode: "US", timezone: "America/Los_Angeles", city: "Los Angeles" },
  "US-LA": { countryCode: "US", timezone: "America/Los_Angeles", city: "Los Angeles" },
  "US-LAX": { countryCode: "US", timezone: "America/Los_Angeles", city: "Los Angeles" },
  "US-SFO": { countryCode: "US", timezone: "America/Los_Angeles", city: "San Francisco" },
  "US-SJC": { countryCode: "US", timezone: "America/Los_Angeles", city: "San Jose" },
  "US-WA": { countryCode: "US", timezone: "America/Los_Angeles", city: "Seattle" },
  "US-SEA": { countryCode: "US", timezone: "America/Los_Angeles", city: "Seattle" },
  "US-OR": { countryCode: "US", timezone: "America/Los_Angeles", city: "Portland" },
  "US-NV": { countryCode: "US", timezone: "America/Los_Angeles", city: "Las Vegas" },
  "US-WEST": { countryCode: "US", timezone: "America/Los_Angeles" },
  // United States - Mountain / Arizona
  "US-AZ": { countryCode: "US", timezone: "America/Phoenix", city: "Phoenix" },
  "US-PHX": { countryCode: "US", timezone: "America/Phoenix", city: "Phoenix" },
  "US-CO": { countryCode: "US", timezone: "America/Denver", city: "Denver" },
  "US-DEN": { countryCode: "US", timezone: "America/Denver", city: "Denver" },
  "US-UT": { countryCode: "US", timezone: "America/Denver", city: "Salt Lake City" },
  "US-SLC": { countryCode: "US", timezone: "America/Denver", city: "Salt Lake City" },
  // United States - Central
  "US-TX": { countryCode: "US", timezone: "America/Chicago", city: "Dallas" },
  "US-DAL": { countryCode: "US", timezone: "America/Chicago", city: "Dallas" },
  "US-DFW": { countryCode: "US", timezone: "America/Chicago", city: "Dallas" },
  "US-HOU": { countryCode: "US", timezone: "America/Chicago", city: "Houston" },
  "US-IL": { countryCode: "US", timezone: "America/Chicago", city: "Chicago" },
  "US-CHI": { countryCode: "US", timezone: "America/Chicago", city: "Chicago" },
  "US-ORD": { countryCode: "US", timezone: "America/Chicago", city: "Chicago" },
  "US-MN": { countryCode: "US", timezone: "America/Chicago", city: "Minneapolis" },
  "US-MO": { countryCode: "US", timezone: "America/Chicago", city: "Kansas City" },
  "US-CENTRAL": { countryCode: "US", timezone: "America/Chicago" },
  // United States - Eastern
  "US-NY": { countryCode: "US", timezone: "America/New_York", city: "New York" },
  "US-NYC": { countryCode: "US", timezone: "America/New_York", city: "New York" },
  "US-NJ": { countryCode: "US", timezone: "America/New_York", city: "Newark" },
  "US-VA": { countryCode: "US", timezone: "America/New_York", city: "Ashburn" },
  "US-DC": { countryCode: "US", timezone: "America/New_York", city: "Washington" },
  "US-FL": { countryCode: "US", timezone: "America/New_York", city: "Miami" },
  "US-MIA": { countryCode: "US", timezone: "America/New_York", city: "Miami" },
  "US-GA": { countryCode: "US", timezone: "America/New_York", city: "Atlanta" },
  "US-ATL": { countryCode: "US", timezone: "America/New_York", city: "Atlanta" },
  "US-MA": { countryCode: "US", timezone: "America/New_York", city: "Boston" },
  "US-BOS": { countryCode: "US", timezone: "America/New_York", city: "Boston" },
  "US-EAST": { countryCode: "US", timezone: "America/New_York" },
  // United States - Hawaii / Alaska
  "US-HI": { countryCode: "US", timezone: "Pacific/Honolulu", city: "Honolulu" },
  "US-AK": { countryCode: "US", timezone: "America/Anchorage", city: "Anchorage" },
  // Canada
  "CA-BC": { countryCode: "CA", timezone: "America/Vancouver", city: "Vancouver" },
  "CA-VAN": { countryCode: "CA", timezone: "America/Vancouver", city: "Vancouver" },
  "CA-YVR": { countryCode: "CA", timezone: "America/Vancouver", city: "Vancouver" },
  "CA-AB": { countryCode: "CA", timezone: "America/Edmonton", city: "Calgary" },
  "CA-CGY": { countryCode: "CA", timezone: "America/Edmonton", city: "Calgary" },
  "CA-ON": { countryCode: "CA", timezone: "America/Toronto", city: "Toronto" },
  "CA-TOR": { countryCode: "CA", timezone: "America/Toronto", city: "Toronto" },
  "CA-YYZ": { countryCode: "CA", timezone: "America/Toronto", city: "Toronto" },
  "CA-QC": {
    countryCode: "CA",
    timezone: "America/Toronto",
    city: "Montreal",
    language: "fr-CA",
    acceptLanguage: "fr-CA,fr;q=0.9,en-CA;q=0.8,en;q=0.7",
  },
  "CA-MTL": {
    countryCode: "CA",
    timezone: "America/Toronto",
    city: "Montreal",
    language: "fr-CA",
    acceptLanguage: "fr-CA,fr;q=0.9,en-CA;q=0.8,en;q=0.7",
  },
  "CA-YUL": {
    countryCode: "CA",
    timezone: "America/Toronto",
    city: "Montreal",
    language: "fr-CA",
    acceptLanguage: "fr-CA,fr;q=0.9,en-CA;q=0.8,en;q=0.7",
  },
  // Australia
  "AU-MEL": { countryCode: "AU", timezone: "Australia/Melbourne", city: "Melbourne" },
  "AU-VIC": { countryCode: "AU", timezone: "Australia/Melbourne", city: "Melbourne" },
  "AU-SYD": { countryCode: "AU", timezone: "Australia/Sydney", city: "Sydney" },
  "AU-NSW": { countryCode: "AU", timezone: "Australia/Sydney", city: "Sydney" },
  "AU-BNE": { countryCode: "AU", timezone: "Australia/Brisbane", city: "Brisbane" },
  "AU-QLD": { countryCode: "AU", timezone: "Australia/Brisbane", city: "Brisbane" },
  "AU-PER": { countryCode: "AU", timezone: "Australia/Perth", city: "Perth" },
  "AU-WA": { countryCode: "AU", timezone: "Australia/Perth", city: "Perth" },
  "AU-ADL": { countryCode: "AU", timezone: "Australia/Adelaide", city: "Adelaide" },
  // Europe / Asia / Americas major VPN hubs
  "DE-FRA": { countryCode: "DE", timezone: "Europe/Berlin", city: "Frankfurt" },
  "DE-BER": { countryCode: "DE", timezone: "Europe/Berlin", city: "Berlin" },
  "DE-MUC": { countryCode: "DE", timezone: "Europe/Berlin", city: "Munich" },
  "JP-TYO": { countryCode: "JP", timezone: "Asia/Tokyo", city: "Tokyo" },
  "JP-NRT": { countryCode: "JP", timezone: "Asia/Tokyo", city: "Tokyo" },
  "JP-OSA": { countryCode: "JP", timezone: "Asia/Tokyo", city: "Osaka" },
  "GB-LON": { countryCode: "GB", timezone: "Europe/London", city: "London" },
  "UK-LON": { countryCode: "GB", timezone: "Europe/London", city: "London" },
  "GB-MAN": { countryCode: "GB", timezone: "Europe/London", city: "Manchester" },
  "FR-PAR": { countryCode: "FR", timezone: "Europe/Paris", city: "Paris" },
  "NL-AMS": { countryCode: "NL", timezone: "Europe/Amsterdam", city: "Amsterdam" },
  "CH-ZRH": { countryCode: "CH", timezone: "Europe/Zurich", city: "Zurich" },
  "SG-SIN": { countryCode: "SG", timezone: "Asia/Singapore", city: "Singapore" },
  "HK-HKG": { countryCode: "HK", timezone: "Asia/Hong_Kong", city: "Hong Kong" },
  "KR-SEL": { countryCode: "KR", timezone: "Asia/Seoul", city: "Seoul" },
  "BR-SAO": { countryCode: "BR", timezone: "America/Sao_Paulo", city: "Sao Paulo" },
  "BR-MAN": { countryCode: "BR", timezone: "America/Manaus", city: "Manaus" },
  "MX-TIJ": { countryCode: "MX", timezone: "America/Tijuana", city: "Tijuana" },
  "MX-MEX": { countryCode: "MX", timezone: "America/Mexico_City", city: "Mexico City" },
};

/** Resolve consistent timezone and Accept-Language metadata for a VPN exit country code. */
export function geoProfileForCountry(countryCode: string | null | undefined): VpnGeoProfile | null {
  if (!countryCode) return null;
  const code = countryCode.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "UN") return null;
  const entry = COUNTRY_GEO_TABLE[code];
  if (!entry) return null;
  return {
    countryCode: code === "UK" ? "GB" : code,
    ...entry,
  };
}

function matchRegionFromLabel(
  text: string | null | undefined,
): (typeof REGION_GEO_TABLE)[string] | null {
  if (!text) return null;
  const tokens = text
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const rawCc = tokens[i]!;
    const reg = tokens[i + 1]!;
    if (!/^[A-Z]{2}$/.test(rawCc) || !/^[A-Z]{2,7}$/.test(reg)) continue;
    const cc = rawCc === "UK" ? "GB" : rawCc;
    const hit = REGION_GEO_TABLE[`${cc}-${reg}`] ?? REGION_GEO_TABLE[`${rawCc}-${reg}`];
    if (hit) return hit;
  }
  return null;
}

function resolveMmdbPath(explicit?: string | null): string | undefined {
  const candidates = [explicit, process.env.RAKAZO_GEOIP_CITY_DB, ...DEFAULT_MMDB_PATHS];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && existsSync(trimmed)) return trimmed;
  }
  return undefined;
}

/**
 * Resolve city/region-aware VPN persona metadata (timezone, language, Accept-Language).
 * Precedence: optional GeoLite2-City.mmdb lookup by exitIp -> VPN serverLabel/profileName city code -> country fallback.
 */
export function geoProfileForVpnServer(input: VpnGeoInput): VpnGeoProfile | null {
  if (input.exitIp) {
    const dbPath = resolveMmdbPath(input.mmdbPath);
    if (dbPath) {
      const mmdb = lookupMmdbCity(dbPath, input.exitIp);
      if (mmdb?.timezone) {
        const base =
          geoProfileForCountry(mmdb.countryCode ?? input.countryCode) ??
          geoProfileForCountry("US")!;
        return {
          ...base,
          countryCode: mmdb.countryCode ?? base.countryCode,
          timezone: mmdb.timezone,
          ...(mmdb.city ? { city: mmdb.city } : {}),
        };
      }
    }
  }

  const regionHit =
    matchRegionFromLabel(input.serverLabel) ?? matchRegionFromLabel(input.profileName);
  if (regionHit) {
    const base = geoProfileForCountry(regionHit.countryCode);
    if (base) {
      return {
        countryCode: base.countryCode,
        timezone: regionHit.timezone,
        language: regionHit.language ?? base.language,
        acceptLanguage: regionHit.acceptLanguage ?? base.acceptLanguage,
        ...(regionHit.city ? { city: regionHit.city } : {}),
      };
    }
  }

  return geoProfileForCountry(input.countryCode);
}

/**
 * Push or clear `/tmp/rakazo/geo-profile.json` inside a running bot container so
 * `rakazo-browser`, `rakazo-page-browser`, and the persistent CDP daemon match the active
 * VPN exit city/country immediately without recreating the container.
 */
export async function syncContainerGeoProfile(
  container: Docker.Container,
  target: string | VpnGeoInput | null | undefined,
): Promise<VpnGeoProfile | null> {
  const geo =
    typeof target === "string"
      ? geoProfileForCountry(target)
      : target
        ? geoProfileForVpnServer(target)
        : null;
  if (!geo) {
    await runContainerCommand(container, ["rm", "-f", GEO_PROFILE_CONTAINER_PATH], {
      timeoutMs: 4_000,
    });
    return null;
  }
  const payload = JSON.stringify({ ...geo, updatedAt: Date.now() });
  await runContainerCommand(
    container,
    [
      "sh",
      "-c",
      'mkdir -p /tmp/rakazo && printf %s "$1" > /tmp/rakazo/geo-profile.json.tmp && mv -f /tmp/rakazo/geo-profile.json.tmp /tmp/rakazo/geo-profile.json',
      "--",
      payload,
    ],
    { timeoutMs: 4_000 },
  );
  return geo;
}
