import { Maid, MaidServiceReport, ServiceReport } from '@/types';

function nonNegativeInteger(value: unknown): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(Number(value))) : 0;
}

function normalizeMaidReport(value: unknown): MaidServiceReport | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Partial<MaidServiceReport>;
  const servedCount = nonNegativeInteger(candidate.servedCount);
  return {
    name: typeof candidate.name === 'string' ? candidate.name : '',
    servedCount,
    satisfactionTotal: Math.min(nonNegativeInteger(candidate.satisfactionTotal), servedCount * 100),
    tipsEarned: nonNegativeInteger(candidate.tipsEarned),
    experienceEarned: nonNegativeInteger(candidate.experienceEarned),
  };
}

export function createServiceReport(day: number): ServiceReport {
  return {
    day: Math.max(1, nonNegativeInteger(day)),
    servedCount: 0,
    lostCount: 0,
    satisfactionTotal: 0,
    tipsEarned: 0,
    experienceEarned: 0,
    byMaid: {},
  };
}

export function normalizeServiceReport(value: unknown, day: number): ServiceReport {
  const fallback = createServiceReport(day);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fallback;
  }

  const candidate = value as Partial<ServiceReport>;
  if (candidate.day !== undefined && candidate.day !== fallback.day) {
    return fallback;
  }
  const maidEntries = candidate.byMaid && typeof candidate.byMaid === 'object' && !Array.isArray(candidate.byMaid)
    ? Object.entries(candidate.byMaid)
    : [];
  const byMaid: Record<string, MaidServiceReport> = Object.fromEntries(
    maidEntries.flatMap(([maidId, rawMaidReport]) => {
      const maidReport = normalizeMaidReport(rawMaidReport);
      return maidReport ? [[maidId, maidReport]] : [];
    })
  );
  const servedCount = nonNegativeInteger(candidate.servedCount);

  return {
    day: fallback.day,
    servedCount,
    lostCount: nonNegativeInteger(candidate.lostCount),
    satisfactionTotal: Math.min(nonNegativeInteger(candidate.satisfactionTotal), servedCount * 100),
    tipsEarned: nonNegativeInteger(candidate.tipsEarned),
    experienceEarned: nonNegativeInteger(candidate.experienceEarned),
    byMaid,
  };
}

export function recordService(
  report: ServiceReport,
  maid: Maid,
  satisfaction: number,
  tip: number,
  experience: number
): ServiceReport {
  const satisfactionValue = Number.isFinite(satisfaction)
    ? Math.min(100, Math.max(0, Math.round(satisfaction)))
    : 0;
  const tipValue = nonNegativeInteger(tip);
  const experienceValue = nonNegativeInteger(experience);
  const currentMaidReport = report.byMaid[maid.id] ?? {
    name: maid.name,
    servedCount: 0,
    satisfactionTotal: 0,
    tipsEarned: 0,
    experienceEarned: 0,
  };

  return {
    ...report,
    servedCount: report.servedCount + 1,
    satisfactionTotal: report.satisfactionTotal + satisfactionValue,
    tipsEarned: report.tipsEarned + tipValue,
    experienceEarned: report.experienceEarned + experienceValue,
    byMaid: {
      ...report.byMaid,
      [maid.id]: {
        name: maid.name,
        servedCount: currentMaidReport.servedCount + 1,
        satisfactionTotal: currentMaidReport.satisfactionTotal + satisfactionValue,
        tipsEarned: currentMaidReport.tipsEarned + tipValue,
        experienceEarned: currentMaidReport.experienceEarned + experienceValue,
      },
    },
  };
}

export function recordLostCustomer(report: ServiceReport): ServiceReport {
  return {
    ...report,
    lostCount: report.lostCount + 1,
  };
}
