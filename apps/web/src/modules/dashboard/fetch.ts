import { dashboardDataSchema, type DashboardData } from '@hive/contracts';
import { api } from '@/shell';

export function fetchDashboard(projectId: string | null): Promise<DashboardData> {
  return api.get('/api/dashboard', dashboardDataSchema, { query: projectId ? { projectId } : {} });
}
