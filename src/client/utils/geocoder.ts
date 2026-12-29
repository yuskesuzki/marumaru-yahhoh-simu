const GEOCODER_SCRIPT_URL = 'https://cdn.geolonia.com/community-geocoder.js';

interface GeoloniaCallbackResult {
  pref?: string;
  city?: string;
  town?: string;
  addr?: string;
  gaiku?: string;
  jyukyo?: string;
  lat: number | null;
  lng: number | null;
  level?: number;
}

declare global {
  interface Window {
    getLatLng?: (
      address: string,
      callback: (latlng: GeoloniaCallbackResult) => void,
      errorCallback?: (error: Error) => void
    ) => void;
  }
}

export interface GeocodeResult {
  lat: number;
  lng: number;
  normalizedAddress: string;
  query: string;
  level: number;
}

let scriptLoadPromise: Promise<void> | null = null;

function ensureGeocoderLoaded(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('ブラウザ環境でのみ利用できます。'));
  }
  if (typeof window.getLatLng === 'function') {
    return Promise.resolve();
  }
  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const startTime = Date.now();
    const waitForGlobal = () => {
      if (typeof window.getLatLng === 'function') {
        resolve();
        return;
      }
      if (Date.now() - startTime > 12_000) {
        scriptLoadPromise = null;
        reject(new Error('ジオコーダーの読み込みがタイムアウトしました。通信環境をご確認ください。'));
        return;
      }
      window.setTimeout(waitForGlobal, 100);
    };

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GEOCODER_SCRIPT_URL}"]`
    );

    if (existing) {
      existing.addEventListener('load', () => waitForGlobal(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          scriptLoadPromise = null;
          reject(new Error('ジオコーダーの読み込みに失敗しました。'));
        },
        { once: true }
      );
      waitForGlobal();
      return;
    }

    const script = document.createElement('script');
    script.src = GEOCODER_SCRIPT_URL;
    script.async = true;
    script.onload = () => waitForGlobal();
    script.onerror = () => {
      scriptLoadPromise = null;
      reject(new Error('ジオコーダーの読み込みに失敗しました。'));
    };
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

function callGetLatLng(query: string): Promise<GeoloniaCallbackResult> {
  return new Promise((resolve, reject) => {
    if (typeof window.getLatLng !== 'function') {
      reject(new Error('ジオコーダーが利用できません。'));
      return;
    }
    window.getLatLng(
      query,
      (res) => resolve(res),
      (err) => reject(err instanceof Error ? err : new Error('住所が見つかりませんでした。'))
    );
  });
}

function formatNormalizedAddress(res: GeoloniaCallbackResult, fallback: string): string {
  const parts = [res.pref, res.city, res.town, res.addr].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );
  return parts.length > 0 ? parts.join('') : fallback;
}

/**
 * Geolonia Community Geocoder を用いて住所文字列から緯度経度を取得する。
 * 市区町村名が省略された入力で失敗した場合は fallbackPrefix を補完して1回リトライする。
 */
export async function geocodeAddress(
  rawAddress: string,
  fallbackPrefix?: string
): Promise<GeocodeResult> {
  const trimmed = rawAddress.trim();
  if (!trimmed) {
    throw new Error('住所を入力してください。');
  }

  await ensureGeocoderLoaded();

  const queries: string[] = [trimmed];
  const prefix = fallbackPrefix?.trim() ?? '';
  if (prefix && !trimmed.includes(prefix)) {
    queries.push(`${prefix}${trimmed}`);
  }

  for (const query of queries) {
    try {
      const res = await callGetLatLng(query);
      if (
        res &&
        typeof res.lat === 'number' &&
        typeof res.lng === 'number' &&
        Number.isFinite(res.lat) &&
        Number.isFinite(res.lng)
      ) {
        return {
          lat: res.lat,
          lng: res.lng,
          normalizedAddress: formatNormalizedAddress(res, query),
          query,
          level: res.level ?? 0,
        };
      }
    } catch {
      // 次の候補（prefix 補完）でリトライ
    }
  }

  throw new Error('住所から位置を特定できませんでした。都道府県・市区町村から入力してお試しください。');
}
