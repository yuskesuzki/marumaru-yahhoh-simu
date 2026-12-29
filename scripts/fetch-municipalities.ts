import fs from 'node:fs/promises';
import path from 'node:path';
import type { MunicipalityMaster } from '../shared/types.js';

const PREFECTURES = [
  '北海道',
  '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
  '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県',
  '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県',
  '鳥取県', '島根県', '岡山県', '広島県', '山口県',
  '徳島県', '香川県', '愛媛県', '高知県',
  '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
];

const DESIGNATED_CITIES = new Set([
  '札幌市',
  '仙台市',
  'さいたま市',
  '千葉市',
  '横浜市',
  '川崎市',
  '相模原市',
  '新潟市',
  '静岡市',
  '浜松市',
  '名古屋市',
  '京都市',
  '大阪市',
  '堺市',
  '神戸市',
  '岡山市',
  '広島市',
  '北九州市',
  '福岡市',
  '熊本市',
]);

const HAS_PART_KEY = 'http://purl.org/dc/terms/hasPart';
const BASE_URL = 'https://uedayou.net/loa/';

type LoaJson = Record<string, Record<string, Array<{ type: string; value: string }>>>;

async function fetchJsonWithRetry(url: string, retries = 3): Promise<LoaJson> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return (await res.json()) as LoaJson;
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

function extractHasPart(data: LoaJson): string[] {
  const rootKey = Object.keys(data)[0];
  if (!rootKey) return [];
  const parts = data[rootKey]?.[HAS_PART_KEY] ?? [];
  return parts
    .map((p) => p.value)
    .filter((v): v is string => typeof v === 'string' && v.startsWith(BASE_URL));
}

function uriToFullName(uri: string): string {
  return decodeURIComponent(uri.slice(BASE_URL.length));
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function loop() {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => loop());
  await Promise.all(workers);
  return results;
}

async function main() {
  console.log('住所LODから47都道府県の市区町村一覧を取得しています...');

  const prefResults = await runWithConcurrency(PREFECTURES, 6, async (pref) => {
    const url = `${BASE_URL}${encodeURIComponent(pref)}.json`;
    const data = await fetchJsonWithRetry(url);
    const partUris = extractHasPart(data);
    console.log(`  ${pref}: ${partUris.length} 件`);
    return { pref, partUris };
  });

  const municipalities: MunicipalityMaster[] = [];
  const designatedTargets: Array<{ pref: string; cityName: string; uri: string }> = [];

  for (const { pref, partUris } of prefResults) {
    for (const uri of partUris) {
      const fullName = uriToFullName(uri);
      const municipality = fullName.startsWith(pref) ? fullName.slice(pref.length) : fullName;

      if (DESIGNATED_CITIES.has(municipality)) {
        designatedTargets.push({ pref, cityName: municipality, uri });
      } else {
        municipalities.push({
          prefecture: pref,
          municipality,
          fullName,
          loaUri: uri,
        });
      }
    }
  }

  console.log(`政令指定都市 ${designatedTargets.length} 市の区を展開しています...`);

  const wardResults = await runWithConcurrency(designatedTargets, 6, async (target) => {
    const url = `${BASE_URL}${encodeURIComponent(target.pref + target.cityName)}.json`;
    const data = await fetchJsonWithRetry(url);
    const partUris = extractHasPart(data);
    console.log(`  ${target.pref}${target.cityName}: ${partUris.length} 区`);
    return partUris.map((uri) => {
      const fullName = uriToFullName(uri);
      const municipality = fullName.startsWith(target.pref)
        ? fullName.slice(target.pref.length)
        : fullName;
      return {
        prefecture: target.pref,
        municipality,
        fullName,
        loaUri: uri,
      } satisfies MunicipalityMaster;
    });
  });

  for (const list of wardResults) {
    municipalities.push(...list);
  }

  // 都道府県順・名称順でソートし、重複排除
  const prefOrder = new Map(PREFECTURES.map((p, i) => [p, i]));
  const seen = new Set<string>();
  const unique = municipalities.filter((m) => {
    if (seen.has(m.loaUri)) return false;
    seen.add(m.loaUri);
    return true;
  });

  unique.sort((a, b) => {
    const pa = prefOrder.get(a.prefecture) ?? 999;
    const pb = prefOrder.get(b.prefecture) ?? 999;
    if (pa !== pb) return pa - pb;
    return a.municipality.localeCompare(b.municipality, 'ja');
  });

  const outPath = path.resolve(process.cwd(), 'data/municipalities.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(unique, null, 2), 'utf8');

  console.log(`完了: ${unique.length} 件を ${outPath} に保存しました。`);
}

main().catch((err) => {
  console.error('マスターデータ生成に失敗しました:', err);
  process.exit(1);
});
