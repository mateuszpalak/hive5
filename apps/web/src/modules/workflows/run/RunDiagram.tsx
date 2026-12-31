import { useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { workflowsMessages } from '../messages';
import type { Catalog, RunDetail } from '../types';
import { GateFooterContext } from './gate-actions';
import { runMessages } from './run-messages';
import { RunGraph } from './RunGraph';
import { StepDetails } from './StepDetails';
import { useRunGraph } from './use-run-view';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

export function RunDiagram({ detail, catalog, initialNode, waitingForYou }: { detail: RunDetail; catalog: Catalog | undefined; initialNode: string | null; waitingForYou: ReadonlySet<string> }) {
  const { edges, bounds, selected, setSelected, nodes, onNodesChange } = useRunGraph(detail, catalog, initialNode, waitingForYou);
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section aria-label={rt('graph')} className="flex min-h-[300px] min-w-0 flex-1 flex-col">
        <ReactFlowProvider>
          <RunGraph nodes={nodes} edges={edges} bounds={bounds} onNodesChange={onNodesChange} selected={selected} onSelect={setSelected} />
        </ReactFlowProvider>
      </section>
      <aside aria-label={tr('stepDetails')} className="flex max-h-[50%] min-h-0 flex-col border-t border-line bg-panel lg:max-h-none lg:w-[380px] lg:shrink-0 lg:border-t-0 lg:border-l">
        <GateFooterContext.Provider value={footer}>
          <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-thin">
            {selected ? (
              <div key={selected} className="animate-rise-in motion-reduce:animate-fade-in">
                <StepDetails detail={detail} nodeId={selected} catalog={catalog} />
              </div>
            ) : (
              <p className="text-sm text-muted">{tr('clickANodeOnThe')}</p>
            )}
          </div>
          <div ref={setFooter} className="shrink-0 border-t border-line bg-panel empty:hidden" />
        </GateFooterContext.Provider>
      </aside>
    </div>
  );
}
