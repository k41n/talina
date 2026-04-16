# GPS + Vegetation Heatmap

Self-contained web service that reads dashcam `.mp4` files (SStarMeta format),
extracts the GPS track, samples one video frame per second, computes the mean
**ExG** (Excess Green = 2G − R − B) and **GLI** (Green Leaf Index) per frame,
and renders the result as an interactive map.

The anomaly layer flags points whose ExG (or GLI) deviates strongly from its
track-neighbour median — useful for spotting zones where vegetation coverage
behaves unexpectedly relative to the surrounding path.

## Requirements

`ffmpeg` and `ffprobe` must be installed and available in `PATH`.

```bash
ffmpeg -version
ffprobe -version
```

## Run

```bash
npm install
npm run dev
```

Open <http://127.0.0.1:3000>, pick an MP4, click **Upload & Analyze**.

## API

```
POST /upload    multipart/form-data, field: "file"
GET  /          serves public/index.html
```

Upload response:

```jsonc
{
  "points": [
    { "frame": 0, "lat": 54.2292, "lon": 48.3831, "seq": 1,
      "exg": 0.12, "gli": 0.08 }
  ],
  "anomalies": [
    { "frame": 34, "lat": 54.23, "lon": 48.38,
      "type": "exg_outlier", "value": 0.37, "baseline": 0.11 }
  ],
  "meta": {
    "total": 60, "fixed": 58, "duration_sec": 60, "veg_frames": 60,
    "exg_min": 0.02, "exg_max": 0.41, "exg_median": 0.12,
    "gli_min": 0.01, "gli_max": 0.28, "gli_median": 0.09
  }
}
```

## Anomaly definition

For each point, we take the ±5 neighbouring track points and compute their
median and MAD of the vegetation index. A point is flagged when
`|value − median| / MAD > 3`. Both ExG and GLI are evaluated independently.

## Layers in the UI

- **Track line** — raw GPS polyline (blue).
- **ExG / GLI coverage** — per-point circles coloured on a brown→green ramp.
- **ExG / GLI heatmap** — density-weighted heatmap using the index as intensity.
- **Density heatmap** — raw point density, ignores vegetation.
- **Anomalies** — red markers, click for frame, value, and baseline.

## Notes for irrigator deployment

The pipeline is format-agnostic as long as the video carries an SStarMeta GPS
stream at ~1 Hz. Linear-move irrigator cameras (downward or oblique) will give
much more consistent ExG/GLI signal than a forward-facing dashcam, so the
neighbour-deviation anomaly detector should flag dry / stressed strips directly.

## Files

```
gps-heatmap/
├── src/
│   ├── index.ts         Fastify server entry point
│   ├── gps.ts           GPS stream selection, binary parsing, anomaly detection
│   ├── vegetation.ts    ffmpeg frame sampling + ExG/GLI computation
│   └── ffmpeg.ts        ffprobe / ffmpeg subprocess wrappers
├── public/
│   └── index.html       Single-page frontend (Leaflet + leaflet-heat)
├── package.json
└── tsconfig.json
```
