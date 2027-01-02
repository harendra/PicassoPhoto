import type { Asset } from "../types";

export type BioRegion =
  | "na_west"
  | "na_east"
  | "neotropics"
  | "europe"
  | "east_asia"
  | "south_asia"
  | "africa"
  | "mena"
  | "oceania"
  | "arctic"
  | "antarctic";

export const BIO_REGION_LABELS: Record<BioRegion, string> = {
  na_west: "Western North America",
  na_east: "Eastern North America",
  neotropics: "Central & South America",
  europe: "Europe",
  east_asia: "East Asia",
  south_asia: "South & Southeast Asia",
  africa: "Sub-Saharan Africa",
  mena: "North Africa & Middle East",
  oceania: "Australia & Oceania",
  arctic: "Arctic",
  antarctic: "Antarctica & Sub-Antarctic",
};

export interface ResolvedGeography {
  region: BioRegion;
  regionLabel: string;
  source: "gps" | "place" | "burst";
}

/**
 * Map WGS-84 latitude & longitude (from EXIF GPS, initial ingestion fallback location, or manual pin)
 * to its primary zoogeographic / biogeographic region for wildlife species disambiguation.
 */
export function resolveBioRegionFromCoords(lat: number, lon: number): BioRegion {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return "na_west";
  }

  // Polar zones first
  if (lat <= -52) return "antarctic";
  if (lat >= 66.5) return "arctic";

  // Americas (lon -172 .. -30)
  if (lon >= -172 && lon <= -30) {
    // Hawaii & central Pacific islands
    if (lat >= 15 && lat <= 29 && lon <= -150) return "oceania";
    // North America (above ~24°N, split around the 103°W Great Plains / Rockies divide)
    if (lat >= 24) {
      return lon < -103 ? "na_west" : "na_east";
    }
    // Mexico, Central America, Caribbean, South America
    return "neotropics";
  }

  // Australia, New Zealand & South Pacific
  if (lat <= -10 && (lon >= 110 || lon <= -130)) {
    return "oceania";
  }

  // Europe & Western Palearctic (Iceland, UK, Western/Central/Southern/Northern Europe)
  if (lat >= 35 && lat < 72 && lon >= -26 && lon <= 45) {
    return "europe";
  }

  // Sub-Saharan Africa & Madagascar
  if (lat >= -36 && lat < 20 && lon >= -20 && lon <= 54) {
    return "africa";
  }

  // North Africa, Middle East & Central Asia
  if (lat >= 14 && lat < 48 && lon >= -18 && lon < 68) {
    return "mena";
  }

  // East Asia (Japan, Korea, Eastern China, Taiwan, Russian Far East)
  if (lat >= 20 && lat < 60 && lon >= 100 && lon <= 155) {
    return "east_asia";
  }

  // South & Southeast Asia (India, Himalayas, Sri Lanka, Thailand, Vietnam, Borneo, Indonesia)
  if (lat >= -11 && lat < 37 && lon >= 64 && lon <= 141) {
    return "south_asia";
  }

  // Northern Eurasia (Siberia / Russia)
  if (lat >= 48 && lon > 45) {
    return lon >= 105 ? "east_asia" : "europe";
  }

  return "europe";
}

const PLACE_KEYWORD_RULES: Array<{ region: BioRegion; re: RegExp }> = [
  {
    region: "east_asia",
    re: /\b(japan|japanese|tokyo|kyoto|osaka|hokkaido|okinawa|nara|nagano|fuji|korea|seoul|jeju|china|beijing|shanghai|sichuan|yunnan|taiwan|taipei|hong kong)\b/i,
  },
  {
    region: "na_west",
    re: /\b(california|oregon|washington|seattle|portland|san francisco|los angeles|san diego|monterey|yosemite|yellowstone|grand teton|glacier national|alaska|denali|anchorage|colorado|rocky mountain|utah|zion|arizona|nevada|idaho|montana|wyoming|new mexico|british columbia|vancouver|banff|jasper|alberta|yukon)\b/i,
  },
  {
    region: "na_east",
    re: /\b(new york|florida|everglades|texas|maine|vermont|massachusetts|virginia|carolina|georgia|michigan|minnesota|wisconsin|illinois|chicago|ohio|pennsylvania|maryland|new jersey|ontario|toronto|quebec|montreal|nova scotia|newfoundland|manhattan|cape cod|smoky mountains)\b/i,
  },
  {
    region: "neotropics",
    re: /\b(costa rica|panama|mexico|yucatan|oaxaca|belize|guatemala|colombia|ecuador|galapagos|peru|amazon|brazil|pantanal|argentina|patagonia|chile|bolivia|venezuela|cuba|jamaica|puerto rico|caribbean|trinidad)\b/i,
  },
  {
    region: "europe",
    re: /\b(united kingdom|uk|england|scotland|wales|ireland|london|france|paris|germany|berlin|bavaria|italy|rome|venice|spain|madrid|portugal|switzerland|alps|austria|netherlands|amsterdam|belgium|sweden|norway|finland|denmark|iceland|reykjavik|poland|czech|greece|croatia|hungary|romania)\b/i,
  },
  {
    region: "south_asia",
    re: /\b(india|himalaya|ladakh|kerala|rajasthan|ranthambore|kaziranga|corbett|assam|goa|nepal|bhutan|sri lanka|thailand|vietnam|cambodia|laos|malaysia|borneo|sabah|sarawak|singapore|indonesia|bali|sumatra|java|komodo|philippines|myanmar)\b/i,
  },
  {
    region: "africa",
    re: /\b(kenya|masai mara|maasai mara|tanzania|serengeti|ngorongoro|south africa|kruger|cape town|botswana|okavango|chobe|namibia|etosha|zimbabwe|zambia|uganda|rwanda|ethiopia|madagascar|senegal|ghana|cameroon|congo|safari)\b/i,
  },
  {
    region: "oceania",
    re: /\b(australia|sydney|melbourne|queensland|tasmania|perth|adelaide|kakadu|new zealand|auckland|queenstown|fiordland|fiji|hawaii|maui|kauai|oahu|papua new guinea)\b/i,
  },
  {
    region: "mena",
    re: /\b(morocco|egypt|tunisia|jordan|israel|oman|dubai|uae|saudi|turkey|iran|kazakhstan|uzbekistan|mongolia)\b/i,
  },
  {
    region: "arctic",
    re: /\b(svalbard|spitsbergen|greenland|nunavut|churchill|arctic)\b/i,
  },
  {
    region: "antarctic",
    re: /\b(antarctica|antarctic|south georgia|falkland|macquarie)\b/i,
  },
];

export function resolveBioRegionFromPlaceName(placeName?: string | null): BioRegion | null {
  if (!placeName) return null;
  const trimmed = placeName.trim();
  if (!trimmed) return null;
  for (const rule of PLACE_KEYWORD_RULES) {
    if (rule.re.test(trimmed)) {
      return rule.region;
    }
  }
  return null;
}

function resolveSingleAssetGeo(asset: Asset): ResolvedGeography | null {
  const lat = asset.locationLat ?? asset.exif?.gpsLat;
  const lon = asset.locationLon ?? asset.exif?.gpsLon;
  if (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    !(lat === 0 && lon === 0)
  ) {
    const region = resolveBioRegionFromCoords(lat, lon);
    return {
      region,
      regionLabel: BIO_REGION_LABELS[region],
      source: "gps",
    };
  }

  const fromPlace = resolveBioRegionFromPlaceName(asset.locationPlaceName);
  if (fromPlace) {
    return {
      region: fromPlace,
      regionLabel: BIO_REGION_LABELS[fromPlace],
      source: "place",
    };
  }

  return null;
}

/**
 * Resolve geography for a wildlife asset from:
 * 1. Asset coordinates (EXIF GPS or initial ingestion fallback location or user pin)
 * 2. Asset place name string
 * 3. Neighboring photos in the same 60-second shoot burst
 */
export function resolveAssetGeography(
  asset: Asset,
  burstPeers?: Asset[]
): ResolvedGeography | null {
  const direct = resolveSingleAssetGeo(asset);
  if (direct) return direct;

  if (burstPeers && burstPeers.length > 0) {
    for (const peer of burstPeers) {
      if (peer.id === asset.id) continue;
      const peerGeo = resolveSingleAssetGeo(peer);
      if (peerGeo) {
        return {
          ...peerGeo,
          source: "burst",
        };
      }
    }
  }

  return null;
}
