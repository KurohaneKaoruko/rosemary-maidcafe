import { Maid, Finance, GameStatistics, Facility, ServiceReport } from '@/types';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { formatGold } from '@/utils/formatters';
import { calculateDailyOperatingCost } from '@/systems/financeSystem';

interface DailySummaryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStartNewDay: () => void;
  day: number;
  finance: Finance;
  maids: Maid[];
  facility: Facility;
  customersServedToday: number;
  statistics: GameStatistics;
  serviceReport: ServiceReport;
}

export function DailySummaryModal({
  isOpen,
  onClose,
  onStartNewDay,
  day,
  finance,
  maids,
  facility,
  statistics,
  serviceReport,
}: DailySummaryModalProps) {
  const dailyOperatingCost = calculateDailyOperatingCost(maids, facility);
  const totalExpenses = finance.dailyExpenses + dailyOperatingCost;
  const profit = finance.dailyRevenue - totalExpenses;
  const isProfitable = profit >= 0;
  const staffReports = Object.entries(serviceReport.byMaid)
    .map(([maidId, report]) => ({ maidId, ...report }))
    .sort((a, b) => b.tipsEarned - a.tipsEarned || b.satisfactionTotal - a.satisfactionTotal);
  const averageSatisfaction = serviceReport.servedCount > 0
    ? Math.round(serviceReport.satisfactionTotal / serviceReport.servedCount)
    : null;
  const nextDayAdvice = serviceReport.servedCount === 0
    ? '明日建议：先雇佣并安排女仆接待，保留工资与租金预算。'
    : serviceReport.lostCount > 0
      ? '明日建议：有顾客因等待离开，检查休息与排班，优先培养服务或应变能力。'
      : (averageSatisfaction ?? 0) < 80
        ? '明日建议：培养待客之道，并保持女仆心情与体力，争取更多好评与小费。'
        : '明日建议：接待质量良好，可培养服务技巧承接更多客流；研修前留足日常开支。';

  const handleStartNewDay = () => {
    onStartNewDay();
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`📊 第 ${day} 天总结`}
      size="md"
      closeOnOverlayClick={false}
      closeOnEscape={false}
      showCloseButton={false}
    >
      <div
        className={`
        p-4 sm:p-3 rounded-xl mb-4 sm:mb-4 text-center
        ${isProfitable ? 'bg-green-50 border border-green-200' : 'bg-red-50 border border-red-200'}
      `}
      >
        <span className="text-4xl sm:text-3xl mr-2">{isProfitable ? '🎉' : '😢'}</span>
        <span className="text-lg sm:text-lg font-bold text-gray-900">
          {isProfitable ? '今天是盈利的一天！' : '今天有些亏损...'}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-3 mb-4 sm:mb-4">
        <div className="p-4 sm:p-3 rounded-xl text-center bg-green-50">
          <div className="text-2xl sm:text-xl mb-1">💰</div>
          <div className="text-sm sm:text-xs text-gray-500 mb-1">收入</div>
          <div className="font-bold text-base sm:text-base text-green-600">{formatGold(finance.dailyRevenue)}</div>
        </div>
        <div className="p-4 sm:p-3 rounded-xl text-center bg-red-50">
          <div className="text-2xl sm:text-xl mb-1">💸</div>
          <div className="text-sm sm:text-xs text-gray-500 mb-1">支出</div>
          <div className="font-bold text-base sm:text-base text-red-600">{formatGold(totalExpenses)}</div>
        </div>
        <div className={`p-4 sm:p-3 rounded-xl text-center ${isProfitable ? 'bg-green-50' : 'bg-red-50'}`}>
          <div className="text-2xl sm:text-xl mb-1">{isProfitable ? '📈' : '📉'}</div>
          <div className="text-sm sm:text-xs text-gray-500 mb-1">利润</div>
          <div className={`font-bold text-base sm:text-base ${isProfitable ? 'text-green-600' : 'text-red-600'}`}>
            {profit > 0 ? '+' : ''}
            {formatGold(profit)}
          </div>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 sm:gap-3 mb-4 sm:mb-4">
        <div className="flex-1 bg-blue-50 rounded-xl p-4 sm:p-3">
          <div className="flex items-center gap-3 sm:gap-2">
            <span className="text-2xl sm:text-xl">👥</span>
            <div>
              <div className="text-sm sm:text-xs text-gray-500">累计服务顾客</div>
              <div className="font-bold text-lg sm:text-base text-blue-600">{statistics.totalCustomersServed} 人</div>
            </div>
          </div>
        </div>
        <div className="flex-1 bg-pink-50 rounded-xl p-4 sm:p-3">
          <div className="flex items-center gap-3 sm:gap-2">
            <span className="text-2xl sm:text-xl">💰</span>
            <div>
              <div className="text-sm sm:text-xs text-gray-500">当前余额</div>
              <div className="font-bold text-lg sm:text-base text-pink-600">{formatGold(finance.gold)}</div>
            </div>
          </div>
        </div>
      </div>

      <section className="mb-4 border-t border-gray-100 pt-3" aria-labelledby="daily-service-report-heading">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 id="daily-service-report-heading" className="font-semibold text-gray-800">今日接待复盘</h3>
          <span className="text-xs text-gray-500">
            服务 {serviceReport.servedCount} · 流失 {serviceReport.lostCount}
            {averageSatisfaction === null ? '' : ` · 平均满意度 ${averageSatisfaction}`}
          </span>
        </div>
        <div className="mb-2 grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">小费收入 <strong>{formatGold(serviceReport.tipsEarned)}</strong></div>
          <div className="rounded-lg bg-blue-50 px-3 py-2 text-blue-800">接待经验 <strong>{serviceReport.experienceEarned} XP</strong></div>
        </div>
        {staffReports.length > 0 ? (
          <ul className="divide-y divide-gray-100" aria-label="女仆接待表现">
            {staffReports.map((report) => {
              const maid = maids.find((item) => item.id === report.maidId);
              const maidAverage = report.servedCount > 0
                ? Math.round(report.satisfactionTotal / report.servedCount)
                : 0;
              return (
                <li key={report.maidId} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0 truncate font-medium text-gray-700">{maid?.name ?? report.name}</span>
                  <span className="shrink-0 text-right text-xs text-gray-500">
                    {report.servedCount} 单 · 满意 {maidAverage} · 小费 {formatGold(report.tipsEarned)}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="py-2 text-sm text-gray-500">今天还没有完成接待。安排一位女仆上岗，明天查看服务表现与培养成果。</p>
        )}
        <p className="mt-2 rounded-lg bg-pink-50 px-3 py-2 text-xs leading-5 text-pink-700">{nextDayAdvice}</p>
      </section>

      <div className="flex justify-center pt-4 sm:pt-3 border-t border-gray-100">
        <Button variant="primary" size="lg" onClick={handleStartNewDay} className="w-full sm:w-auto touch-target">
          🌅 开始新的一天
        </Button>
      </div>
    </Modal>
  );
}

export default DailySummaryModal;
