import type {
  CreateProjectConflictResponse,
  CreateProjectResponse,
  DistrictDetail,
  DistrictStatus,
  MunicipalityMaster,
  PdfExportOptions,
  ProjectDetail,
  ProjectScope,
  ProjectSummary,
  ResetProjectResponse,
  ReverseGeocodeResult,
  SpotColor,
  SpotItem,
} from '../../shared/types';

export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, init);
  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => null) : null;

  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `通信エラーが発生しました (HTTP ${res.status})`;
    throw new ApiError(message, res.status, data);
  }
  return data as T;
}

export const api = {
  searchMunicipalities(query: string, limit = 40): Promise<MunicipalityMaster[]> {
    const params = new URLSearchParams({ q: query, limit: String(limit) });
    return request<{ items: MunicipalityMaster[] }>(`/api/municipalities?${params}`).then(
      (r) => r.items
    );
  },

  listProjects(): Promise<ProjectSummary[]> {
    return request<{ items: ProjectSummary[] }>('/api/projects').then((r) => r.items);
  },

  async createProject(
    loaUri: string,
    scope: ProjectScope = 'district',
    tags: string[] = []
  ): Promise<
    | { ok: true; project: ProjectSummary }
    | { ok: false; conflict: true; existingProjectId: number; message: string }
  > {
    try {
      const res = await request<CreateProjectResponse>('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loaUri, scope, tags }),
      });
      return { ok: true, project: res.project };
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const payload = err.data as CreateProjectConflictResponse | null;
        return {
          ok: false,
          conflict: true,
          existingProjectId: payload?.existingProjectId ?? 0,
          message: err.message,
        };
      }
      throw err;
    }
  },

  getProject(id: number): Promise<ProjectDetail> {
    return request<ProjectDetail>(`/api/projects/${id}`);
  },

  reloadProject(id: number): Promise<{ project: ProjectSummary }> {
    return request<{ project: ProjectSummary }>(`/api/projects/${id}/reload`, {
      method: 'POST',
    });
  },

  deleteProject(id: number): Promise<{ deleted: true; id: number }> {
    return request(`/api/projects/${id}`, { method: 'DELETE' });
  },

  resetProject(id: number, deleteSpots: boolean): Promise<ResetProjectResponse> {
    return request<ResetProjectResponse>(`/api/projects/${id}/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteSpots }),
    });
  },

  getDistrict(id: number): Promise<DistrictDetail> {
    return request<DistrictDetail>(`/api/districts/${id}`);
  },

  updateDistrictStatus(id: number, status: DistrictStatus): Promise<{ id: number; status: DistrictStatus }> {
    return request(`/api/districts/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  },

  createSpot(districtId: number, formData: FormData): Promise<SpotItem> {
    return request<{ spot: SpotItem }>(`/api/districts/${districtId}/spots`, {
      method: 'POST',
      body: formData,
    }).then((r) => r.spot);
  },

  updateSpot(spotId: number, formData: FormData): Promise<SpotItem> {
    return request<{ spot: SpotItem }>(`/api/spots/${spotId}`, {
      method: 'PUT',
      body: formData,
    }).then((r) => r.spot);
  },

  deleteSpot(spotId: number): Promise<{ deleted: true; id: number }> {
    return request(`/api/spots/${spotId}`, { method: 'DELETE' });
  },

  updateSpotLocation(spotId: number, lat: number, lng: number): Promise<SpotItem> {
    return request<{ spot: SpotItem }>(`/api/spots/${spotId}/location`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lng }),
    }).then((r) => r.spot);
  },

  async downloadProjectGeoJson(projectId: number, fallbackFilename: string): Promise<void> {
    await downloadFile(`/api/projects/${projectId}/export/geojson`, fallbackFilename);
  },

  async downloadDistrictGeoJson(districtId: number, fallbackFilename: string): Promise<void> {
    await downloadFile(`/api/districts/${districtId}/export/geojson`, fallbackFilename);
  },

  async downloadProjectPdf(
    projectId: number,
    options: PdfExportOptions,
    fallbackFilename: string
  ): Promise<void> {
    const params = new URLSearchParams({
      paperSize: options.paperSize,
      orientation: options.orientation,
      grid: options.grid,
      includeIndex: options.includeIndex ? 'true' : 'false',
    });
    await downloadFile(`/api/projects/${projectId}/export/pdf?${params}`, fallbackFilename);
  },

  loadProjectSubpolygons(projectId: number): Promise<{ started: boolean; projectId: number }> {
    return request(`/api/projects/${projectId}/load-subpolygons`, { method: 'POST' });
  },

  updateProjectScope(projectId: number, scope: ProjectScope): Promise<{ project: ProjectSummary }> {
    return request<{ project: ProjectSummary }>(`/api/projects/${projectId}/scope`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope }),
    });
  },

  updateProjectTags(projectId: number, tags: string[]): Promise<{ project: ProjectSummary }> {
    return request<{ project: ProjectSummary }>(`/api/projects/${projectId}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags }),
    });
  },

  getProjectSpotColors(projectId: number): Promise<SpotColor[]> {
    return request<{ items: SpotColor[] }>(`/api/projects/${projectId}/spot-colors`).then(
      (r) => r.items
    );
  },

  updateProjectSpotColors(
    projectId: number,
    colors: Array<{ id?: number; color: string; label: string }>
  ): Promise<SpotColor[]> {
    return request<{ items: SpotColor[] }>(`/api/projects/${projectId}/spot-colors`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colors }),
    }).then((r) => r.items);
  },

  reverseGeocode(lat: number, lng: number, projectId?: number): Promise<ReverseGeocodeResult> {
    const params = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
    });
    if (projectId !== undefined && Number.isInteger(projectId) && projectId > 0) {
      params.set('projectId', String(projectId));
    }
    return request<ReverseGeocodeResult>(`/api/reverse-geocode?${params}`);
  },
};

function parseDownloadFilename(contentDisposition: string | null, fallback: string): string {
  if (contentDisposition) {
    const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;\n]+)/i);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1]);
      } catch {
        // fallback へ
      }
    }
    const asciiMatch = contentDisposition.match(/filename="([^"]+)"/i);
    if (asciiMatch?.[1]) {
      return asciiMatch[1];
    }
  }
  return fallback;
}

async function downloadFile(url: string, fallbackFilename: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `エクスポートに失敗しました (HTTP ${res.status})`;
    throw new ApiError(message, res.status, data);
  }

  const blob = await res.blob();
  const filename = parseDownloadFilename(res.headers.get('content-disposition'), fallbackFilename);
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
