import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffprobeStreams, extractStream, type ProbeStream } from "./ffmpeg.js";
import { extractVegetationFrames, type VegFrame } from "./vegetation.js";

export interface GpsPoint {
  frame: number;
  lat: number;
  lon: number;
  seq: number;
  exg: number | null;
  gli: number | null;
}

export interface Anomaly {
  frame: number;
  lat: number;
  lon: number;
  type: "exg_outlier" | "gli_outlier";
  value: number;
  baseline: number;
}

export interface ExtractResult {
  points: GpsPoint[];
  anomalies: Anomaly[];
  meta: {
    total: number;
    fixed: number;
    duration_sec: number;
    veg_frames: number;
    exg_min: number;
    exg_max: number;
    exg_median: number;
    gli_min: number;
    gli_max: number;
    gli_median: number;
  };
}

const NO_FIX_SENTINEL = Buffer.from(
  "0000e0ffffffef410000e0ffffffef41",
  "hex",
);
const RECORD_SIZE = 32;
const MIN_GPS_FRAMES = 10;
const MAX_GPS_FRAMES = 7200;
const CADENCE_SEC = 1;

const NEIGHBOR_WINDOW = 5;
const MAD_THRESHOLD = 3;

function nmeaToDecimal(v: number): number {
  const sign = Math.sign(v) || 1;
  const abs = Math.abs(v);
  const degrees = Math.floor(abs / 100);
  const minutes = abs - degrees * 100;
  return sign * (degrees + minutes / 60);
}

export function selectGpsStream(streams: ProbeStream[]): ProbeStream | null {
  const candidates = streams.filter(
    (s) =>
      s.codec_tag_string === "ssmd" && s.tags?.handler_name === "SStarMeta",
  );
  for (const s of candidates) {
    const nb = Number(s.nb_frames ?? 0);
    if (nb >= MIN_GPS_FRAMES && nb <= MAX_GPS_FRAMES) return s;
  }
  return null;
}

export function parseGpsBuffer(buf: Buffer): GpsPoint[] {
  const points: GpsPoint[] = [];
  const count = Math.floor(buf.length / RECORD_SIZE);
  for (let i = 0; i < count; i++) {
    const off = i * RECORD_SIZE;
    if (buf.subarray(off, off + 16).equals(NO_FIX_SENTINEL)) continue;
    const latRaw = buf.readDoubleLE(off + 0x00);
    const lonRaw = buf.readDoubleLE(off + 0x08);
    const seq = buf.readUInt16BE(off + 0x18);
    const lat = nmeaToDecimal(latRaw);
    const lon = nmeaToDecimal(lonRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat === 0 && lon === 0) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    points.push({ frame: i, lat, lon, seq, exg: null, gli: null });
  }
  return points;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1]! + s[m]!) / 2 : s[m]!;
}

/**
 * Flag points whose vegetation index deviates from its track-neighbor median
 * by more than MAD_THRESHOLD * MAD. Window spans ±NEIGHBOR_WINDOW adjacent
 * points in the GPS track (excluding the point itself).
 */
export function detectVegetationAnomalies(points: GpsPoint[]): Anomaly[] {
  const anomalies: Anomaly[] = [];
  if (points.length < 3) return anomalies;

  const evalChannel = (key: "exg" | "gli", type: Anomaly["type"]) => {
    for (let i = 0; i < points.length; i++) {
      const self = points[i]!;
      const selfVal = self[key];
      if (selfVal == null) continue;
      const window: number[] = [];
      for (
        let j = Math.max(0, i - NEIGHBOR_WINDOW);
        j <= Math.min(points.length - 1, i + NEIGHBOR_WINDOW);
        j++
      ) {
        if (j === i) continue;
        const v = points[j]![key];
        if (v != null) window.push(v);
      }
      if (window.length < 3) continue;
      const med = median(window);
      const mad = median(window.map((v) => Math.abs(v - med)));
      if (mad <= 0) continue;
      const dev = Math.abs(selfVal - med) / mad;
      if (dev > MAD_THRESHOLD) {
        anomalies.push({
          frame: self.frame,
          lat: self.lat,
          lon: self.lon,
          type,
          value: Number(selfVal.toFixed(4)),
          baseline: Number(med.toFixed(4)),
        });
      }
    }
  };

  evalChannel("exg", "exg_outlier");
  evalChannel("gli", "gli_outlier");
  return anomalies;
}

function attachVegetation(points: GpsPoint[], frames: VegFrame[]): void {
  for (const p of points) {
    const f = frames[p.frame];
    if (f) {
      p.exg = Number(f.exg.toFixed(4));
      p.gli = Number(f.gli.toFixed(4));
    }
  }
}

function summaryStats(values: number[]) {
  if (values.length === 0) return { min: 0, max: 0, median: 0 };
  return {
    min: Math.min(...values),
    max: Math.max(...values),
    median: median(values),
  };
}

export async function extractGpsFromVideo(
  videoPath: string,
): Promise<ExtractResult> {
  const streams = await ffprobeStreams(videoPath);
  const gpsStream = selectGpsStream(streams);
  if (!gpsStream) {
    throw new Error(
      "No SStarMeta GPS stream found in this file (need ssmd stream with 10–7200 frames).",
    );
  }

  const work = await mkdtemp(join(tmpdir(), "gps-"));
  const binPath = join(work, "gps.bin");
  try {
    const [, vegFrames] = await Promise.all([
      extractStream(videoPath, gpsStream.index, binPath),
      extractVegetationFrames(videoPath),
    ]);

    const buf = await readFile(binPath);
    const rawCount = Math.floor(buf.length / RECORD_SIZE);
    const points = parseGpsBuffer(buf);
    attachVegetation(points, vegFrames);

    const anomalies = detectVegetationAnomalies(points);

    const exgs = points
      .map((p) => p.exg)
      .filter((v): v is number => v != null);
    const glis = points
      .map((p) => p.gli)
      .filter((v): v is number => v != null);
    const exgStats = summaryStats(exgs);
    const gliStats = summaryStats(glis);

    return {
      points,
      anomalies,
      meta: {
        total: rawCount,
        fixed: points.length,
        duration_sec: rawCount * CADENCE_SEC,
        veg_frames: vegFrames.length,
        exg_min: Number(exgStats.min.toFixed(4)),
        exg_max: Number(exgStats.max.toFixed(4)),
        exg_median: Number(exgStats.median.toFixed(4)),
        gli_min: Number(gliStats.min.toFixed(4)),
        gli_max: Number(gliStats.max.toFixed(4)),
        gli_median: Number(gliStats.median.toFixed(4)),
      },
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
