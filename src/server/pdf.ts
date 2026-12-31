import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import type {
  BBox,
  DistrictStatus,
  GeoJsonGeometry,
  PdfExportOptions,
  PdfGridOption,
  PdfOrientation,
  PdfPaperSize,
} from '../shared/types.js';

export interface PdfDistrictData {
  id: number;
  name: string;
  status: DistrictStatus;
  geojson: GeoJsonGeometry;
  centerLat: number;
  centerLng: number;
  bbox: BBox;
}

export interface PdfSpotData {
  id: number;
  name: string;
  lat: number;
  lng: number;
  color?: string | null;
}

export interface GenerateProjectPdfParams {
  projectName: string;
  districts: PdfDistrictData[];
  spots: PdfSpotData[];
  options: PdfExportOptions;
}

const FONT_REGULAR_PATH = '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc';
const FONT_BOLD_PATH = '/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc';

const PAPER_POINTS: Record<PdfPaperSize, [number, number]> = {
  A4: [595.28, 841.89],
  A3: [841.89, 1190.55],
};

const ROW_LABELS = ['A', 'B', 'C', 'D', 'E', 'F'];

const STATUS_COLORS: Record<DistrictStatus, { fill: string; stroke: string; labelText: string }> = {
  unvisited: { fill: '#cbd5e1', stroke: '#64748b', labelText: '#0f172a' },
  selected: { fill: '#ef4444', stroke: '#991b1b', labelText: '#7f1d1d' },
  completed: { fill: '#22c55e', stroke: '#166534', labelText: '#14532d' },
};

const PAGE_MARGIN = 28;
const HEADER_HEIGHT = 44;
const FOOTER_HEIGHT = 24;
const OVERLAP_RATIO = 0.05; // 貼り合わせ用の重複余白 5%

interface ProjectedBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function resolveGrid(grid: PdfGridOption, districtCount: number): [number, number] {
  if (grid === '1x1') return [1, 1];
  if (grid === '2x2') return [2, 2];
  if (grid === '3x3') return [3, 3];
  if (grid === '4x4') return [4, 4];
  // auto
  if (districtCount <= 50) return [1, 1];
  if (districtCount <= 150) return [2, 2];
  if (districtCount <= 350) return [3, 3];
  return [4, 4];
}

function computeOverallBBox(districts: PdfDistrictData[]): BBox {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const d of districts) {
    if (!Number.isFinite(d.bbox[0])) continue;
    if (d.bbox[0] < minLng) minLng = d.bbox[0];
    if (d.bbox[1] < minLat) minLat = d.bbox[1];
    if (d.bbox[2] > maxLng) maxLng = d.bbox[2];
    if (d.bbox[3] > maxLat) maxLat = d.bbox[3];
  }
  if (!Number.isFinite(minLng)) {
    return [139.7, 35.6, 139.8, 35.7];
  }
  return [minLng, minLat, maxLng, maxLat];
}

function boxesIntersect(a: ProjectedBox, b: ProjectedBox): boolean {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
}

function makeProjector(bbox: BBox) {
  const centerLat = (bbox[1] + bbox[3]) / 2;
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const minLng = bbox[0];
  const maxLat = bbox[3];
  return {
    cosLat,
    project(lng: number, lat: number): [number, number] {
      return [(lng - minLng) * cosLat, maxLat - lat];
    },
    bboxToBox(b: BBox): ProjectedBox {
      const [x1, y1] = [(b[0] - minLng) * cosLat, maxLat - b[3]];
      const [x2, y2] = [(b[2] - minLng) * cosLat, maxLat - b[1]];
      return {
        minX: Math.min(x1, x2),
        minY: Math.min(y1, y2),
        maxX: Math.max(x1, x2),
        maxY: Math.max(y1, y2),
      };
    },
  };
}

function resolvePageSize(
  paperSize: PdfPaperSize,
  orientation: PdfOrientation,
  spanX: number,
  spanY: number
): [number, number] {
  const [shortSide, longSide] = PAPER_POINTS[paperSize];
  const isLandscape =
    orientation === 'landscape' ? true : orientation === 'portrait' ? false : spanX >= spanY;
  return isLandscape ? [longSide, shortSide] : [shortSide, longSide];
}

function registerJapaneseFonts(doc: PDFKit.PDFDocument): { regular: string; bold: string } {
  if (fs.existsSync(FONT_REGULAR_PATH)) {
    doc.registerFont('jp-regular', FONT_REGULAR_PATH, 'NotoSansCJKjp-Regular');
    if (fs.existsSync(FONT_BOLD_PATH)) {
      doc.registerFont('jp-bold', FONT_BOLD_PATH, 'NotoSansCJKjp-Bold');
      return { regular: 'jp-regular', bold: 'jp-bold' };
    }
    return { regular: 'jp-regular', bold: 'jp-regular' };
  }
  return { regular: 'Helvetica', bold: 'Helvetica-Bold' };
}

function estimateScaleBar(viewSpanLng: number, mapDrawWidthPt: number, centerLat: number): {
  barWidthPt: number;
  label: string;
} {
  const metersPerDegLng = 111_320 * Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const totalMeters = viewSpanLng * metersPerDegLng;
  const ptPerMeter = mapDrawWidthPt / Math.max(totalMeters, 1);
  const candidates = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  let best = candidates[0];
  for (const m of candidates) {
    const w = m * ptPerMeter;
    if (w >= 36 && w <= 120) {
      best = m;
    }
  }
  const barWidthPt = Math.min(120, Math.max(24, best * ptPerMeter));
  const label = best >= 1000 ? `${best / 1000} km` : `${best} m`;
  return { barWidthPt, label };
}

function drawPolygonGeometry(
  doc: PDFKit.PDFDocument,
  geometry: GeoJsonGeometry,
  toPage: (lng: number, lat: number) => [number, number]
): void {
  const polygons: number[][][][] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates as number[][][]]
      : (geometry.coordinates as number[][][][]);

  for (const poly of polygons) {
    for (const ring of poly) {
      if (ring.length < 3) continue;
      const [sx, sy] = toPage(ring[0][0], ring[0][1]);
      doc.moveTo(sx, sy);
      for (let i = 1; i < ring.length; i++) {
        const [px, py] = toPage(ring[i][0], ring[i][1]);
        doc.lineTo(px, py);
      }
      doc.closePath();
    }
  }
}

interface TileCell {
  col: number;
  row: number;
  label: string;
  coreBox: ProjectedBox;
  drawBox: ProjectedBox;
  pageNumber: number;
}

interface LabelRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function rectsOverlap(a: LabelRect, b: LabelRect): boolean {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

export async function generateProjectMapPdf(
  params: GenerateProjectPdfParams
): Promise<Buffer> {
  const { projectName, districts, spots, options } = params;
  const overallBBox = computeOverallBBox(districts);
  const centerLat = (overallBBox[1] + overallBBox[3]) / 2;
  const projector = makeProjector(overallBBox);
  const worldBox = projector.bboxToBox(overallBBox);
  const worldSpanX = Math.max(worldBox.maxX - worldBox.minX, 1e-6);
  const worldSpanY = Math.max(worldBox.maxY - worldBox.minY, 1e-6);

  const [cols, rows] = resolveGrid(options.grid, districts.length);
  const isMultiPage = cols * rows > 1;
  const showIndexPage = isMultiPage && options.includeIndex;

  const districtBoxes = districts.map((d) => {
    const box = projector.bboxToBox(d.bbox);
    const area = Math.max(0, (box.maxX - box.minX) * (box.maxY - box.minY));
    return { district: d, box, area };
  });

  // セル分割と空白セル除外
  const cellW = worldSpanX / cols;
  const cellH = worldSpanY / rows;
  const overlapX = isMultiPage ? cellW * OVERLAP_RATIO : 0;
  const overlapY = isMultiPage ? cellH * OVERLAP_RATIO : 0;

  const allCells: TileCell[] = [];
  const activeCellMap = new Map<string, TileCell>();
  let nextPageNum = showIndexPage ? 2 : 1;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const coreBox: ProjectedBox = {
        minX: worldBox.minX + col * cellW,
        minY: worldBox.minY + row * cellH,
        maxX: worldBox.minX + (col + 1) * cellW,
        maxY: worldBox.minY + (row + 1) * cellH,
      };
      const drawBox: ProjectedBox = {
        minX: coreBox.minX - overlapX,
        minY: coreBox.minY - overlapY,
        maxX: coreBox.maxX + overlapX,
        maxY: coreBox.maxY + overlapY,
      };

      const hasDistrict =
        !isMultiPage || districtBoxes.some((db) => boxesIntersect(db.box, drawBox));

      if (hasDistrict) {
        const label = isMultiPage ? `${ROW_LABELS[row] ?? row + 1}-${col + 1}` : '全体';
        const cell: TileCell = {
          col,
          row,
          label,
          coreBox,
          drawBox,
          pageNumber: nextPageNum++,
        };
        allCells.push(cell);
        activeCellMap.set(`${row}:${col}`, cell);
      }
    }
  }

  const totalPages = (showIndexPage ? 1 : 0) + allCells.length;
  const [pageW, pageH] = resolvePageSize(
    options.paperSize,
    options.orientation,
    isMultiPage ? cellW : worldSpanX,
    isMultiPage ? cellH : worldSpanY
  );

  const doc = new PDFDocument({
    size: [pageW, pageH],
    margin: 0,
    autoFirstPage: false,
    info: {
      Title: `${projectName} 街区地図`,
      Author: '◯◯ヤッホー！ロケ地アプリ',
    },
  });

  const fonts = registerJapaneseFonts(doc);

  const chunks: Buffer[] = [];
  const pdfBufferPromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const drawHeaderAndFooter = (
    pageNum: number,
    subtitle: string,
    scaleSpanLng: number,
    mapDrawWidthPt: number
  ) => {
    // ヘッダー背景ライン
    doc.font(fonts.bold).fontSize(14).fillColor('#0f172a');
    doc.text(projectName, PAGE_MARGIN, 18, { lineBreak: false });

    doc.font(fonts.regular).fontSize(9).fillColor('#475569');
    doc.text(subtitle, PAGE_MARGIN, 35, { lineBreak: false });

    // 右上: ページ番号と凡例
    const pageText = `P. ${pageNum} / ${totalPages}`;
    doc.font(fonts.bold).fontSize(10).fillColor('#334155');
    doc.text(pageText, pageW - PAGE_MARGIN - 80, 18, { width: 80, align: 'right', lineBreak: false });

    const legendItems: Array<{ color: string; label: string }> = [
      { color: '#cbd5e1', label: '未ロケ' },
      { color: '#ef4444', label: '決定済' },
      { color: '#22c55e', label: '完了' },
      { color: '#f97316', label: '地点' },
    ];
    let lx = pageW - PAGE_MARGIN;
    doc.font(fonts.regular).fontSize(7.5);
    for (let i = legendItems.length - 1; i >= 0; i--) {
      const item = legendItems[i];
      const textW = doc.widthOfString(item.label);
      lx -= textW;
      doc.fillColor('#334155').text(item.label, lx, 36, { lineBreak: false });
      lx -= 10;
      if (item.label === '地点') {
        doc.circle(lx + 4, 39.5, 3).fill(item.color);
      } else {
        doc.rect(lx, 36, 7, 7).fill(item.color);
      }
      lx -= 10;
    }

    // ヘッダー下線
    doc
      .moveTo(PAGE_MARGIN, PAGE_MARGIN + HEADER_HEIGHT - 14)
      .lineTo(pageW - PAGE_MARGIN, PAGE_MARGIN + HEADER_HEIGHT - 14)
      .lineWidth(0.75)
      .strokeColor('#cbd5e1')
      .stroke();

    // フッター
    const fy = pageH - PAGE_MARGIN + 6;
    const scale = estimateScaleBar(scaleSpanLng, mapDrawWidthPt, centerLat);
    doc
      .moveTo(PAGE_MARGIN, fy + 6)
      .lineTo(PAGE_MARGIN + scale.barWidthPt, fy + 6)
      .lineWidth(1.5)
      .strokeColor('#334155')
      .stroke();
    doc
      .moveTo(PAGE_MARGIN, fy + 2)
      .lineTo(PAGE_MARGIN, fy + 6)
      .moveTo(PAGE_MARGIN + scale.barWidthPt, fy + 2)
      .lineTo(PAGE_MARGIN + scale.barWidthPt, fy + 6)
      .lineWidth(1)
      .strokeColor('#334155')
      .stroke();
    doc.font(fonts.regular).fontSize(7.5).fillColor('#334155');
    doc.text(scale.label, PAGE_MARGIN + scale.barWidthPt + 6, fy + 0.5, { lineBreak: false });

    const attribution = '地図データ: 住所LOD (https://uedayou.net/loa/) / ◯◯ヤッホー！アプリ';
    doc.font(fonts.regular).fontSize(7).fillColor('#64748b');
    doc.text(attribution, PAGE_MARGIN, fy + 1, {
      width: pageW - PAGE_MARGIN * 2,
      align: 'right',
      lineBreak: false,
    });
  };

  const mapAreaX = PAGE_MARGIN;
  const mapAreaY = PAGE_MARGIN + HEADER_HEIGHT - 6;
  const mapAreaW = pageW - PAGE_MARGIN * 2;
  const mapAreaH = pageH - mapAreaY - FOOTER_HEIGHT - 12;

  const makeBoxTransform = (targetBox: ProjectedBox, pad = 6) => {
    const spanX = Math.max(targetBox.maxX - targetBox.minX, 1e-6);
    const spanY = Math.max(targetBox.maxY - targetBox.minY, 1e-6);
    const availW = mapAreaW - pad * 2;
    const availH = mapAreaH - pad * 2;
    const scale = Math.min(availW / spanX, availH / spanY);
    const drawW = spanX * scale;
    const drawH = spanY * scale;
    const offsetX = mapAreaX + (mapAreaW - drawW) / 2;
    const offsetY = mapAreaY + (mapAreaH - drawH) / 2;

    return {
      scale,
      offsetX,
      offsetY,
      drawW,
      drawH,
      toPage(lng: number, lat: number): [number, number] {
        const [wx, wy] = projector.project(lng, lat);
        return [offsetX + (wx - targetBox.minX) * scale, offsetY + (wy - targetBox.minY) * scale];
      },
      worldToPage(wx: number, wy: number): [number, number] {
        return [offsetX + (wx - targetBox.minX) * scale, offsetY + (wy - targetBox.minY) * scale];
      },
    };
  };

  // === 1ページ目: 全体索引図 ===
  if (showIndexPage) {
    doc.addPage({ size: [pageW, pageH], margin: 0 });
    const tr = makeBoxTransform(worldBox, 12);
    const spanLng = worldSpanX / projector.cosLat;
    drawHeaderAndFooter(
      1,
      `全体索引図（${cols}×${rows} 分割 / 全 ${districts.length} 街区 / 出力 ${allCells.length} タイル）`,
      spanLng,
      tr.drawW
    );

    // 全街区ポリゴン（薄めの枠線で全体像を把握）
    for (const { district } of districtBoxes) {
      const style = STATUS_COLORS[district.status];
      doc.save();
      drawPolygonGeometry(doc, district.geojson, tr.toPage);
      doc.lineWidth(0.35).fillAndStroke(style.fill, '#ffffff');
      doc.restore();
    }

    // グリッド枠とセル番号
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x1 = worldBox.minX + col * cellW;
        const y1 = worldBox.minY + row * cellH;
        const [px1, py1] = tr.worldToPage(x1, y1);
        const [px2, py2] = tr.worldToPage(x1 + cellW, y1 + cellH);
        const cw = px2 - px1;
        const ch = py2 - py1;
        const cell = activeCellMap.get(`${row}:${col}`);

        doc.save();
        if (cell) {
          doc
            .rect(px1, py1, cw, ch)
            .lineWidth(1)
            .dash(4, { space: 3 })
            .strokeColor('#ea580c')
            .stroke();
          doc.undash();

          // セル中央ラベルバッジ
          const labelText = `${cell.label}`;
          const pageBadge = `P.${cell.pageNumber}`;
          doc.font(fonts.bold).fontSize(12);
          const w1 = doc.widthOfString(labelText);
          doc.font(fonts.regular).fontSize(8.5);
          const w2 = doc.widthOfString(pageBadge);
          const bw = Math.max(w1, w2) + 16;
          const bh = 30;
          const bx = px1 + (cw - bw) / 2;
          const by = py1 + (ch - bh) / 2;

          doc.roundedRect(bx, by, bw, bh, 5).fillOpacity(0.86).fill('#ffffff');
          doc.fillOpacity(1).roundedRect(bx, by, bw, bh, 5).lineWidth(0.9).strokeColor('#ea580c').stroke();
          doc.font(fonts.bold).fontSize(11).fillColor('#c2410c');
          doc.text(labelText, bx, by + 3, { width: bw, align: 'center', lineBreak: false });
          doc.font(fonts.regular).fontSize(8).fillColor('#334155');
          doc.text(pageBadge, bx, by + 17, { width: bw, align: 'center', lineBreak: false });
        } else {
          doc
            .rect(px1, py1, cw, ch)
            .lineWidth(0.5)
            .dash(2, { space: 3 })
            .strokeColor('#cbd5e1')
            .stroke();
          doc.undash();
        }
        doc.restore();
      }
    }
  }

  // === 各地図ページ ===
  for (const cell of allCells) {
    doc.addPage({ size: [pageW, pageH], margin: 0 });
    const tr = makeBoxTransform(cell.drawBox, isMultiPage ? 16 : 6);
    const viewSpanLng = (cell.drawBox.maxX - cell.drawBox.minX) / projector.cosLat;
    const subtitle = isMultiPage
      ? `分割エリア ${cell.label}（${cols}×${rows} 分割 / のりしろ 5% 付き）`
      : `全体図（全 ${districts.length} 街区 / 訪問地点 ${spots.length} 件）`;
    drawHeaderAndFooter(cell.pageNumber, subtitle, viewSpanLng, tr.drawW);

    // 描画対象クリッピング枠
    const [clipX, clipY] = tr.worldToPage(cell.drawBox.minX, cell.drawBox.minY);
    const [clipX2, clipY2] = tr.worldToPage(cell.drawBox.maxX, cell.drawBox.maxY);
    const clipW = clipX2 - clipX;
    const clipH = clipY2 - clipY;

    doc.save();
    doc.rect(clipX, clipY, clipW, clipH).fill('#f8fafc');
    doc.rect(clipX, clipY, clipW, clipH).clip();

    // タイルと交差する街区を抽出
    const visibleDistricts = districtBoxes.filter((db) => boxesIntersect(db.box, cell.drawBox));
    // 状態が目立つよう描画順を整理
    visibleDistricts.sort((a, b) => {
      const rank = (s: DistrictStatus) => (s === 'selected' ? 2 : s === 'completed' ? 1 : 0);
      return rank(a.district.status) - rank(b.district.status);
    });

    // 街区ポリゴン描画
    for (const { district } of visibleDistricts) {
      const style = STATUS_COLORS[district.status];
      doc.save();
      drawPolygonGeometry(doc, district.geojson, tr.toPage);
      doc.fillColor(style.fill).strokeColor('#ffffff').lineWidth(isMultiPage ? 0.85 : 0.6);
      doc.fillAndStroke('even-odd');
      doc.restore();
    }

    // 訪問地点ピン描画
    for (const spot of spots) {
      const [sx, sy] = tr.toPage(spot.lng, spot.lat);
      if (sx < clipX - 10 || sx > clipX2 + 10 || sy < clipY - 10 || sy > clipY2 + 10) continue;
      doc.save();
      doc.circle(sx, sy, 3.8).fillColor(spot.color ?? '#f97316').strokeColor('#ffffff').lineWidth(1).fillAndStroke();
      doc.circle(sx, sy, 1.3).fill('#ffffff');
      doc.restore();
    }

    // 街区名ラベル（面積順・衝突回避）
    const placedLabels: LabelRect[] = [];
    const labelCandidates = [...visibleDistricts].sort((a, b) => {
      const rank = (s: DistrictStatus) => (s === 'unvisited' ? 0 : 1);
      const rDiff = rank(b.district.status) - rank(a.district.status);
      if (rDiff !== 0) return rDiff;
      return b.area - a.area;
    });

    for (const { district, box } of labelCandidates) {
      const [cx, cy] = tr.toPage(district.centerLng, district.centerLat);
      if (cx < clipX + 6 || cx > clipX2 - 6 || cy < clipY + 5 || cy > clipY2 - 5) continue;

      const polyPixelW = (box.maxX - box.minX) * tr.scale;
      const polyPixelH = (box.maxY - box.minY) * tr.scale;
      const polyMaxDim = Math.max(polyPixelW, polyPixelH);
      if (district.status === 'unvisited' && polyMaxDim < 12) continue;

      const fontSize = Math.min(8.5, Math.max(4.5, polyMaxDim * 0.14));
      doc.font(fonts.regular).fontSize(fontSize);
      const text = district.name;
      const tw = doc.widthOfString(text);
      const th = fontSize * 1.15;
      const rect: LabelRect = {
        x1: cx - tw / 2 - 1.5,
        y1: cy - th / 2 - 0.5,
        x2: cx + tw / 2 + 1.5,
        y2: cy + th / 2 + 0.5,
      };

      if (placedLabels.some((p) => rectsOverlap(p, rect))) continue;
      placedLabels.push(rect);

      // 白背景の薄いハローで可読性を確保
      doc
        .save()
        .fillOpacity(0.72)
        .roundedRect(rect.x1, rect.y1, tw + 3, th + 1, 1.5)
        .fill('#ffffff')
        .restore();

      const labelColor = STATUS_COLORS[district.status].labelText;
      doc.font(fonts.bold).fontSize(fontSize).fillColor(labelColor);
      doc.text(text, cx - tw / 2, cy - fontSize * 0.52, { lineBreak: false });
    }

    // 複数枚分割時: のりしろ境界（コアエリアの破線）
    if (isMultiPage) {
      const [coreX1, coreY1] = tr.worldToPage(cell.coreBox.minX, cell.coreBox.minY);
      const [coreX2, coreY2] = tr.worldToPage(cell.coreBox.maxX, cell.coreBox.maxY);
      doc
        .save()
        .rect(coreX1, coreY1, coreX2 - coreX1, coreY2 - coreY1)
        .lineWidth(0.7)
        .dash(3, { space: 3 })
        .strokeColor('#ea580c')
        .stroke()
        .undash()
        .restore();
    }

    doc.restore();

    // 地図領域外枠
    doc.rect(clipX, clipY, clipW, clipH).lineWidth(0.9).strokeColor('#64748b').stroke();

    // 複数枚分割時: 四辺外側に隣接タイル案内
    if (isMultiPage) {
      doc.font(fonts.regular).fontSize(7.5).fillColor('#475569');
      const topNeighbor = activeCellMap.get(`${cell.row - 1}:${cell.col}`);
      const bottomNeighbor = activeCellMap.get(`${cell.row + 1}:${cell.col}`);
      const leftNeighbor = activeCellMap.get(`${cell.row}:${cell.col - 1}`);
      const rightNeighbor = activeCellMap.get(`${cell.row}:${cell.col + 1}`);

      if (topNeighbor) {
        doc.text(`↑ ${topNeighbor.label} (P.${topNeighbor.pageNumber})`, clipX, clipY - 12, {
          width: clipW,
          align: 'center',
          lineBreak: false,
        });
      }
      if (bottomNeighbor) {
        doc.text(
          `↓ ${bottomNeighbor.label} (P.${bottomNeighbor.pageNumber})`,
          clipX,
          clipY2 + 3,
          { width: clipW, align: 'center', lineBreak: false }
        );
      }
      if (leftNeighbor) {
        doc.text(
          `← ${leftNeighbor.label}`,
          Math.max(4, clipX - 42),
          clipY + clipH / 2 - 4,
          { width: 38, align: 'right', lineBreak: false }
        );
      }
      if (rightNeighbor) {
        doc.text(`→ ${rightNeighbor.label}`, clipX2 + 3, clipY + clipH / 2 - 4, {
          width: 40,
          align: 'left',
          lineBreak: false,
        });
      }
    }
  }

  doc.end();
  return pdfBufferPromise;
}
