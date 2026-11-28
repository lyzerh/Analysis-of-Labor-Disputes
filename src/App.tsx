import React, { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { Sidebar, NavTab } from './components/Sidebar';
import { Header } from './components/Header';
import { ArbitrationCase } from './types';
import { DataService } from './services/data/dataService';
import { AnalyticsService } from './services/analytics/analyticsService';
import { db } from './db';
import { LaborAnalysisPipeline } from './services/data/LaborAnalysisPipeline';
import {
  loadResearchNavigationContext,
  saveResearchNavigationContext,
} from './services/research/ResearchNavigationContext';

const CaseAnalysisView = lazy(() =>
  import('./components/CaseAnalysisView').then((m) => ({ default: m.CaseAnalysisView })),
);
const LaborAnalysisCaseLibrary = lazy(() =>
  import('./components/LaborAnalysisCaseLibrary').then((m) => ({ default: m.LaborAnalysisCaseLibrary })),
);
const LaborAnalyticsTest = lazy(() =>
  import('./components/LaborAnalyticsTest').then((m) => ({ default: m.LaborAnalyticsTest })),
);
const DefenseStrategyAnalysis = lazy(() =>
  import('./components/DefenseStrategyAnalysis').then((m) => ({ default: m.DefenseStrategyAnalysis })),
);
const ResearchWorkspace = lazy(() =>
  import('./components/ResearchWorkspace').then((m) => ({ default: m.ResearchWorkspace })),
);
const DataManagement = lazy(() =>
  import('./components/DataManagement').then((m) => ({ default: m.DataManagement })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const UserGuideView = lazy(() =>
  import('./components/UserGuideView').then((m) => ({ default: m.UserGuideView })),
);
const GoldAnnotationWorkspace = lazy(() =>
  import('./components/GoldAnnotationWorkspace').then((m) => ({ default: m.GoldAnnotationWorkspace })),
);
const CaseDetailModal = lazy(() =>
  import('./components/CaseDetailModal').then((m) => ({ default: m.CaseDetailModal })),
);

function WorkspaceFallback() {
  return (
    <div className="flex h-full min-h-[240px] items-center justify-center p-8 text-sm text-slate-500">
      <div className="flex items-center gap-3 rounded-xl border border-slate-200/80 bg-white/80 px-4 py-2.5 shadow-sm">
        <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-indigo-500" />
        <span>Loading workspace...</span>
      </div>
    </div>
  );
}

export function App() {
  const [initialNavigationContext] = useState(loadResearchNavigationContext);
  const [currentTab, setCurrentTab] = useState<NavTab>(initialNavigationContext.page);
  const [caseCount, setCaseCount] = useState(0);
  const [totalDocs, setTotalDocs] = useState(0);
  const [qualityAvg, setQualityAvg] = useState(0);
  const [isOpenMobile, setIsOpenMobile] = useState(false);
  const [selectedAnalysisRunId, setSelectedAnalysisRunId] = useState(initialNavigationContext.selectedAnalysisRunId);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState(initialNavigationContext.selectedSnapshotId);

  // Selected case for detail modal
  const [selectedCase, setSelectedCase] = useState<ArbitrationCase | null>(null);

  const refreshSummaryStats = useCallback(async () => {
    try {
      const records = await LaborAnalysisPipeline.getAllAnalysisRecords(false);
      const rawCount = await db.rawDocuments.filter((d) => d.source === 'laborinfo').count();
      setCaseCount(records.filter((r) => r.isIncludedInAnalysisSet).length);
      setTotalDocs(rawCount);
      const overview = await AnalyticsService.getDashboardOverview();
      setQualityAvg(overview.avgQualityScore);
    } catch (err) {
      console.error('Failed to load summary stats:', err);
    }
  }, []);

  useEffect(() => {
    const initApp = async () => {
      await refreshSummaryStats();
    };
    initApp();

    const handleDataUpdate = () => {
      refreshSummaryStats();
    };
    window.addEventListener('labor-data-updated', handleDataUpdate);
    return () => window.removeEventListener('labor-data-updated', handleDataUpdate);
  }, [refreshSummaryStats]);

  useEffect(() => {
    saveResearchNavigationContext(undefined, {
      page: currentTab,
      selectedSnapshotId,
      selectedAnalysisRunId,
    });
  }, [currentTab, selectedSnapshotId, selectedAnalysisRunId]);

  return (
    <div className="lawlens-app-shell flex h-screen w-screen text-slate-800 overflow-hidden font-sans antialiased select-none">
      {/* PC Left Fixed Sidebar + Tablet Drawer */}
      <Sidebar
        currentTab={currentTab}
        onSelectTab={(tab) => {
          setCurrentTab(tab);
        }}
        caseCount={caseCount}
        qualityAvg={qualityAvg}
        isOpenMobile={isOpenMobile}
        onCloseMobile={() => setIsOpenMobile(false)}
      />

      {/* Main Right Area */}
      <div className="flex-1 flex flex-col h-full min-h-0 min-w-0 overflow-hidden">
        {/* Global Header */}
        <Header
          caseCount={caseCount}
          totalDocs={totalDocs}
          onOpenMobileMenu={() => setIsOpenMobile(true)}
        />

        {/* Scrollable Tab View Area */}
        <main className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden select-text">
          <Suspense fallback={<WorkspaceFallback />}>
            {currentTab === 'caseLibrary' && (
              <LaborAnalysisCaseLibrary
                onNavigateToCrawler={() => setCurrentTab('dataManagement')}
                onNavigateToReview={() => setCurrentTab('dataManagement')}
                onNavigateToAnalytics={() => setCurrentTab('caseResearch')}
                onNavigateToDefense={() => setCurrentTab('defenseReference')}
              />
            )}

            {currentTab === 'caseAnalysis' && (
              <CaseAnalysisView initialAnalysisRunId={selectedAnalysisRunId} />
            )}

            {currentTab === 'caseResearch' && (
              <LaborAnalyticsTest
                initialAnalysisRunId={selectedAnalysisRunId}
                onAnalysisRunSelect={setSelectedAnalysisRunId}
              />
            )}

            {currentTab === 'defenseReference' && (
              <DefenseStrategyAnalysis
                initialAnalysisRunId={selectedAnalysisRunId}
                onAnalysisRunSelect={setSelectedAnalysisRunId}
              />
            )}

            {currentTab === 'researchWorkspace' && (
              <ResearchWorkspace
                initialSnapshotId={selectedSnapshotId}
                selectedAnalysisRunId={selectedAnalysisRunId}
                onSnapshotSelect={setSelectedSnapshotId}
                onOpenLaborAnalytics={(analysisRunId) => {
                  setSelectedAnalysisRunId(analysisRunId);
                  setCurrentTab('caseResearch');
                }}
                onOpenDefenseAnalysis={(analysisRunId) => {
                  setSelectedAnalysisRunId(analysisRunId);
                  setCurrentTab('defenseReference');
                }}
                onOpenDataManagement={() => setCurrentTab('dataManagement')}
              />
            )}

            {currentTab === 'dataManagement' && (
              <DataManagement onDataChanged={refreshSummaryStats} />
            )}

            {currentTab === 'goldAnnotation' && <GoldAnnotationWorkspace />}

            {currentTab === 'settings' && <SettingsView onNavigateToGuide={() => setCurrentTab('userGuide')} />}
            {currentTab === 'userGuide' && <UserGuideView onNavigate={(tab) => setCurrentTab(tab)} />}
          </Suspense>
        </main>
      </div>

      {/* Case Detail Modal */}
      {selectedCase && (
        <Suspense fallback={null}>
          <CaseDetailModal
            caseItem={selectedCase}
            onClose={() => setSelectedCase(null)}
            onReparse={async (id) => {
              await DataService.reparseCase(id);
              const updated = await DataService.getCaseById(id);
              if (updated) setSelectedCase(updated);
              refreshSummaryStats();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

export default App;
