import type { CppHistoryRow } from '../types/sim';

export type PublicationFigureKind = 'four-way' | 'chamber-mass' | 'packing';
export type PublicationExportFormat = 'png' | 'svg';

export interface PackingSamplePoint {
  readonly simTimeSec: number;
  readonly packingFraction: number;
  readonly minLocalPackingFraction?: number;
  readonly phase?: string;
}

export interface PublicationFigureData {
  readonly history?: readonly CppHistoryRow[];
  readonly packingSeries?: readonly PackingSamplePoint[];
  readonly selfSealThreshold?: number;
  readonly settlingDurationSec?: number;
  readonly titleNote?: string;
}

interface SeriesSpec {
  readonly label: string;
  readonly color: string;
  readonly dash?: string;
  readonly points: readonly { x: number; y: number }[];
}

const SVG_W = 2400;
const SVG_H = 1500;
const PAD_L = 250;
const PAD_R = 90;
const PAD_T = 135;
const PAD_B = 195;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;
const FONT_FAMILY = "'Helvetica Neue', Arial, 'Hiragino Sans', 'Yu Gothic', sans-serif";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function niceAxisRange(minVal: number, maxVal: number, clampZeroMin = true): { min: number; max: number; step: number } {
  const safeMin = clampZeroMin ? Math.min(0, minVal) : minVal;
  let span = maxVal - safeMin;
  if (!Number.isFinite(span) || span <= 1e-9) {
    span = clampZeroMin ? Math.max(1, maxVal || 1) : 1;
  }
  const targetTicks = 5;
  const roughStep = span / targetTicks;
  const pow10 = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const frac = roughStep / pow10;
  let niceFrac = 1;
  if (frac <= 1) niceFrac = 1;
  else if (frac <= 2) niceFrac = 2;
  else if (frac <= 2.5) niceFrac = 2.5;
  else if (frac <= 5) niceFrac = 5;
  else niceFrac = 10;

  const step = niceFrac * pow10;
  const outMin = clampZeroMin ? 0 : Math.floor(safeMin / step) * step;
  const outMax = Math.ceil((maxVal > outMin ? maxVal : outMin + step) / step) * step;
  return { min: outMin, max: Math.max(outMin + step, outMax), step };
}

function formatTickValue(v: number, step: number): string {
  if (Math.abs(v) < 1e-12) return '0';
  if (step >= 10) return v.toFixed(0);
  if (step >= 1) return Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1);
  if (step >= 0.1) return v.toFixed(1);
  if (step >= 0.01) return v.toFixed(2);
  return v.toFixed(3);
}

function buildLinearTicks(min: number, max: number, step: number): number[] {
  const ticks: number[] = [];
  const count = Math.min(20, Math.round((max - min) / step));
  for (let i = 0; i <= count; i++) {
    const val = min + i * step;
    if (val <= max + step * 1e-6) {
      ticks.push(val);
    }
  }
  return ticks;
}

function renderLegend(series: readonly SeriesSpec[]): string {
  if (series.length === 0) return '';
  const rowH = 48;
  const boxW = 420;
  const boxH = series.length * rowH + 28;
  const boxX = PAD_L + PLOT_W - boxW - 24;
  const boxY = PAD_T + 20;

  const parts: string[] = [
    `<g class="legend">`,
    `<rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="10" fill="#ffffff" fill-opacity="0.94" stroke="#9ca3af" stroke-width="2"/>`,
  ];

  series.forEach((s, idx) => {
    const cy = boxY + 24 + idx * rowH + 14;
    const dashAttr = s.dash ? ` stroke-dasharray="${s.dash}"` : '';
    parts.push(
      `<line x1="${boxX + 22}" y1="${cy}" x2="${boxX + 86}" y2="${cy}" stroke="${s.color}" stroke-width="6"${dashAttr}/>`,
      `<text x="${boxX + 104}" y="${cy + 9}" font-family="${FONT_FAMILY}" font-size="25" font-weight="600" fill="#111827">${escapeXml(s.label)}</text>`
    );
  });

  parts.push(`</g>`);
  return parts.join('\n');
}

function renderEmptySvg(title: string, message: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${SVG_H}" width="${SVG_W}" height="${SVG_H}">`,
    `<rect x="0" y="0" width="${SVG_W}" height="${SVG_H}" fill="#ffffff"/>`,
    `<text x="${SVG_W / 2}" y="84" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="42" font-weight="700" fill="#111827">${escapeXml(title)}</text>`,
    `<rect x="${PAD_L}" y="${PAD_T}" width="${PLOT_W}" height="${PLOT_H}" fill="#ffffff" stroke="#111827" stroke-width="3"/>`,
    `<text x="${PAD_L + PLOT_W / 2}" y="${PAD_T + PLOT_H / 2}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="34" fill="#4b5563">${escapeXml(message)}</text>`,
    `</svg>`,
  ].join('\n');
}

function renderTimeSeriesSvg(opts: {
  title: string;
  xLabel: string;
  yLabel: string;
  series: readonly SeriesSpec[];
  clampZeroY?: boolean;
  forcedYMax?: number;
  settlingEndSec?: number;
  thresholdLine?: { y: number; label: string; color: string };
}): string {
  const allPoints = opts.series.flatMap((s) => s.points);
  if (allPoints.length === 0) {
    return renderEmptySvg(opts.title, 'データがありません（解析を実行後に再度出力してください）');
  }

  let xMaxRaw = 0;
  let yMinRaw = Number.POSITIVE_INFINITY;
  let yMaxRaw = Number.NEGATIVE_INFINITY;
  for (const pt of allPoints) {
    if (pt.x > xMaxRaw) xMaxRaw = pt.x;
    if (pt.y < yMinRaw) yMinRaw = pt.y;
    if (pt.y > yMaxRaw) yMaxRaw = pt.y;
  }
  if (opts.thresholdLine) {
    yMaxRaw = Math.max(yMaxRaw, opts.thresholdLine.y * 1.15);
  }
  if (opts.forcedYMax !== undefined) {
    yMaxRaw = Math.max(yMaxRaw, opts.forcedYMax);
  }

  const xAxis = niceAxisRange(0, Math.max(0.5, xMaxRaw), true);
  const yAxis = niceAxisRange(yMinRaw, yMaxRaw * 1.08, opts.clampZeroY ?? true);
  const xTicks = buildLinearTicks(xAxis.min, xAxis.max, xAxis.step);
  const yTicks = buildLinearTicks(yAxis.min, yAxis.max, yAxis.step);

  const mapX = (x: number): number =>
    PAD_L + ((x - xAxis.min) / (xAxis.max - xAxis.min)) * PLOT_W;
  const mapY = (y: number): number =>
    PAD_T + PLOT_H - ((y - yAxis.min) / (yAxis.max - yAxis.min)) * PLOT_H;

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${SVG_H}" width="${SVG_W}" height="${SVG_H}">`,
    `<rect x="0" y="0" width="${SVG_W}" height="${SVG_H}" fill="#ffffff"/>`,
    `<text x="${SVG_W / 2}" y="82" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="42" font-weight="700" fill="#111827">${escapeXml(opts.title)}</text>`,
  ];

  // Optional settling phase band
  if (opts.settlingEndSec && opts.settlingEndSec > 0 && opts.settlingEndSec < xAxis.max) {
    const settleW = Math.max(0, mapX(opts.settlingEndSec) - PAD_L);
    lines.push(
      `<rect x="${PAD_L}" y="${PAD_T}" width="${settleW.toFixed(1)}" height="${PLOT_H}" fill="#f1f5f9"/>`,
      `<text x="${(PAD_L + settleW / 2).toFixed(1)}" y="${PAD_T + 42}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="23" font-weight="600" fill="#475569">Settling</text>`
    );
  }

  // Grid lines & ticks
  for (const xt of xTicks) {
    const px = mapX(xt).toFixed(1);
    lines.push(
      `<line x1="${px}" y1="${PAD_T}" x2="${px}" y2="${PAD_T + PLOT_H}" stroke="#e5e7eb" stroke-width="2"/>`,
      `<line x1="${px}" y1="${PAD_T + PLOT_H}" x2="${px}" y2="${PAD_T + PLOT_H + 14}" stroke="#111827" stroke-width="3"/>`,
      `<text x="${px}" y="${PAD_T + PLOT_H + 54}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="27" fill="#111827">${escapeXml(formatTickValue(xt, xAxis.step))}</text>`
    );
  }

  for (const yt of yTicks) {
    const py = mapY(yt).toFixed(1);
    lines.push(
      `<line x1="${PAD_L}" y1="${py}" x2="${PAD_L + PLOT_W}" y2="${py}" stroke="#e5e7eb" stroke-width="2"/>`,
      `<line x1="${PAD_L - 14}" y1="${py}" x2="${PAD_L}" y2="${py}" stroke="#111827" stroke-width="3"/>`,
      `<text x="${PAD_L - 26}" y="${(Number(py) + 9).toFixed(1)}" text-anchor="end" font-family="${FONT_FAMILY}" font-size="27" fill="#111827">${escapeXml(formatTickValue(yt, yAxis.step))}</text>`
    );
  }

  // Horizontal threshold line if provided
  if (opts.thresholdLine && opts.thresholdLine.y >= yAxis.min && opts.thresholdLine.y <= yAxis.max) {
    const ty = mapY(opts.thresholdLine.y).toFixed(1);
    lines.push(
      `<line x1="${PAD_L}" y1="${ty}" x2="${PAD_L + PLOT_W}" y2="${ty}" stroke="${opts.thresholdLine.color}" stroke-width="3.5" stroke-dasharray="16 10"/>`,
      `<text x="${PAD_L + 22}" y="${(Number(ty) - 14).toFixed(1)}" font-family="${FONT_FAMILY}" font-size="24" font-weight="600" fill="${opts.thresholdLine.color}">${escapeXml(opts.thresholdLine.label)}</text>`
    );
  }

  // Data polylines
  for (const s of opts.series) {
    if (s.points.length === 0) continue;
    const ptsStr = s.points
      .map((p) => `${mapX(p.x).toFixed(1)},${mapY(p.y).toFixed(1)}`)
      .join(' ');
    const dashAttr = s.dash ? ` stroke-dasharray="${s.dash}"` : '';
    lines.push(
      `<polyline fill="none" stroke="${s.color}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"${dashAttr} points="${ptsStr}"/>`
    );
  }

  // Plot frame & axis titles
  lines.push(
    `<rect x="${PAD_L}" y="${PAD_T}" width="${PLOT_W}" height="${PLOT_H}" fill="none" stroke="#111827" stroke-width="3.5"/>`,
    `<text x="${PAD_L + PLOT_W / 2}" y="${SVG_H - 52}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="34" font-weight="700" fill="#111827">${escapeXml(opts.xLabel)}</text>`,
    `<text x="68" y="${PAD_T + PLOT_H / 2}" text-anchor="middle" transform="rotate(-90 68 ${PAD_T + PLOT_H / 2})" font-family="${FONT_FAMILY}" font-size="34" font-weight="700" fill="#111827">${escapeXml(opts.yLabel)}</text>`,
    renderLegend(opts.series),
    `</svg>`
  );
  return lines.join('\n');
}

/**
 * Generates a pure vector 2400x1500 white-background SVG figure for academic papers.
 */
export function buildPublicationFigureSvg(
  kind: PublicationFigureKind,
  data: PublicationFigureData
): string {
  const history = data.history ?? [];
  const settlingFromHistory = history
    .filter((h) => h.phase === 'settling')
    .reduce((acc, h) => Math.max(acc, h.simTimeSec), 0);
  const settlingEndSec =
    data.settlingDurationSec && data.settlingDurationSec > 0
      ? data.settlingDurationSec
      : settlingFromHistory > 0
        ? settlingFromHistory
        : undefined;

  if (kind === 'four-way') {
    const suffix = data.titleNote ? ` (${data.titleNote})` : '';
    return renderTimeSeriesSvg({
      title: `4-Way Cumulative Particle Transport${suffix}`,
      xLabel: 'Simulation Time t (s)',
      yLabel: 'Cumulative Particle Count (-)',
      settlingEndSec,
      series: [
        {
          label: 'Right -> Mech',
          color: '#0072B2',
          points: history.map((h) => ({ x: h.simTimeSec, y: h.rightToMechCount })),
        },
        {
          label: 'Mech -> Left',
          color: '#009E73',
          points: history.map((h) => ({ x: h.simTimeSec, y: h.mechToLeftCount })),
        },
        {
          label: 'Left -> Mech',
          color: '#E69F00',
          dash: '12 8',
          points: history.map((h) => ({ x: h.simTimeSec, y: h.leftToMechCount })),
        },
        {
          label: 'Mech -> Right',
          color: '#D55E00',
          dash: '12 8',
          points: history.map((h) => ({ x: h.simTimeSec, y: h.mechToRightCount })),
        },
      ],
    });
  }

  if (kind === 'chamber-mass') {
    const suffix = data.titleNote ? ` (${data.titleNote})` : '';
    return renderTimeSeriesSvg({
      title: `Chamber Particle Mass Evolution${suffix}`,
      xLabel: 'Simulation Time t (s)',
      yLabel: 'Chamber Mass (g)',
      settlingEndSec,
      series: [
        {
          label: 'Right Chamber',
          color: '#0072B2',
          points: history.map((h) => ({
            x: h.simTimeSec,
            y: (h.rightChamberMassKg ?? 0) * 1000,
          })),
        },
        {
          label: 'Seal Mechanism',
          color: '#009E73',
          points: history.map((h) => ({
            x: h.simTimeSec,
            y: (h.mechMassKg ?? 0) * 1000,
          })),
        },
        {
          label: 'Left Chamber',
          color: '#D55E00',
          points: history.map((h) => ({
            x: h.simTimeSec,
            y: (h.leftChamberMassKg ?? 0) * 1000,
          })),
        },
      ],
    });
  }

  // kind === 'packing'
  const suffix = data.titleNote ? ` (${data.titleNote})` : '';
  const packingPts = data.packingSeries ?? [];
  const threshold = data.selfSealThreshold ?? 0.45;
  const hasMinLocal = packingPts.some((p) => typeof p.minLocalPackingFraction === 'number');
  const series: SeriesSpec[] = [
    {
      label: 'Seal Zone φ (Mean)',
      color: '#0072B2',
      points: packingPts.map((p) => ({ x: p.simTimeSec, y: p.packingFraction })),
    },
  ];
  if (hasMinLocal) {
    series.push({
      label: 'Min Local φ (Void Check)',
      color: '#CC79A7',
      dash: '10 8',
      points: packingPts
        .filter((p) => typeof p.minLocalPackingFraction === 'number')
        .map((p) => ({ x: p.simTimeSec, y: p.minLocalPackingFraction ?? 0 })),
    });
  }
  return renderTimeSeriesSvg({
    title: `Seal Zone Packing Fraction Evolution${suffix}`,
    xLabel: 'Simulation Time t (s)',
    yLabel: 'Packing Fraction φ (-)',
    settlingEndSec,
    forcedYMax: Math.max(0.65, threshold + 0.1),
    thresholdLine: {
      y: threshold,
      label: `Self-Seal Threshold (φ = ${threshold.toFixed(2)})`,
      color: '#D55E00',
    },
    series,
  });
}

function triggerDownloadUrl(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

async function svgStringToWhitePngDataUrl(svg: string): Promise<string> {
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('SVG -> PNG 変換用画像の読み込みに失敗しました。'));
      el.src = svgUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = SVG_W;
    canvas.height = SVG_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D Canvas コンテキストの取得に失敗しました。');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, SVG_W, SVG_H);
    ctx.drawImage(img, 0, 0, SVG_W, SVG_H);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

/**
 * Generates and downloads a publication-ready 2400x1500 white-background PNG or vector SVG.
 */
export async function exportPublicationFigure(
  kind: PublicationFigureKind,
  format: PublicationExportFormat,
  data: PublicationFigureData,
  filenameBase: string
): Promise<void> {
  const svg = buildPublicationFigureSvg(kind, data);
  if (format === 'svg') {
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      triggerDownloadUrl(url, `${filenameBase}.svg`);
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return;
  }

  const pngUrl = await svgStringToWhitePngDataUrl(svg);
  triggerDownloadUrl(pngUrl, `${filenameBase}.png`);
}
