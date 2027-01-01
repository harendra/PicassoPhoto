import React, { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { MapPin, Search, Navigation, Crosshair } from "lucide-react";
import { Asset } from "../types";
import { getAssetMediaUrl, searchOpenStreetMap } from "../lib/api";

interface MapViewProps {
  assets: Asset[];
  onOpenAsset: (asset: Asset) => void;
  onSelectAsset: (asset: Asset) => void;
}

/** F16: Interactive OpenStreetMap Map View with clustered photo pins & photo strip. */
export const MapView: React.FC<MapViewProps> = ({ assets, onOpenAsset, onSelectAsset }) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const [searchText, setSearchText] = useState("");
  const [selectedClusterAssets, setSelectedClusterAssets] = useState<Asset[]>([]);

  const geotagged = useMemo(
    () => assets.filter((a) => !a.isTrashed && a.locationLat != null && a.locationLon != null),
    [assets]
  );

  // Simple spatial grid clustering for fast pin rendering
  const clusters = useMemo(() => {
    const map = new Map<string, { lat: number; lon: number; items: Asset[]; label: string }>();
    for (const a of geotagged) {
      const key = `${a.locationLat!.toFixed(2)},${a.locationLon!.toFixed(2)}`;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(a);
      } else {
        map.set(key, {
          lat: a.locationLat!,
          lon: a.locationLon!,
          items: [a],
          label: a.locationPlaceName || `${a.locationLat!.toFixed(3)}, ${a.locationLon!.toFixed(3)}`,
        });
      }
    }
    return Array.from(map.values());
  }, [geotagged]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: geotagged[0] ? [geotagged[0].locationLat!, geotagged[0].locationLon!] : [38.0, 10.0],
      zoom: geotagged.length ? 3 : 2,
      zoomControl: true,
    });

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(map);

    markersLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const layer = markersLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;
    layer.clearLayers();

    clusters.forEach((cluster) => {
      const cover = cluster.items[0];
      const thumbUrl = getAssetMediaUrl(cover, "thumb");
      const icon = L.divIcon({
        className: "picasso-map-pin",
        html: `<div style="position:relative;width:48px;height:48px;border-radius:10px;overflow:hidden;border:2px solid #fff;box-shadow:0 4px 14px rgba(0,0,0,0.55);background:#18181b;cursor:pointer;">
          <img src="${thumbUrl}" style="width:100%;height:100%;object-fit:cover;" />
          <span style="position:absolute;top:-2px;right:-2px;background:#2563eb;color:#fff;font-size:10px;font-weight:700;padding:1px 5px;border-radius:999px;">${cluster.items.length}</span>
        </div>`,
        iconSize: [48, 48],
        iconAnchor: [24, 24],
      });
      const marker = L.marker([cluster.lat, cluster.lon], { icon }).addTo(layer);
      marker.bindTooltip(`${cluster.label} (${cluster.items.length} photo${cluster.items.length > 1 ? "s" : ""})`);
      marker.on("click", () => {
        setSelectedClusterAssets(cluster.items);
        if (cluster.items[0]) onSelectAsset(cluster.items[0]);
      });
    });

    if (clusters.length > 0) {
      const bounds = L.latLngBounds(clusters.map((c) => [c.lat, c.lon] as [number, number]));
      map.fitBounds(bounds.pad(0.25), { maxZoom: 12 });
    }
  }, [clusters, onSelectAsset]);

  const handlePlaceSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const hits = await searchOpenStreetMap(searchText);
    if (hits[0] && mapRef.current) {
      mapRef.current.setView([hits[0].lat, hits[0].lon], 11);
    }
  };

  return (
    <div className="flex flex-col h-full w-full relative">
      {/* Floating OSM Search Bar */}
      <div className="absolute top-3 left-14 z-[400] flex items-center gap-2 bg-[var(--bg-panel)]/95 backdrop-blur border border-[var(--border-subtle)] rounded-xl px-3 py-1.5 shadow-xl">
        <MapPin className="w-4 h-4 text-blue-400" />
        <form onSubmit={handlePlaceSearch} className="flex items-center gap-2">
          <input
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search places on map..."
            className="bg-transparent text-xs outline-none w-64 text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <button
            type="submit"
            className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium flex items-center gap-1"
          >
            <Search className="w-3 h-3" /> Go
          </button>
        </form>
        <span className="text-[11px] text-[var(--text-secondary)] pl-2 border-l border-[var(--border-subtle)]">
          {geotagged.length} geotagged
        </span>
      </div>

      <div ref={mapContainerRef} className="flex-1 w-full min-h-0" />

      {/* Bottom photo strip for clicked cluster */}
      {selectedClusterAssets.length > 0 && (
        <div className="h-36 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold flex items-center gap-1.5">
              <Navigation className="w-3.5 h-3.5 text-blue-400" />
              {selectedClusterAssets[0].locationPlaceName || "Selected Location"} ({selectedClusterAssets.length})
            </span>
            <button
              onClick={() => setSelectedClusterAssets([])}
              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              Close strip
            </button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {selectedClusterAssets.map((a) => (
              <button
                key={a.id}
                onClick={() => onSelectAsset(a)}
                onDoubleClick={() => onOpenAsset(a)}
                className="relative h-24 w-32 shrink-0 rounded-lg overflow-hidden border border-[var(--border-subtle)] hover:border-blue-500 transition"
              >
                <img src={getAssetMediaUrl(a, "thumb")} alt={a.fileName} className="w-full h-full object-cover" />
                <span className="absolute bottom-1 left-1 right-1 truncate text-[10px] bg-black/65 text-white px-1.5 py-0.5 rounded">
                  {a.fileName}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

interface OsmLocationPickerProps {
  lat?: number;
  lon?: number;
  placeName?: string;
  onChange: (lat: number, lon: number, placeName: string) => void;
}

/** Reusable OpenStreetMap Location Picker used during Import (when GPS is missing) and Metadata editing. */
export const OsmLocationPicker: React.FC<OsmLocationPickerProps> = ({ lat, lon, placeName, onChange }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const [query, setQuery] = useState(placeName || "");
  const [results, setResults] = useState<Array<{ lat: number; lon: number; displayName: string }>>([]);
  const [searching, setSearching] = useState(false);
  const [noResults, setNoResults] = useState(false);

  const queryRef = useRef(query);
  queryRef.current = query;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (placeName != null && placeName !== queryRef.current) {
      setQuery(placeName);
    }
  }, [placeName]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const initialLat = lat ?? 35.6762;
    const initialLon = lon ?? 139.6503;
    const map = L.map(containerRef.current, {
      center: [initialLat, initialLon],
      zoom: lat != null ? 10 : 3,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 18,
    }).addTo(map);

    map.on("click", (e: L.LeafletMouseEvent) => {
      const { lat: cLat, lng: cLon } = e.latlng;
      const curQuery = queryRef.current.trim();
      const isRawCoords = /^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(curQuery);
      const label = curQuery && !isRawCoords ? curQuery : `${cLat.toFixed(4)}, ${cLon.toFixed(4)}`;
      setResults([]);
      setNoResults(false);
      onChangeRef.current(cLat, cLon, label);
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || lat == null || lon == null) return;
    if (markerRef.current) {
      markerRef.current.setLatLng([lat, lon]);
    } else {
      markerRef.current = L.marker([lat, lon]).addTo(map);
    }
    map.setView([lat, lon], Math.max(map.getZoom(), 9));
  }, [lat, lon]);

  const handleSearch = async () => {
    if (!query.trim()) return;
    setSearching(true);
    setNoResults(false);
    const hits = await searchOpenStreetMap(query);
    setResults(hits);
    setSearching(false);
    if (hits.length === 0) {
      setNoResults(true);
    } else {
      // Immediately pin & center the top match so Apply is ready right away;
      // user can still click any other result in the dropdown below.
      onChangeRef.current(hits[0].lat, hits[0].lon, hits[0].displayName);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleSearch())}
          placeholder="Search city or landmark, or click map..."
          className="flex-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
        />
        <button
          type="button"
          onClick={handleSearch}
          disabled={searching}
          className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
        >
          {searching ? "..." : "Find"}
        </button>
      </div>

      {noResults && (
        <div className="text-[11px] text-amber-300/90 px-1">
          No matching places found — click anywhere on the map to drop a pin.
        </div>
      )}

      {results.length > 0 && (
        <div className="max-h-28 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] divide-y divide-[var(--border-subtle)]">
          {results.map((r, i) => (
            <button
              type="button"
              key={i}
              onClick={() => {
                setQuery(r.displayName);
                setResults([]);
                onChange(r.lat, r.lon, r.displayName);
              }}
              className="w-full text-left px-2.5 py-1.5 text-[11px] hover:bg-[var(--bg-hover)] truncate"
            >
              {r.displayName}
            </button>
          ))}
        </div>
      )}

      <div
        ref={containerRef}
        className="w-full h-44 rounded-lg overflow-hidden border border-[var(--border-subtle)]"
      />

      <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
        <span className="flex items-center gap-1 truncate">
          <Crosshair className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          {lat != null && lon != null
            ? `${placeName || "Pinned"} (${lat.toFixed(4)}, ${lon.toFixed(4)})`
            : "Click anywhere on the map to drop a pin"}
        </span>
      </div>
    </div>
  );
};
