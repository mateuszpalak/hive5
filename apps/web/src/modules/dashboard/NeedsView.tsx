import type { DashboardData } from '@hive/contracts';
import { PageHeader, Spinner } from '@/ui';
import { DecisionsWidget } from './DecisionsWidget';
import { HOME_CONTENT } from './layout';
import { dashboardViewMessages } from './views.messages';

export function NeedsView({ data, loading }: { data: DashboardData | undefined; loading: boolean }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <PageHeader title={dashboardViewMessages.t('needs')} />
      <div className={HOME_CONTENT}>
        {loading || !data ? (
          <div className="flex justify-center p-10">
            <Spinner />
          </div>
        ) : (
          <DecisionsWidget decisions={data.decisions} activity={data.activity} titledByPage />
        )}
      </div>
    </div>
  );
}
