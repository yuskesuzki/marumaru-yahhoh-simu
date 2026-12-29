import type {
  CreateProjectConflictResponse,
  CreateProjectResponse,
  DistrictDetail,
  DistrictStatus,
  MunicipalityMaster,
  ProjectDetail,
  ProjectSummary,
  ResetProjectResponse,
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

  async createProject(loaUri: string): Promise<
    | { ok: true; project: ProjectSummary }
    | { ok: false; conflict: true; existingProjectId: number; message: string }
  > {
    try {
      const res = await request<CreateProjectResponse>('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loaUri }),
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
};
